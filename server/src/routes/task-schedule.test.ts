import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { taskSchema, taskScheduleSchema, tasksSchema, type Me } from 'shared';
import { createApp } from '../app';
import { getDb, getSql, one } from '../db/client';
import { projects, tasks } from '../db/schema';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor } from '../test/http';
import { seedProjectAccess } from '../test/project-access';

type Actor = { id: string; token: string; me: Me };
const db = getDb();
const app = createApp();
let owner: Actor;
let writer: Actor;
let project: string;

const request = (path: string, who: Actor = writer, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data });

async function task(fields: Partial<typeof tasks.$inferInsert> & { hidden?: boolean } = {}) {
  const { hidden = false, ...rest } = fields;
  return one(
    await db
      .insert(tasks)
      .values({
        projectId: project,
        title: 'Task',
        createdBy: owner.id,
        teamOverride: hidden,
        ...rest,
      })
      .returning(),
  );
}
const schedule = async (id: string, who: Actor = writer) => {
  const response = await request(`/tasks/${id}/schedule`, who);
  expect(response.status).toBe(200);
  return taskScheduleSchema.parse(await response.json());
};

beforeAll(assertEmptyDb);
beforeEach(async () => {
  [owner, writer] = await Promise.all([createActor(), createActor()]);
  project = one(await db.insert(projects).values({ name: 'Alpha' }).returning()).id;
  await seedProjectAccess(project, [owner, writer]);
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('duration field', () => {
  it('creates, updates, clears and validates', async () => {
    const created = await request(`/projects/${project}/tasks`, writer, 'POST', {
      title: 'Estimated',
      durationMinutes: 90,
    });
    expect(created.status).toBe(201);
    const id = taskSchema.parse(await created.json()).id;
    expect(taskSchema.parse(await (await request(`/tasks/${id}`)).json()).durationMinutes).toBe(90);
    const patch = (data: unknown) => request(`/tasks/${id}`, writer, 'PATCH', data);
    expect((await patch({ durationMinutes: 600 })).status).toBe(200);
    expect((await patch({ title: 'Other' })).status).toBe(200);
    expect((await db.select().from(tasks).where(eq(tasks.id, id)))[0]?.durationMinutes).toBe(600);
    expect((await patch({ durationMinutes: null })).status).toBe(200);
    expect((await db.select().from(tasks).where(eq(tasks.id, id)))[0]?.durationMinutes).toBeNull();
    for (const bad of [0, -5, 1.5, 100001, '60'])
      expect((await patch({ durationMinutes: bad })).status).toBe(400);
  });
});

describe('GET /tasks/:id/schedule', () => {
  it('keeps blocked descendants in effort and critical path with a non-null latestStart', async () => {
    const parent = await task({ dueDate: '2026-11-20', durationMinutes: 9999 });
    const child = await task({ parentId: parent.id, status: 'blocked', durationMinutes: 960 });
    await task({ parentId: parent.id, durationMinutes: 60 });
    expect(await schedule(parent.id)).toMatchObject({
      effortMinutes: 1020,
      criticalPathMinutes: 960,
      ignoredOwn: 1,
      latestStart: '2026-11-19',
    });
    expect(await schedule(child.id)).toMatchObject({
      effortMinutes: 960,
      criticalPathMinutes: 960,
      effectiveDue: '2026-11-20',
      latestStart: '2026-11-19',
    });
    for (const path of [`/tasks/${parent.id}`, `/projects/${project}/tasks?status=todo`]) {
      const response = await request(path);
      expect(response.status).toBe(200);
      const value = await response.json();
      const dto = path.startsWith('/tasks/')
        ? taskSchema.parse(value)
        : tasksSchema.parse(value).items.find((t) => t.id === parent.id)!;
      expect(dto.effort).toEqual({ minutes: 1020, unestimated: 0, ownIgnored: true });
    }
  });

  it('uses the own estimate of a leaf and the working-day rule', async () => {
    // 2026-11-16 is a Monday: 9 h = two days, back over the weekend to Friday.
    const leaf = await task({ dueDate: '2026-11-16', durationMinutes: 540 });
    expect(await schedule(leaf.id)).toMatchObject({
      effortMinutes: 540,
      criticalPathMinutes: 540,
      effectiveDue: '2026-11-16',
      latestStart: '2026-11-13',
      limitedBy: null,
    });
  });

  it('has no start without a due date or an estimate, and none when done', async () => {
    expect((await schedule((await task({ durationMinutes: 60 })).id)).latestStart).toBeNull();
    expect((await schedule((await task({ dueDate: '2026-11-16' })).id)).latestStart).toBeNull();
    const done = await task({ dueDate: '2026-11-16', durationMinutes: 60, status: 'done' });
    expect((await schedule(done.id)).latestStart).toBeNull();
  });

  it('ignores the parent estimate, takes the longest chain and skips done subtasks', async () => {
    const parent = await task({ dueDate: '2026-11-20', durationMinutes: 9999 });
    const mid = await task({ parentId: parent.id });
    await task({ parentId: mid.id, durationMinutes: 960 });
    await task({ parentId: mid.id, durationMinutes: 60 });
    await task({ parentId: parent.id, durationMinutes: 120 });
    await task({ parentId: parent.id });
    await task({ parentId: parent.id, durationMinutes: 5000, status: 'done' });
    expect(await schedule(parent.id)).toMatchObject({
      effortMinutes: 1140,
      criticalPathMinutes: 960,
      unestimated: 1,
      ignoredOwn: 1,
      // Friday 20th minus one more working day for 16 h.
      latestStart: '2026-11-19',
    });
  });

  it('limits a subtask by the nearest readable ancestor due date', async () => {
    const top = await task({ title: 'Top', dueDate: '2026-11-10' });
    const parent = await task({ parentId: top.id, dueDate: '2026-11-30' });
    const child = await task({ parentId: parent.id, dueDate: '2026-12-15', durationMinutes: 60 });
    expect(await schedule(child.id)).toMatchObject({
      effectiveDue: '2026-11-10',
      limitedBy: { id: top.id, title: 'Top' },
      latestStart: '2026-11-10',
    });
  });

  it('never counts or names hidden tasks and stops at a hidden ancestor', async () => {
    const hiddenTop = await task({ hidden: true, dueDate: '2026-11-02' });
    const parent = await task({
      parentId: hiddenTop.id,
      dueDate: '2026-11-30',
      durationMinutes: 60,
    });
    await task({ parentId: parent.id, hidden: true, durationMinutes: 6000 });
    const result = await schedule(parent.id);
    expect(result.limitedBy).toBeNull();
    expect(result.effectiveDue).toBe('2026-11-30');
    expect(result.effortMinutes).toBe(60);
    expect(JSON.stringify(result)).not.toContain(hiddenTop.id);
  });

  it('refuses an unreadable or missing task', async () => {
    const hidden = await task({ hidden: true });
    expect((await request(`/tasks/${hidden.id}/schedule`)).status).toBe(404);
  });
});

describe('effort in task DTOs', () => {
  const list = async (query = '', who: Actor = writer, projectId = project) => {
    const response = await request(`/projects/${projectId}/tasks${query}`, who);
    expect(response.status).toBe(200);
    return tasksSchema.parse(await response.json()).items;
  };
  const effortOf = async (id: string, query = '') =>
    (await list(query)).find((item) => item.id === id)?.effort;

  it('replaces an own estimate with the open subtasks without changing the stored value', async () => {
    const parent = await task({ title: 'Parent', durationMinutes: 720 });
    const child = await task({ title: 'Child', parentId: parent.id, durationMinutes: 360 });
    const items = await list();
    const listedParent = items.find((item) => item.id === parent.id);
    expect(listedParent?.durationMinutes).toBe(720);
    expect(listedParent?.effort).toEqual({ minutes: 360, unestimated: 0, ownIgnored: true });
    expect(items.find((item) => item.id === child.id)?.effort).toEqual({
      minutes: 360,
      unestimated: 0,
      ownIgnored: false,
    });
    expect(one(await db.select().from(tasks).where(eq(tasks.id, parent.id))).durationMinutes).toBe(
      720,
    );
    // Detail and list agree with the schedule endpoint.
    const detail = taskSchema.parse(await (await request(`/tasks/${parent.id}`)).json());
    expect(detail.effort.minutes).toBe((await schedule(parent.id)).effortMinutes);
  });

  it('uses the own estimate again once every subtask is done', async () => {
    const parent = await task({ durationMinutes: 720 });
    await task({ parentId: parent.id, durationMinutes: 360, status: 'done' });
    expect(await effortOf(parent.id)).toEqual({ minutes: 720, unestimated: 0, ownIgnored: false });
  });

  it('treats an archived subtask as closed, like a done one', async () => {
    const parent = await task({ durationMinutes: 720 });
    const archived = await task({ parentId: parent.id, durationMinutes: 360, status: 'archived' });
    await task({ parentId: archived.id, durationMinutes: 600, status: 'archived' });
    expect(await effortOf(parent.id)).toEqual({ minutes: 720, unestimated: 0, ownIgnored: false });
    expect((await schedule(parent.id)).effortMinutes).toBe(720);
  });

  it('counts unestimated leaves and is not changed by page filters', async () => {
    const parent = await task({ title: 'Parent' });
    await task({ title: 'Doing', parentId: parent.id, durationMinutes: 120, status: 'doing' });
    await task({ title: 'Tagged', parentId: parent.id, tags: ['x'] });
    const expected = { minutes: 120, unestimated: 1, ownIgnored: false };
    expect(await effortOf(parent.id)).toEqual(expected);
    expect(await effortOf(parent.id, '?status=todo')).toEqual(expected);
    expect(await effortOf(parent.id, '?q=Parent')).toEqual(expected);
  });

  it('counts readable subtasks of other projects', async () => {
    const other = one(await db.insert(projects).values({ name: 'Beta' }).returning()).id;
    await seedProjectAccess(other, [owner, writer]);
    const parent = await task();
    await task({ projectId: other, parentId: parent.id, durationMinutes: 90 });
    expect((await effortOf(parent.id))?.minutes).toBe(90);
  });

  it('never counts a hidden subtask or anything below it', async () => {
    const parent = await task({ durationMinutes: 60 });
    const hidden = await task({ parentId: parent.id, hidden: true, durationMinutes: 6000 });
    await task({ title: 'Below hidden', parentId: hidden.id, durationMinutes: 600 });
    const items = await list();
    expect(items.find((item) => item.id === parent.id)?.effort).toEqual({
      minutes: 60,
      unestimated: 0,
      ownIgnored: false,
    });
    expect(JSON.stringify(items)).not.toContain(hidden.id);
  });

  it('runs the same number of queries for 2 or 20 listed trees', async () => {
    const queries = async (trees: number) => {
      await resetProjectTasks();
      for (let index = 0; index < trees; index++) {
        const parent = await task({ title: `Parent ${index}` });
        await task({ title: `Child ${index}`, parentId: parent.id, durationMinutes: 60 });
      }
      // Standalone queries now execute on a transaction client to pin search_path.
      // Observe their outer transaction rather than unsafe() on the unused root client.
      const spy = vi.spyOn(getSql(), 'begin');
      try {
        expect(await list()).toHaveLength(trees * 2);
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    const few = await queries(2);
    // The spy must see the list's queries, or the comparison proves nothing.
    expect(few).toBeGreaterThan(3);
    expect(await queries(20)).toBe(few);
  });
});

async function resetProjectTasks() {
  await db.delete(tasks).where(eq(tasks.projectId, project));
}
