import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { taskFilterOptionsSchema, taskSchema, tasksSchema } from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { projects, tasks } from '../db/schema';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor, expectError } from '../test/http';
import { seedProjectAccess } from '../test/project-access';

type Actor = Awaited<ReturnType<typeof createActor>>;
const db = getDb();
const app = createApp();
let writer: Actor;
let reader: Actor;
let hiddenAssignee: Actor;
let admin: Actor;
let root: string;
let child: string;
let other: string;
let hidden: string;
const request = (path: string, who = reader, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { token: who.token, method, data });
async function insert(input: Partial<typeof tasks.$inferInsert> = {}) {
  const [row] = await db
    .insert(tasks)
    .values({
      title: 'Ordinary task',
      projectId: root,
      createdBy: writer.id,
      ...input,
    })
    .returning();
  return row!;
}
async function list(query: string, projectId?: string) {
  const response = await request(
    projectId ? `/projects/${projectId}/tasks?${query}` : `/tasks?${query}`,
  );
  expect(response.status).toBe(200);
  return tasksSchema.parse(await response.json()).items;
}
async function options(query = '', who = reader) {
  const response = await request(`/tasks/filter-options${query ? `?${query}` : ''}`, who);
  expect(response.status).toBe(200);
  return taskFilterOptionsSchema.parse(await response.json());
}
beforeAll(assertEmptyDb);
beforeEach(async () => {
  writer = await createActor({ values: { name: 'Writer' } });
  reader = await createActor({ values: { name: 'Reader' } });
  hiddenAssignee = await createActor({ values: { name: 'Hidden assignee' } });
  admin = await createActor({ isAdmin: true });
  const rows = await db
    .insert(projects)
    .values([{ name: 'Root' }, { name: 'Child' }, { name: 'Other' }, { name: 'Hidden' }])
    .returning();
  [root, child, other, hidden] = rows.map((row) => row.id) as [string, string, string, string];
  await db.update(projects).set({ parentId: root }).where(eq(projects.id, child));
  for (const id of [root, child, other])
    await seedProjectAccess(id, [writer, { ...reader, level: 'read' }, admin]);
  await seedProjectAccess(hidden, [writer, hiddenAssignee]);
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('authorized task filters', () => {
  it('combines blocked with assignment, project, tags and text without widening task or project ACL', async () => {
    const mine = await insert({
      status: 'blocked',
      title: 'Waiting release',
      tags: ['review'],
      assigneeId: reader.id,
    });
    await insert({
      status: 'todo',
      title: 'Waiting release',
      tags: ['review'],
      assigneeId: reader.id,
    });
    await insert({
      status: 'blocked',
      title: 'Waiting release',
      tags: ['review'],
      projectId: hidden,
    });
    await insert({
      status: 'blocked',
      title: 'Waiting release',
      tags: ['review'],
      teamOverride: true,
    });
    for (const projectId of [undefined, root])
      expect(
        (await list(`assignee=me&status=blocked&q=waiting&tags=review`, projectId)).map(
          (t) => t.id,
        ),
      ).toEqual([mine.id]);
    expect(
      (await list(`assignee=all&statuses=blocked&projectId=${root}&assigneeId=${reader.id}`)).map(
        (t) => t.id,
      ),
    ).toEqual([mine.id]);
  });

  it('combines literal text, status, project and named/unassigned/me selections', async () => {
    const mine = await insert({ title: 'SHIP release', assigneeId: reader.id, status: 'doing' });
    const unassigned = await insert({ description: 'Ship the checklist', status: 'todo' });
    await insert({ title: 'Ship old', status: 'done', assigneeId: writer.id });
    await insert({ projectId: other, title: 'Ship elsewhere', assigneeId: reader.id });
    expect(
      (await list(`assignee=all&q=ship&status=doing&projectId=${root}`)).map((t) => t.id),
    ).toEqual([mine.id]);
    expect(
      (await list(`assignee=all&q=SHIP&assigneeId=unassigned&hideDone=true`)).map((t) => t.id),
    ).toEqual([unassigned.id]);
    expect(
      (await list(`assignee=all&assigneeId=${reader.id}&projectId=${root}`)).map((t) => t.id),
    ).toEqual([mine.id]);
    expect((await list(`assignee=me&projectId=${root}`)).map((t) => t.id)).toEqual([mine.id]);
    expect((await list('assignee=all')).some((t) => t.status === 'done')).toBe(true);
    expect((await list('assignee=all&hideDone=true')).every((t) => t.status !== 'done')).toBe(true);
  });

  it('matches any of the requested tags, normalized, without widening access', async () => {
    const functionTag = await insert({ title: 'Tagged function', tags: ['function'] });
    const layoutTag = await insert({ title: 'Tagged layout', tags: ['layout', 'function'] });
    const untagged = await insert({ title: 'Untagged' });
    const hiddenTag = await insert({
      projectId: hidden,
      title: 'Hidden tagged',
      tags: ['function'],
    });
    expect((await list('assignee=all&tags=function')).map((t) => t.id).sort()).toEqual(
      [functionTag.id, layoutTag.id].sort(),
    );
    expect((await list('assignee=all&tags=layout')).map((t) => t.id)).toEqual([layoutTag.id]);
    expect((await list('assignee=all&tags=layout,function')).map((t) => t.id).sort()).toEqual(
      [functionTag.id, layoutTag.id].sort(),
    );
    expect((await list('assignee=all&tags=Function ')).map((t) => t.id).sort()).toEqual(
      [functionTag.id, layoutTag.id].sort(),
    );
    expect(await list('assignee=all&tags=nothing')).toEqual([]);
    expect((await list('assignee=all')).map((t) => t.id)).toEqual(
      expect.arrayContaining([untagged.id, functionTag.id]),
    );
    expect((await list('assignee=all&tags=function')).map((t) => t.id)).not.toContain(hiddenTag.id);
    expect((await list('assignee=all&tags=function', root)).map((t) => t.id).sort()).toEqual(
      [functionTag.id, layoutTag.id].sort(),
    );
  });

  it('rejects malformed tag filters', async () => {
    expect((await request(`/tasks?assignee=all&tags=${'a'.repeat(501)}`)).status).toBe(400);
    const tooMany = Array.from({ length: 21 }, (_, index) => `tag${index}`).join(',');
    expect((await request(`/tasks?assignee=all&tags=${tooMany}`)).status).toBe(400);
  });

  it('escapes SQL LIKE metacharacters and trims the text query', async () => {
    const literal = await insert({ title: 'Literal 50%_\\ finish' });
    await insert({ title: 'Literal 50xx finish' });
    for (const q of ['50%', '%_', '_\\', '  50%_\\  '])
      expect((await list(`assignee=all&q=${encodeURIComponent(q)}`)).map((t) => t.id)).toEqual([
        literal.id,
      ]);
  });

  it('rejects ambiguous and invalid API filters on both list endpoints', async () => {
    for (const query of [
      'assignee=me&assigneeId=unassigned',
      'assignee=all&hideDone=true&status=done',
      'assignee=all&assigneeId=invalid',
      'assignee=all&hideDone=1',
      `assignee=all&q=${'a'.repeat(101)}`,
      'assignee=all&status=invalid',
    ]) {
      expect((await request(`/tasks?${query}`)).status).toBe(400);
      expect((await request(`/projects/${root}/tasks?${query}`)).status).toBe(400);
    }
    expect((await request('/tasks')).status).toBe(400);
    expect((await request(`/projects/${root}/tasks?assigneeId=unassigned`)).status).toBe(400);
    expect((await request('/tasks/filter-options?status=todo')).status).toBe(400);
    expect((await apiRequest(app, '/tasks/filter-options')).status).toBe(401);
  });

  it('filters and authorizes before the cap, with complete uncapped options', async () => {
    const target = await insert({
      title: 'Unique needle',
      assigneeId: reader.id,
      createdAt: new Date('2020-01-01'),
    });
    await db.insert(tasks).values(
      Array.from({ length: 205 }, (_, i) => ({
        title: `New task ${i}`,
        projectId: root,
        createdBy: writer.id,
        assigneeId: writer.id,
      })),
    );
    await db.insert(tasks).values(
      Array.from({ length: 205 }, (_, i) => ({
        title: `Hidden needle ${i}`,
        projectId: root,
        createdBy: writer.id,
        teamOverride: true,
        assigneeId: hiddenAssignee.id,
      })),
    );
    expect(await list('assignee=all')).toHaveLength(200);
    expect((await list('assignee=all&q=needle')).map((t) => t.id)).toEqual([target.id]);
    expect(await list('assignee=all&status=todo&hideDone=true', root)).toHaveLength(200);
    expect((await list('assignee=all&q=needle', root)).map((t) => t.id)).toEqual([target.id]);
    const facets = await options();
    expect(facets.assignees.map((person) => person.id)).toEqual([reader.id, writer.id]);
    expect(facets.projects.map((project) => project.id)).toEqual([root]);
  });

  it('keeps project selectors within readable root/direct-child scope', async () => {
    const own = await insert();
    const nested = await insert({ projectId: child });
    await insert({ projectId: other });
    expect((await list('assignee=all', root)).map((t) => t.id)).toEqual([own.id]);
    expect(
      (await list(`assignee=all&includeChildren=true&taskProjectId=${child}`, root)).map(
        (t) => t.id,
      ),
    ).toEqual([nested.id]);
    for (const selected of [other, hidden, randomUUID()])
      await expectError(
        await request(`/projects/${root}/tasks?includeChildren=true&taskProjectId=${selected}`),
        400,
        'INVALID_REFERENCE',
      );
    await expectError(
      await request(`/projects/${root}/tasks?taskProjectId=${child}`),
      400,
      'INVALID_REFERENCE',
    );
    await expectError(await request(`/projects/${hidden}/tasks?assignee=all`), 404, 'NOT_FOUND');
  });

  it('hides hidden-only facet projects/assignees, even for member admins', async () => {
    await insert({ projectId: other, assigneeId: hiddenAssignee.id, teamOverride: true });
    await insert({ projectId: hidden, assigneeId: hiddenAssignee.id });
    expect(await options()).toEqual({ projects: [], assignees: [] });
    expect(await options('', admin)).toEqual({ projects: [], assignees: [] });
    expect((await options(`projectId=${root}&includeChildren=true`)).projects).toEqual([
      { id: root, name: 'Root' },
    ]);
    await insert({ projectId: child, assigneeId: reader.id });
    const facets = await options(`projectId=${root}&includeChildren=true`);
    expect(facets.projects).toEqual([
      { id: child, name: 'Child' },
      { id: root, name: 'Root' },
    ]);
    expect(facets.assignees.map((person) => person.id)).toEqual([reader.id]);
    expect((await options(`projectId=${root}`)).projects).toEqual([{ id: root, name: 'Root' }]);
    await expectError(await request(`/tasks/filter-options?projectId=${hidden}`), 404, 'NOT_FOUND');
  });

  it('retains hidden tasks relative order while ranking a filtered list', async () => {
    const a = await insert({ title: 'A' });
    const b = await insert({ title: 'B', status: 'done' });
    const c = await insert({ title: 'C' });
    const d = await insert({ title: 'D', status: 'done' });
    for (const task of [a, b, c, d])
      expect(
        (await request(`/tasks/${task.id}/rank`, reader, 'PUT', { beforeId: null })).status,
      ).toBe(204);
    expect((await list('assignee=all&hideDone=true')).map((task) => task.id)).toEqual([a.id, c.id]);
    expect((await request(`/tasks/${c.id}/rank`, reader, 'PUT', { beforeId: a.id })).status).toBe(
      204,
    );
    expect((await list('assignee=all')).map((task) => task.id)).toEqual([c.id, a.id, b.id, d.id]);
  });

  it('allows authorized independent detail lookup for tasks excluded from the page', async () => {
    const task = await insert({ status: 'done', assigneeId: writer.id });
    expect(await list('assignee=me&hideDone=true&q=absent')).toEqual([]);
    const response = await request(`/tasks/${task.id}`);
    expect(response.status).toBe(200);
    expect(taskSchema.parse(await response.json())).toMatchObject({ id: task.id, canWrite: false });
    await db.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, task.id));
    expect((await request(`/tasks/${task.id}`)).status).toBe(404);
  });
});
