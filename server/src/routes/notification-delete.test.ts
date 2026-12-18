import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { notes, notifications, projects, tasks } from '../db/schema';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor } from '../test/http';
import { revokeProjectAccess, seedProjectAccess } from '../test/project-access';

const db = getDb();
const app = createApp();
let owner: Awaited<ReturnType<typeof createActor>>;
let other: Awaited<ReturnType<typeof createActor>>;
let projectId: string;
let taskId: string;
let noteId: string;

const remove = (id: string, token = owner.token) =>
  apiRequest(app, `/notifications/${id}`, { method: 'DELETE', token });

async function seedNotification(
  userId: string,
  readAt: Date | null = null,
  resourceType: 'task' | 'note' = 'task',
) {
  const [row] = await db
    .insert(notifications)
    .values({
      userId,
      actorId: other.id,
      type: resourceType === 'task' ? 'task_assigned' : 'note_mentioned',
      resourceType,
      resourceId: resourceType === 'task' ? taskId : noteId,
      projectId,
      readAt,
    })
    .returning();
  return row!.id;
}

beforeAll(assertEmptyDb);
beforeEach(async () => {
  owner = await createActor();
  other = await createActor();
  const [project] = await db.insert(projects).values({ name: 'Delete project' }).returning();
  projectId = project!.id;
  await seedProjectAccess(projectId, [owner, other]);
  const [task] = await db
    .insert(tasks)
    .values({ projectId, title: 'Delete task', createdBy: other.id })
    .returning();
  taskId = task!.id;
  const [note] = await db
    .insert(notes)
    .values({ taskId, body: 'Delete note body', createdBy: other.id })
    .returning();
  noteId = note!.id;
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

it('deletes only the caller notification and never its target content', async () => {
  const unread = await seedNotification(owner.id);
  const read = await seedNotification(owner.id, new Date());
  const keeps = await seedNotification(other.id);

  const response = await remove(unread);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ unreadCount: 0 });

  expect(await db.select().from(notifications).where(eq(notifications.id, unread))).toHaveLength(0);
  for (const id of [read, keeps])
    expect(await db.select().from(notifications).where(eq(notifications.id, id))).toHaveLength(1);
  expect(await db.select().from(projects).where(eq(projects.id, projectId))).toHaveLength(1);
  expect(await db.select().from(tasks).where(eq(tasks.id, taskId))).toHaveLength(1);
  expect(await db.select().from(notes).where(eq(notes.id, noteId))).toHaveLength(1);
});

it('refuses another user notification and unknown IDs without changing anything', async () => {
  const foreign = await seedNotification(other.id);
  expect((await remove(foreign)).status).toBe(404);
  expect((await remove(randomUUID())).status).toBe(404);
  expect(await db.select().from(notifications).where(eq(notifications.id, foreign))).toHaveLength(
    1,
  );
});

it('reports the remaining unread count and skips read rows in it', async () => {
  const kept = await seedNotification(owner.id);
  const deleted = await seedNotification(owner.id);
  await seedNotification(owner.id, new Date());
  expect(await (await remove(deleted)).json()).toEqual({ unreadCount: 1 });
  expect(await (await remove(kept)).json()).toEqual({ unreadCount: 0 });
});

it('lets the owner discard an owned notification after losing content access', async () => {
  const revoked = await seedNotification(owner.id);
  await revokeProjectAccess(projectId, owner.id);
  const response = await remove(revoked);
  expect(response.status).toBe(200);
  expect(
    await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.id, revoked), eq(notifications.userId, owner.id))),
  ).toHaveLength(0);
});
