import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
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
const DAY = 86_400_000;
let owner: Awaited<ReturnType<typeof createActor>>;
let other: Awaited<ReturnType<typeof createActor>>;
let projectId: string;
let taskId: string;

const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
const stale = (query = '', method = 'DELETE', token = owner.token) =>
  apiRequest(app, `/notifications/stale-read${query}`, { method, token });

async function seed(userId: string, readAt: Date | null, createdAt = daysAgo(30)) {
  const [row] = await db
    .insert(notifications)
    .values({
      userId,
      actorId: other.id,
      type: 'task_assigned',
      resourceType: 'task',
      resourceId: taskId,
      projectId,
      readAt,
      createdAt,
    })
    .returning();
  return row!.id;
}
const exists = async (id: string) =>
  (await db.select().from(notifications).where(eq(notifications.id, id))).length === 1;

beforeAll(assertEmptyDb);
beforeEach(async () => {
  owner = await createActor();
  other = await createActor();
  const [project] = await db.insert(projects).values({ name: 'Stale project' }).returning();
  projectId = project!.id;
  await seedProjectAccess(projectId, [owner, other]);
  const [task] = await db
    .insert(tasks)
    .values({ projectId, title: 'Stale task', createdBy: other.id })
    .returning();
  taskId = task!.id;
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

it('deletes only the caller notifications read more than 7 days ago by default', async () => {
  const oldRead = await seed(owner.id, daysAgo(8));
  // Created long ago but read recently: age counts from readAt, not createdAt.
  const recentRead = await seed(owner.id, daysAgo(2));
  const oldUnread = await seed(owner.id, null);
  const foreign = await seed(other.id, daysAgo(30));

  const response = await stale();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ deletedCount: 1, unreadCount: 1 });

  expect(await exists(oldRead)).toBe(false);
  for (const id of [recentRead, oldUnread, foreign]) expect(await exists(id)).toBe(true);
  expect(await db.select().from(tasks).where(eq(tasks.id, taskId))).toHaveLength(1);
});

it('honours an explicit olderThanDays and rejects invalid values', async () => {
  const id = await seed(owner.id, daysAgo(2));
  for (const query of ['?olderThanDays=0', '?olderThanDays=366', '?olderThanDays=abc', '?x=1'])
    await expectError(await stale(query), 400, 'VALIDATION_ERROR');
  expect(await (await stale('?olderThanDays=3')).json()).toMatchObject({ deletedCount: 0 });
  expect(await exists(id)).toBe(true);
  expect(await (await stale('?olderThanDays=1')).json()).toMatchObject({ deletedCount: 1 });
  expect(await exists(id)).toBe(false);
});

it('refuses deletion to a read-scope token and no longer serves a count', async () => {
  const id = await seed(owner.id, daysAgo(10));
  const raw = `pmg_${randomBytes(32).toString('base64url')}`;
  await db.insert(apiTokens).values({
    userId: owner.id,
    name: 'stale fixture',
    prefix: raw.slice(0, 12),
    tokenHash: hashToken(raw),
    scope: 'read',
    expiresAt: new Date(Date.now() + 3600_000),
  });
  const headers = { Authorization: `Bearer ${raw}` };
  // GET is gone: the literal segment falls through to `/:id` and fails its UUID validation.
  expect((await apiRequest(app, '/notifications/stale-read', { headers })).status).not.toBe(200);
  await expectError(
    await apiRequest(app, '/notifications/stale-read', { method: 'DELETE', headers }),
    403,
    'INSUFFICIENT_SCOPE',
  );
  expect(await exists(id)).toBe(true);
});
