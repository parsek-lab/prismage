import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { notificationSchema, notificationsSchema } from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import {
  apiTokens,
  notes,
  notifications,
  projects,
  tasks,
  taskSubscribers,
  pushDeliveries,
  settings,
} from '../db/schema';
import { hashToken } from '../lib/session';
import { pushRuntimeKey } from '../lib/push-config';
import { patchPushPreferences, pushPreferences, registerPushDevice } from '../services/push';
import {
  browserSubscription,
  PUSH_TEST_ORIGIN,
  pushTestConfig,
  seedPushHeartbeat,
} from '../test/push';
import { retargetNotifications } from '../services/notifications';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor, expectError } from '../test/http';
import { revokeProjectAccess, seedProjectAccess } from '../test/project-access';

const db = getDb();
const app = createApp();
let reader: Awaited<ReturnType<typeof createActor>>;
let writer: Awaited<ReturnType<typeof createActor>>;
let projectId: string;
let taskId: string;
let noteId: string;
let eventId: string;
const resolve = (id = eventId, token = reader.token) =>
  apiRequest(app, `/notifications/${id}`, { token });
beforeAll(assertEmptyDb);
beforeEach(async () => {
  // Admin is deliberately still subject to ordinary project/content ACL.
  reader = await createActor({ isAdmin: true });
  writer = await createActor();
  const [project] = await db.insert(projects).values({ name: 'Resolver project' }).returning();
  projectId = project!.id;
  await seedProjectAccess(projectId, [writer, { ...reader, level: 'read' }]);
  const [task] = await db
    .insert(tasks)
    .values({ projectId, title: 'Resolver task', createdBy: writer.id })
    .returning();
  taskId = task!.id;
  const [note] = await db
    .insert(notes)
    .values({ taskId, body: 'Private content', createdBy: writer.id })
    .returning();
  noteId = note!.id;
  const [event] = await db
    .insert(notifications)
    .values({
      userId: reader.id,
      actorId: writer.id,
      type: 'task_assigned',
      resourceType: 'task',
      resourceId: taskId,
      projectId,
      createdAt: new Date(Date.now() - 86_400_000),
      readAt: new Date(),
    })
    .returning();
  eventId = event!.id;
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

it('stores and lists blocked status changes excluding the actor while preserving push consent and type gating', async () => {
  // Ephemeral fixture keys and an .invalid endpoint only; no dispatch or transport is invoked.
  pushTestConfig();
  try {
    await seedPushHeartbeat();
    await db.insert(taskSubscribers).values([
      { taskId, userId: reader.id },
      { taskId, userId: writer.id },
    ]);
    const change = async (status: 'blocked' | 'doing') => {
      const response = await apiRequest(app, `/tasks/${taskId}`, {
        token: writer.token,
        method: 'PATCH',
        data: { status },
      });
      expect(response.status).toBe(200);
    };
    const stored = () =>
      db.select().from(notifications).where(eq(notifications.type, 'task_status_changed'));
    const work = () => db.select().from(pushDeliveries);
    await change('blocked');
    expect(await work()).toHaveLength(0); // No implicit consent or device.
    await patchPushPreferences(reader.id, { revision: 0, pushEnabled: true });
    await registerPushDevice(reader.id, hashToken(reader.token), {
      revision: (await pushPreferences(reader.id)).revision,
      intent: 'enable',
      bindingId: null,
      keyId: 'test-key',
      label: 'Blocked fixture',
      subscription: browserSubscription(),
    });
    let prefs = await pushPreferences(reader.id);
    await patchPushPreferences(reader.id, {
      revision: prefs.revision,
      types: { task_status_changed: false },
    });
    await change('doing');
    expect(await work()).toHaveLength(0); // Type off does not suppress the stored event.
    prefs = await pushPreferences(reader.id);
    await patchPushPreferences(reader.id, {
      revision: prefs.revision,
      types: { task_status_changed: true },
    });
    await change('blocked');
    expect(await work()).toHaveLength(1);
    expect((await work())[0]).toMatchObject({ userId: reader.id, state: 'pending', attempts: 0 });
    prefs = await pushPreferences(reader.id);
    await patchPushPreferences(reader.id, { revision: prefs.revision, pushEnabled: false });
    await change('doing');
    expect(await work()).toHaveLength(1);
    expect((await work())[0]?.state).toBe('cancelled');
    const rows = await stored();
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.userId === reader.id && row.actorId === writer.id)).toBe(true);
    const listedResponse = await apiRequest(app, '/notifications', { token: reader.token });
    expect(listedResponse.status).toBe(200);
    const listed = notificationsSchema
      .parse(await listedResponse.json())
      .items.filter((row) => row.type === 'task_status_changed');
    expect(listed).toHaveLength(4);
    expect(listed.map((row) => row.payload)).toEqual(
      expect.arrayContaining([
        { taskId, projectId, title: 'Resolver task', oldStatus: 'todo', newStatus: 'blocked' },
        { taskId, projectId, title: 'Resolver task', oldStatus: 'blocked', newStatus: 'doing' },
      ]),
    );
    for (const row of rows) {
      const resolved = await resolve(row.id);
      expect(resolved.status).toBe(200);
      expect(notificationSchema.parse(await resolved.json()).payload).toEqual(row.payload);
    }
  } finally {
    await db.delete(settings).where(eq(settings.key, pushRuntimeKey(PUSH_TEST_ORIGIN)));
    vi.unstubAllEnvs();
  }
});

it('resolves an old already-read event outside the latest page; never marks read or mutates inbox', async () => {
  await db.insert(notifications).values(
    Array.from({ length: 55 }, () => ({
      userId: reader.id,
      type: 'task_assigned' as const,
      resourceType: 'task' as const,
      resourceId: taskId,
      projectId,
    })),
  );
  const before = await db.select().from(notifications);
  const response = await resolve();
  expect(response.status).toBe(200);
  const result = notificationSchema.parse(await response.json());
  expect(result).toMatchObject({
    id: eventId,
    context: { taskTitle: 'Resolver task', projectName: 'Resolver project', projectLevel: 'read' },
  });
  expect(await db.select().from(notifications)).toEqual(before);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const latest = (await (
    await apiRequest(app, '/notifications', { token: reader.token })
  ).json()) as { items: { id: string }[] };
  expect(latest.items.some((row) => row.id === eventId)).toBe(false);
});

it('returns the same generic 404 for another owner, unknown, lost access and hidden/deleted resources; no admin bypass', async () => {
  await expectError(await resolve(eventId, writer.token), 404, 'NOT_FOUND');
  await expectError(await resolve(randomUUID()), 404, 'NOT_FOUND');
  await expectError(await resolve('malformed'), 400, 'VALIDATION_ERROR');
  await db.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, taskId));
  await expectError(await resolve(), 404, 'NOT_FOUND');
  await db.update(tasks).set({ teamOverride: false }).where(eq(tasks.id, taskId));
  await revokeProjectAccess(projectId, reader.id);
  await expectError(await resolve(), 404, 'NOT_FOUND');
  await seedProjectAccess(projectId, [{ ...reader, level: 'read' }]);
  expect((await resolve()).status).toBe(200);
  await db.delete(tasks).where(eq(tasks.id, taskId));
  await expectError(await resolve(), 404, 'NOT_FOUND');
});

it('checks task-owned private note ACL and parent task ACL before projecting context', async () => {
  await db
    .update(notifications)
    .set({ type: 'note_mentioned', resourceType: 'note', resourceId: noteId })
    .where(eq(notifications.id, eventId));
  expect((await resolve()).status).toBe(200);
  await db.update(notes).set({ teamOverride: true }).where(eq(notes.id, noteId));
  await expectError(await resolve(), 404, 'NOT_FOUND');
  await db.update(notes).set({ teamOverride: false }).where(eq(notes.id, noteId));
  await db.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, taskId));
  await expectError(await resolve(), 404, 'NOT_FOUND');
});

it('resolves moved content only using the currently authorized destination context', async () => {
  const [destination] = await db
    .insert(projects)
    .values({ name: 'Destination project' })
    .returning();
  await db.transaction(async (tx) => {
    await tx.update(tasks).set({ projectId: destination!.id }).where(eq(tasks.id, taskId));
    await retargetNotifications(tx, 'task', [taskId], destination!.id);
  });
  await expectError(await resolve(), 404, 'NOT_FOUND');
  await seedProjectAccess(destination!.id, [{ ...reader, level: 'read' }]);
  const result = notificationSchema.parse(await (await resolve()).json());
  expect(result).toMatchObject({
    projectId: destination!.id,
    context: { projectName: 'Destination project' },
  });
  await db.delete(projects).where(eq(projects.id, destination!.id));
  await expectError(await resolve(), 404, 'NOT_FOUND');
});

it('supports read-scope bearer resolution; preserves unread state and mixed-auth rejection', async () => {
  const rawToken = `pmg_${randomBytes(32).toString('base64url')}`;
  await db.insert(apiTokens).values({
    userId: reader.id,
    name: 'Resolver fixture',
    prefix: rawToken.slice(0, 12),
    tokenHash: hashToken(rawToken),
    scope: 'read',
    expiresAt: new Date(Date.now() + 3600_000),
  });
  await db.update(notifications).set({ readAt: null }).where(eq(notifications.id, eventId));
  const response = await apiRequest(app, `/notifications/${eventId}`, {
    headers: { Authorization: `Bearer ${rawToken}` },
  });
  expect(response.status).toBe(200);
  expect(notificationSchema.parse(await response.json()).readAt).toBeNull();
  const [row] = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.id, eventId), eq(notifications.userId, reader.id)));
  expect(row!.readAt).toBeNull();
  await expectError(
    await apiRequest(app, `/notifications/${eventId}`, {
      token: reader.token,
      headers: { Authorization: `Bearer ${rawToken}` },
    }),
    400,
    'AMBIGUOUS_AUTH',
  );
});
