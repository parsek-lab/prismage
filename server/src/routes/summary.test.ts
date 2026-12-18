import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { apiTokens, notifications, projects, tasks } from '../db/schema';
import { hashToken } from '../lib/session';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor, expectError } from '../test/http';
import { seedProjectAccess } from '../test/project-access';

const db = getDb();
const app = createApp();
let owner: Awaited<ReturnType<typeof createActor>>;
let other: Awaited<ReturnType<typeof createActor>>;
let projectId: string;

// Server UTC "today" + offset, as the due-soon predicate computes it.
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
async function task(values: Partial<typeof tasks.$inferInsert>, project = projectId) {
  await db
    .insert(tasks)
    .values({ projectId: project, title: 'Summary task', createdBy: other.id, ...values });
}

beforeAll(assertEmptyDb);
beforeEach(async () => {
  owner = await createActor();
  other = await createActor();
  const [project] = await db.insert(projects).values({ name: 'Summary project' }).returning();
  projectId = project!.id;
  await seedProjectAccess(projectId, [owner, other]);
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

it('counts the caller unread notifications and assigned tasks, never marking anything read', async () => {
  const mine = { assigneeId: owner.id };
  await task({ ...mine, status: 'todo', dueDate: day(-1) }); // overdue
  await task({ ...mine, status: 'doing', dueDate: day(0) }); // due soon
  await task({ ...mine, status: 'todo', dueDate: day(2) }); // due soon
  await task({ ...mine, status: 'todo', dueDate: day(3) }); // not yet due soon
  await task({ ...mine, status: 'doing' });
  await task({ ...mine, status: 'done', dueDate: day(-5) }); // done: not counted anywhere
  await task({ ...mine, status: 'archived', dueDate: day(-5) });
  await task({ assigneeId: other.id, status: 'todo', dueDate: day(-1) }); // someone else's
  await task({ status: 'doing' }); // unassigned
  // Assigned to the caller in a project they cannot read: hidden like in task lists.
  const [hidden] = await db.insert(projects).values({ name: 'Hidden' }).returning();
  await seedProjectAccess(hidden!.id, [other]);
  await task({ ...mine, status: 'todo', dueDate: day(-1) }, hidden!.id);

  const [taskRow] = await db.select({ id: tasks.id }).from(tasks).limit(1);
  const notification = (userId: string, readAt: Date | null) => ({
    userId,
    actorId: other.id,
    type: 'task_assigned' as const,
    resourceType: 'task' as const,
    resourceId: taskRow!.id,
    projectId,
    readAt,
  });
  await db
    .insert(notifications)
    .values([
      notification(owner.id, null),
      notification(owner.id, null),
      notification(owner.id, new Date()),
      notification(other.id, null),
    ]);

  const response = await apiRequest(app, '/summary', { token: owner.token });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    unreadNotifications: 2,
    overdue: 1,
    dueSoon: 2,
    todo: 3,
    doing: 2,
  });
  const unread = await apiRequest(app, '/notifications?unread=true', { token: owner.token });
  expect(((await unread.json()) as { unreadCount: number }).unreadCount).toBe(2);
});

it('counts blocked only in overdue and dueSoon, preserving the exact summary keys and todo/doing counts', async () => {
  for (const offset of [-1, 0, 2, 3])
    await task({ assigneeId: owner.id, status: 'blocked', dueDate: day(offset) });
  await task({ assigneeId: owner.id, status: 'blocked' });
  await task({ assigneeId: other.id, status: 'blocked', dueDate: day(-1) });
  await task({ assigneeId: owner.id, status: 'blocked', dueDate: day(-1), teamOverride: true });
  await task({ assigneeId: owner.id, status: 'todo' });
  await task({ assigneeId: owner.id, status: 'doing' });
  const response = await apiRequest(app, '/summary', { token: owner.token });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    unreadNotifications: 0,
    overdue: 1,
    dueSoon: 2,
    todo: 1,
    doing: 1,
  });
});

it('works with a read-scope token and requires authentication', async () => {
  const raw = `pmg_${randomBytes(32).toString('base64url')}`;
  await db.insert(apiTokens).values({
    userId: owner.id,
    name: 'summary fixture',
    prefix: raw.slice(0, 12),
    tokenHash: hashToken(raw),
    scope: 'read',
    expiresAt: new Date(Date.now() + 3600_000),
  });
  const read = await apiRequest(app, '/summary', { headers: { Authorization: `Bearer ${raw}` } });
  expect(await read.json()).toEqual({
    unreadNotifications: 0,
    overdue: 0,
    dueSoon: 0,
    todo: 0,
    doing: 0,
  });
  await expectError(await apiRequest(app, '/summary'), 401, 'UNAUTHENTICATED');
});
