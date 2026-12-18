import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TASK_STATUSES, tasksSchema, type TaskStatus } from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { projects, tasks } from '../db/schema';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor } from '../test/http';
import { seedProjectAccess } from '../test/project-access';

type Actor = Awaited<ReturnType<typeof createActor>>;
const db = getDb();
const app = createApp();
let writer: Actor;
let reader: Actor;
let hiddenAssignee: Actor;
let root: string;
let child: string;
let hidden: string;
let byStatus: Record<TaskStatus, string>;
const request = (path: string) => apiRequest(app, path, { token: reader.token });
async function insert(input: Partial<typeof tasks.$inferInsert> = {}) {
  const [row] = await db
    .insert(tasks)
    .values({ title: 'Task', projectId: root, createdBy: writer.id, ...input })
    .returning();
  return row!;
}
async function ids(query: string, projectId?: string) {
  const response = await request(
    projectId ? `/projects/${projectId}/tasks?${query}` : `/tasks?${query}`,
  );
  expect(response.status).toBe(200);
  return tasksSchema
    .parse(await response.json())
    .items.map((task) => task.id)
    .sort();
}
const expected = (...statuses: TaskStatus[]) => statuses.map((s) => byStatus[s]).sort();
// Both endpoints must agree, so every case runs on each.
const both = async (query: string) => {
  const global = await ids(`assignee=all&${query}`);
  expect(await ids(`assignee=all&${query}`, root)).toEqual(global);
  return global;
};

beforeAll(assertEmptyDb);
beforeEach(async () => {
  writer = await createActor({ values: { name: 'Writer' } });
  reader = await createActor({ values: { name: 'Reader' } });
  hiddenAssignee = await createActor({ values: { name: 'Hidden assignee' } });
  const rows = await db
    .insert(projects)
    .values([{ name: 'Root' }, { name: 'Child' }, { name: 'Hidden' }])
    .returning();
  [root, child, hidden] = rows.map((row) => row.id) as [string, string, string];
  await db.update(projects).set({ parentId: root }).where(eq(projects.id, child));
  for (const id of [root, child])
    await seedProjectAccess(id, [writer, { ...reader, level: 'read' }]);
  await seedProjectAccess(hidden, [writer, hiddenAssignee]);
  byStatus = {} as Record<TaskStatus, string>;
  for (const status of TASK_STATUSES) byStatus[status] = (await insert({ status })).id;
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('statuses list filter', () => {
  it('returns exactly the requested statuses for every combination', async () => {
    for (let mask = 1; mask < 1 << TASK_STATUSES.length; mask++) {
      const wanted = TASK_STATUSES.filter((_, i) => mask & (1 << i));
      expect(await both(`statuses=${wanted.join(',')}`)).toEqual(expected(...wanted));
    }
    // Five statuses mean 31 combinations, each checked on both endpoints.
  }, 15_000);

  it('ignores order, duplicates and spaces', async () => {
    expect(await both('statuses=archived,todo,todo')).toEqual(expected('todo', 'archived'));
    expect(await both('statuses=doing%20,%20done')).toEqual(expected('doing', 'done'));
    expect(await both('statuses=todo,blocked,todo,doing,done,archived')).toEqual(
      expected(...TASK_STATUSES),
    );
    expect(await both('statuses=%20blocked,blocked%20')).toEqual(expected('blocked'));
  });

  it('keeps the legacy parameters unchanged without statuses', async () => {
    expect(await both('')).toEqual(expected('todo', 'doing', 'blocked', 'done'));
    expect(await both('hideDone=true')).toEqual(expected('todo', 'doing', 'blocked'));
    expect(await both('includeArchived=true')).toEqual(expected(...TASK_STATUSES));
    expect(await both('status=archived')).toEqual(expected('archived'));
  });

  it('rejects an empty, unknown, cased or mixed list on both endpoints', async () => {
    for (const query of [
      'statuses=',
      'statuses=,',
      'statuses=todo,',
      'statuses=nope',
      'statuses=Todo',
      'statuses=todo,doing,done,archived,x',
      'statuses=todo&status=todo',
      'statuses=todo&hideDone=false',
      'statuses=todo&hideDone=true',
      'statuses=done&includeArchived=false',
      'statuses=archived&includeArchived=true',
    ]) {
      expect((await request(`/tasks?assignee=all&${query}`)).status, query).toBe(400);
      expect((await request(`/projects/${root}/tasks?assignee=all&${query}`)).status, query).toBe(
        400,
      );
    }
  });

  it('combines with dueSoon as an intersection with the open statuses', async () => {
    await db.update(tasks).set({ dueDate: '2000-01-01' });
    expect(await ids('assignee=all&dueSoon=true&statuses=todo,done')).toEqual(expected('todo'));
    expect(await ids('assignee=all&dueSoon=true&statuses=blocked,done')).toEqual(
      expected('blocked'),
    );
    expect(await ids('assignee=all&dueSoon=true')).toEqual(expected('todo', 'doing', 'blocked'));
    expect(await ids('assignee=all&dueSoon=true&statuses=done,archived')).toEqual([]);
  });

  it('combines with the other filters and never widens access', async () => {
    const tagged = await insert({
      status: 'done',
      title: 'Needle',
      tags: ['x'],
      assigneeId: reader.id,
    });
    await insert({ status: 'done', projectId: hidden, title: 'Needle', tags: ['x'] });
    await insert({
      status: 'done',
      projectId: hidden,
      title: 'Needle',
      teamOverride: true,
      assigneeId: hiddenAssignee.id,
    });
    const nested = await insert({ status: 'archived', projectId: child, assigneeId: reader.id });
    expect(await ids('assignee=all&statuses=done,archived&q=needle&tags=x')).toEqual([tagged.id]);
    expect(await ids('assignee=me&statuses=done,archived')).toEqual([nested.id, tagged.id].sort());
    expect(await ids('assignee=all&statuses=archived&assigneeId=unassigned')).toEqual([
      byStatus.archived,
    ]);
    expect(await ids(`assignee=all&statuses=archived&projectId=${child}`)).toEqual([nested.id]);
    expect(await ids(`assignee=all&statuses=archived&includeChildren=true`, root)).toEqual(
      [byStatus.archived, nested.id].sort(),
    );
    expect(
      await ids(`assignee=all&statuses=archived&includeChildren=true&taskProjectId=${child}`, root),
    ).toEqual([nested.id]);
  });

  it('applies the 200-row cap after the status filter', async () => {
    await db.insert(tasks).values(
      Array.from({ length: 205 }, (_, i) => ({
        title: `Open ${i}`,
        projectId: root,
        createdBy: writer.id,
        status: 'todo' as const,
      })),
    );
    expect(await ids('assignee=all&statuses=todo,doing')).toHaveLength(200);
    expect(await ids('assignee=all&statuses=archived')).toEqual(expected('archived'));
  });
});
