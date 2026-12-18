import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { projectsSchema, taskSchema, type ProjectStatus } from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { projects, projectTeams, tasks } from '../db/schema';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor } from '../test/http';
import { seedProjectAccess, seedTeam } from '../test/project-access';

type Actor = Awaited<ReturnType<typeof createActor>>;
const db = getDb();
const app = createApp();
let writer: Actor;
let reader: Actor;
let admin: Actor;
const request = (path: string, who = reader, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { token: who.token, method, data });
async function project(name: string, status: ProjectStatus = 'active', readable = true) {
  const [row] = await db.insert(projects).values({ name, status }).returning();
  await seedProjectAccess(
    row!.id,
    readable ? [writer, { ...reader, level: 'read' }, admin] : [writer],
  );
  return row!.id;
}
async function task(
  projectId: string,
  status: 'todo' | 'doing' | 'blocked' | 'done' | 'archived',
  extra: Partial<typeof tasks.$inferInsert> = {},
) {
  const [row] = await db
    .insert(tasks)
    .values({ projectId, title: 'Task', status, createdBy: writer.id, ...extra })
    .returning();
  return row!;
}
async function list(query = 'hasOpenTasks=true', who = reader) {
  const response = await request(`/projects?${query}`, who);
  expect(response.status).toBe(200);
  return projectsSchema.parse(await response.json()).items;
}
beforeAll(assertEmptyDb);
beforeEach(async () => {
  writer = await createActor();
  reader = await createActor();
  admin = await createActor({ isAdmin: true });
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('dashboard project eligibility', () => {
  it('includes blocked-only projects as open but never in todo-only dashboard eligibility or counts', async () => {
    const blocked = await project('Blocked only');
    const hiddenTask = await project('Hidden blocked');
    const hiddenProject = await project('Unreadable blocked project', 'active', false);
    const closed = await project('Closed only');
    await task(blocked, 'blocked', { assigneeId: reader.id });
    await task(hiddenTask, 'blocked', { assigneeId: reader.id, teamOverride: true });
    await task(hiddenProject, 'blocked', { assigneeId: reader.id });
    await task(closed, 'done');
    await task(closed, 'archived');
    for (const who of [reader, admin]) {
      expect((await list('hasOpenTasks=true', who)).map((p) => p.id)).toEqual([blocked]);
      expect((await list('hasOpenTasks=true', who))[0]?.todoCount).toBe(0);
      for (const query of ['hasTodoTasks=true', 'hasMyTodoTasks=true'])
        expect(await list(query, who)).toEqual([]);
    }
    expect((await list('hasOpenTasks=true', writer)).map((p) => p.id).sort()).toEqual(
      [blocked, hiddenTask, hiddenProject].sort(),
    );
    const detail = await request(`/projects/${blocked}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ todoCount: 0 });
    // Dashboard/weekly agenda remains an explicitly assigned-to-me, todo-only task query.
    const agenda = await request(`/tasks?assignee=me&status=todo&projectId=${blocked}`);
    expect(agenda.status).toBe(200);
    expect(await agenda.json()).toEqual({ items: [] });
  });

  it('includes readable direct todo/doing in any project status, not only own assignments', async () => {
    const empty = await project('Empty');
    const done = await project('Done only');
    const todo = await project('Planned todo', 'planned');
    const doing = await project('Archived doing', 'archived');
    const mixed = await project('Mixed', 'on_hold');
    await task(done, 'done');
    await task(todo, 'todo', { assigneeId: writer.id });
    await task(doing, 'doing');
    await task(mixed, 'done');
    await task(mixed, 'todo', { assigneeId: reader.id });
    const visible = await list();
    expect(visible.map((p) => p.id).sort()).toEqual([todo, doing, mixed].sort());
    expect(visible.find((p) => p.id === doing)?.todoCount).toBe(0);
    expect(visible.find((p) => p.id === mixed)?.todoCount).toBe(1);
    for (const query of ['', 'hasOpenTasks=false'])
      expect((await list(query)).map((p) => p.id).sort()).toEqual(
        [empty, done, todo, doing, mixed].sort(),
      );
    expect((await list('hasOpenTasks=true&status=archived')).map((p) => p.id)).toEqual([doing]);
    expect((await request('/projects?hasOpenTasks=1')).status).toBe(400);
  });

  it('does not roll up child tasks or leak hidden overrides, including to member admins', async () => {
    const parent = await project('Parent');
    const child = await project('Child');
    const hiddenTasks = await project('Hidden tasks');
    const hiddenProject = await project('Hidden project', 'active', false);
    await db.update(projects).set({ parentId: parent }).where(eq(projects.id, child));
    await task(child, 'doing');
    await task(hiddenTasks, 'todo', { teamOverride: true });
    await task(hiddenProject, 'todo');
    for (const who of [reader, admin]) {
      const visible = await list('hasOpenTasks=true', who);
      expect(visible.map((p) => p.id)).toEqual([child]);
      expect(visible[0]?.parent).toEqual({ id: parent, name: 'Parent' });
    }
    expect((await list('hasOpenTasks=true', writer)).map((p) => p.id).sort()).toEqual(
      [child, hiddenTasks, hiddenProject].sort(),
    );
  });

  it('hasTodoTasks accepts readable todo only, isolates children and preserves hasOpenTasks', async () => {
    const todo = await project('Todo');
    const doing = await project('Doing only');
    const done = await project('Done only');
    const hidden = await project('Hidden todo');
    const parent = await project('Parent');
    const child = await project('Child');
    await db.update(projects).set({ parentId: parent }).where(eq(projects.id, child));
    await task(todo, 'todo');
    await task(doing, 'doing');
    await task(done, 'done');
    await task(hidden, 'todo', { teamOverride: true });
    await task(child, 'todo');
    expect((await list('hasTodoTasks=true')).map((p) => p.id).sort()).toEqual([todo, child].sort());
    expect((await list('hasTodoTasks=false')).map((p) => p.id)).toHaveLength(6);
    expect((await list('hasOpenTasks=true')).map((p) => p.id).sort()).toEqual(
      [todo, doing, child].sort(),
    );
    expect((await request('/projects?hasTodoTasks=1')).status).toBe(400);
  });

  it('applies hasTodoTasks before the 200-project cap', async () => {
    const eligible = await project('Old todo');
    await db
      .update(projects)
      .set({ updatedAt: new Date('2000-01-01') })
      .where(eq(projects.id, eligible));
    await task(eligible, 'todo');
    const recent = await db
      .insert(projects)
      .values(Array.from({ length: 205 }, (_, i) => ({ name: `Empty ${i}` })))
      .returning();
    const teamId = await seedTeam([reader]);
    await db
      .insert(projectTeams)
      .values(recent.map((p) => ({ projectId: p.id, teamId, level: 'read' as const })));
    expect((await list('hasTodoTasks=true')).map((p) => p.id)).toEqual([eligible]);
  });

  it('applies the exists predicate before the 200-project cap', async () => {
    const eligible = await project('Old but eligible');
    await db
      .update(projects)
      .set({ updatedAt: new Date('2000-01-01') })
      .where(eq(projects.id, eligible));
    await task(eligible, 'doing');
    const recent = await db
      .insert(projects)
      .values(Array.from({ length: 205 }, (_, i) => ({ name: `Empty ${i}` })))
      .returning();
    const teamId = await seedTeam([reader]);
    await db
      .insert(projectTeams)
      .values(recent.map((p) => ({ projectId: p.id, teamId, level: 'read' as const })));
    expect(await list('')).toHaveLength(200);
    expect((await list()).map((p) => p.id)).toEqual([eligible]);
  });

  it('reflects create, completion, reopening, move and removal without data repair', async () => {
    const source = await project('Source');
    const destination = await project('Destination');
    expect(await list()).toEqual([]);
    const response = await request(`/projects/${source}/tasks`, writer, 'POST', {
      title: 'Lifecycle',
    });
    expect(response.status).toBe(201);
    const created = taskSchema.parse(await response.json());
    expect((await list()).map((p) => p.id)).toEqual([source]);
    expect(
      (await request(`/tasks/${created.id}`, writer, 'PATCH', { status: 'done' })).status,
    ).toBe(200);
    expect(await list()).toEqual([]);
    expect(
      (await request(`/tasks/${created.id}`, writer, 'PATCH', { status: 'doing' })).status,
    ).toBe(200);
    expect((await list()).map((p) => p.id)).toEqual([source]);
    expect(
      (await request(`/tasks/${created.id}/move`, writer, 'POST', { projectId: destination }))
        .status,
    ).toBe(200);
    expect((await list()).map((p) => p.id)).toEqual([destination]);
    expect((await request(`/tasks/${created.id}`, writer, 'DELETE')).status).toBe(204);
    expect(await list()).toEqual([]);
  });
});

describe('dashboard eligibility for tasks assigned to the reader', () => {
  const assigned = (who = reader) => list('hasMyTodoTasks=true', who);

  it('lists only projects with a readable todo assigned to the reader, in any project status', async () => {
    const mine = await project('Mine');
    const otherPerson = await project('Other person');
    const unassigned = await project('Unassigned');
    const doing = await project('Mine doing');
    const done = await project('Mine done');
    const archivedTask = await project('Mine archived task');
    const archivedProject = await project('Mine archived project', 'archived');
    const mixed = await project('Mixed');
    await task(mine, 'todo', { assigneeId: reader.id });
    await task(otherPerson, 'todo', { assigneeId: writer.id });
    await task(unassigned, 'todo');
    await task(doing, 'doing', { assigneeId: reader.id });
    await task(done, 'done', { assigneeId: reader.id });
    await task(archivedTask, 'archived', { assigneeId: reader.id });
    await task(archivedProject, 'todo', { assigneeId: reader.id });
    await task(mixed, 'todo', { assigneeId: writer.id });
    await task(mixed, 'todo', { assigneeId: reader.id });
    expect((await assigned()).map((p) => p.id).sort()).toEqual(
      [mine, mixed, archivedProject].sort(),
    );
    // Dashboard counts use the same assignment scope as eligibility.
    expect((await assigned()).find((p) => p.id === mixed)?.todoCount).toBe(1);
    expect((await assigned(writer)).find((p) => p.id === mixed)?.todoCount).toBe(1);
    // Generic project lists keep the project-wide readable count.
    expect((await list('hasTodoTasks=true')).find((p) => p.id === mixed)?.todoCount).toBe(2);
    expect((await list('hasMyTodoTasks=false')).find((p) => p.id === mixed)?.todoCount).toBe(2);
    // Another reader only sees their own assignments.
    expect((await assigned(writer)).map((p) => p.id).sort()).toEqual([otherPerson, mixed].sort());
    // The generic filters keep their meaning: any readable todo still qualifies.
    expect((await list('hasTodoTasks=true')).map((p) => p.id).sort()).toEqual(
      [mine, otherPerson, unassigned, mixed, archivedProject].sort(),
    );
    expect((await list('hasTodoTasks=true&hasMyTodoTasks=true')).map((p) => p.id).sort()).toEqual(
      [mine, mixed, archivedProject].sort(),
    );
    expect((await list('hasMyTodoTasks=false')).length).toBe(8);
    expect((await request('/projects?hasMyTodoTasks=1')).status).toBe(400);
  });

  it('counts only own readable todo tasks without changing project detail counts', async () => {
    const mixed = await project('Shared project');
    await task(mixed, 'todo', { assigneeId: reader.id });
    await task(mixed, 'todo', { assigneeId: reader.id });
    await task(mixed, 'todo', { assigneeId: writer.id });
    await task(mixed, 'todo');
    await task(mixed, 'todo', { assigneeId: reader.id, teamOverride: true });
    for (const status of ['doing', 'blocked', 'done', 'archived'] as const)
      await task(mixed, status, { assigneeId: reader.id });
    expect((await assigned())[0]?.todoCount).toBe(2);
    expect((await assigned(writer))[0]?.todoCount).toBe(1);
    expect(await assigned(admin)).toEqual([]);
    expect((await list('hasTodoTasks=true&hasMyTodoTasks=true'))[0]?.todoCount).toBe(2);
    expect((await list(''))[0]?.todoCount).toBe(4);
    const detail = await request(`/projects/${mixed}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ todoCount: 4 });
  });

  it('drops hidden tasks and unreadable projects and does not roll up children', async () => {
    const hiddenTask = await project('Hidden task');
    const hiddenProject = await project('Hidden project', 'active', false);
    const parent = await project('Parent');
    const child = await project('Child');
    const delegated = await project('Delegated');
    await db.update(projects).set({ parentId: parent }).where(eq(projects.id, child));
    // An own-team override hides the task even from its assignee.
    await task(hiddenTask, 'todo', { assigneeId: reader.id, teamOverride: true });
    await task(hiddenProject, 'todo', { assigneeId: reader.id });
    await task(parent, 'todo', { assigneeId: writer.id });
    await task(child, 'todo', { assigneeId: reader.id });
    await task(delegated, 'todo', { assigneeId: reader.id });
    const visible = await assigned();
    expect(visible.map((p) => p.id).sort()).toEqual([child, delegated].sort());
    expect(visible.find((p) => p.id === child)?.parent).toEqual({ id: parent, name: 'Parent' });
    // A child task qualifies only its own project; the parent is not rolled up.
    expect(visible.find((p) => p.id === parent)).toBeUndefined();
    expect((await assigned(writer)).map((p) => p.id)).toEqual([parent]);
  });

  it('applies the assigned-todo predicate before the 200-project cap', async () => {
    const eligible = await project('Old assignment');
    await db
      .update(projects)
      .set({ updatedAt: new Date('2000-01-01') })
      .where(eq(projects.id, eligible));
    await task(eligible, 'todo', { assigneeId: reader.id });
    const recent = await db
      .insert(projects)
      .values(Array.from({ length: 205 }, (_, i) => ({ name: `Empty ${i}` })))
      .returning();
    const teamId = await seedTeam([reader]);
    await db
      .insert(projectTeams)
      .values(recent.map((p) => ({ projectId: p.id, teamId, level: 'read' as const })));
    await task(recent[0]!.id, 'todo', { assigneeId: writer.id });
    expect((await assigned()).map((p) => p.id)).toEqual([eligible]);
  });
});
