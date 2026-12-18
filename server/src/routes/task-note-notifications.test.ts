import { randomUUID } from 'node:crypto';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { notificationsSchema, noteSchema } from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import {
  itemTeams,
  notes,
  notifications,
  notificationTypePreferences,
  projects,
  projectTeams,
  pushDeliveries,
  settings,
  taskSubscribers,
  tasks,
  users,
} from '../db/schema';
import { hashToken } from '../lib/session';
import type { sendWebPush } from '../lib/web-push';
import { notifyTaskNoteAdded, taskNoteSubscriberIds } from '../services/notifications';
import { patchPushPreferences, pushPreferences, registerPushDevice } from '../services/push';
import { dispatchPushBatch } from '../services/push-delivery';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor, expectError } from '../test/http';
import { revokeProjectAccess, seedTeam } from '../test/project-access';
import { browserSubscription, pushTestConfig, seedPushHeartbeat } from '../test/push';

const db = getDb();
const app = createApp();
type Actor = Awaited<ReturnType<typeof createActor>>;
let author: Actor;
let subscriber: Actor;
let mentioned: Actor;
let newcomer: Actor;
let projectId: string;
let taskId: string;
const request = (path: string, who = author, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { token: who.token, method, data });
const add = (body = 'Private note body canary', task = true) =>
  request(`/projects/${projectId}/notes`, author, 'POST', { body, ...(task ? { taskId } : {}) });
const events = () => db.select().from(notifications);
const inbox = async (who = subscriber) =>
  notificationsSchema.parse(await (await request('/notifications', who)).json());

beforeAll(assertEmptyDb);
beforeEach(async () => {
  vi.stubEnv('PUSH_ENABLED', 'false');
  vi.stubEnv('TASK_NOTE_NOTIFICATIONS_ENABLED', 'true');
  [author, subscriber, mentioned, newcomer] = await Promise.all([
    createActor(),
    createActor(),
    createActor(),
    createActor(),
  ]);
  projectId = randomUUID();
  taskId = randomUUID();
  await db.insert(projects).values({ id: projectId, name: 'Current project' });
  for (const person of [author, subscriber, mentioned, newcomer]) {
    const teamId = await seedTeam([person]);
    await db.insert(projectTeams).values({ projectId, teamId, level: 'write' });
  }
  await db
    .insert(tasks)
    .values({ id: taskId, projectId, title: 'Secret task title canary', createdBy: author.id });
  await db
    .insert(taskSubscribers)
    .values([author, subscriber, mentioned].map((person) => ({ taskId, userId: person.id })));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await resetDb();
  await db.delete(settings).where(like(settings.key, 'push.runtime.v1%'));
});
afterAll(async () => {
  await getSql().end();
});

it.each([undefined, 'true', 'TRUE', '1'])(
  'keeps the producer on by default for value %s',
  async (value) => {
    vi.stubEnv('TASK_NOTE_NOTIFICATIONS_ENABLED', value);
    expect((await add()).status).toBe(201);
    expect((await events()).find((n) => n.userId === subscriber.id)?.type).toBe('task_note_added');
  },
);

it.each(['false'])(
  'keeps the new producer off for rollout value %s without disabling existing mentions',
  async (value) => {
    vi.stubEnv('TASK_NOTE_NOTIFICATIONS_ENABLED', value);
    await seedTeam([author, mentioned]);
    expect((await add(`Hi @${mentioned.email}`)).status).toBe(201);
    expect((await events()).map((event) => [event.userId, event.type])).toEqual([
      [mentioned.id, 'note_mentioned'],
    ]);
  },
);

it('notifies other current subscribers once, targeting the real note with no content payload', async () => {
  const response = await add();
  expect(response.status).toBe(201);
  const note = noteSchema.parse(await response.json());
  expect((await events()).map((n) => n.userId).sort()).toEqual(
    [subscriber.id, mentioned.id].sort(),
  );
  for (const n of await events()) {
    expect(n).toMatchObject({
      type: 'task_note_added',
      resourceType: 'note',
      resourceId: note.id,
      projectId,
      actorId: author.id,
      payload: null,
    });
  }
  const list = await inbox();
  expect(list.unreadCount).toBe(1);
  expect(list.items[0]).toMatchObject({
    resourceId: note.id,
    context: { projectName: 'Current project', taskTitle: 'Secret task title canary' },
    payload: null,
  });
  const eventId = list.items[0]!.id;
  expect((await request(`/notifications/${eventId}`, subscriber)).status).toBe(200);
  await expectError(await request(`/notifications/${eventId}`, newcomer), 404, 'NOT_FOUND');
  expect((await request(`/notifications/${eventId}/read`, subscriber, 'POST')).status).toBe(200);
  expect((await inbox()).unreadCount).toBe(0);
  expect((await inbox()).items).toHaveLength(1);
  expect((await request('/notifications/read-all', mentioned, 'POST')).status).toBe(200);
});

it('gives actual successful mentions precedence, including newly subscribed mentions and self suppression', async () => {
  await seedTeam([author, mentioned, newcomer]);
  const response = await add(
    `Hi @${mentioned.email} @${mentioned.email.toUpperCase()} @${newcomer.email} @${author.email}`,
  );
  expect(response.status).toBe(201);
  expect((await events()).map((n) => [n.userId, n.type]).sort()).toEqual(
    [
      [subscriber.id, 'task_note_added'],
      [mentioned.id, 'note_mentioned'],
      [newcomer.id, 'note_mentioned'],
    ].sort(),
  );
  expect(
    await db.select().from(taskSubscribers).where(eq(taskSubscribers.userId, newcomer.id)),
  ).toHaveLength(1);
});

it('does not suppress an authorized subscriber just because an unsuccessful mention appears in text', async () => {
  // Project access is via distinct teams; no team is shared with the author for mentions.
  expect((await add(`@${subscriber.email}`)).status).toBe(201);
  expect((await events()).find((n) => n.userId === subscriber.id)?.type).toBe('task_note_added');
});

it('does not generate creation events for project notes or edits, but distinct notes each notify', async () => {
  expect((await add('Project note', false)).status).toBe(201);
  expect(await events()).toHaveLength(0);
  const note = noteSchema.parse(await (await add()).json());
  expect((await request(`/notes/${note.id}`, author, 'PATCH', { body: 'Edited' })).status).toBe(
    200,
  );
  expect(await events()).toHaveLength(2);
  expect((await add('Second note')).status).toBe(201);
  expect(await events()).toHaveLength(4);
});

it('excludes disabled and revoked subscribers without removing their historical subscriptions', async () => {
  await db.update(users).set({ status: 'disabled' }).where(eq(users.id, mentioned.id));
  await revokeProjectAccess(projectId, subscriber.id);
  expect((await add()).status).toBe(201);
  expect(await events()).toHaveLength(0);
  expect(await db.select().from(taskSubscribers)).toHaveLength(3);
});

it('rechecks both the note ACL and task authorization after capturing subscribers', async () => {
  await db.transaction(async (tx) => {
    const [note] = await tx
      .insert(notes)
      .values({ taskId, body: 'Hidden note', createdBy: author.id })
      .returning();
    const captured = await taskNoteSubscriberIds(tx, author.me, taskId, note!.id);
    expect(captured).toHaveLength(2);
    const [unrelated] = await tx
      .insert(notes)
      .values({ projectId, body: 'Not owned by this task', createdBy: author.id })
      .returning();
    expect(await taskNoteSubscriberIds(tx, author.me, taskId, unrelated!.id)).toEqual([]);
    await tx.update(notes).set({ teamOverride: true }).where(eq(notes.id, note!.id));
    await notifyTaskNoteAdded(
      tx,
      author.me,
      { id: note!.id, taskId, projectId },
      captured,
      new Set(),
    );
    expect(await tx.select().from(notifications)).toHaveLength(0);
    await tx.update(notes).set({ teamOverride: false }).where(eq(notes.id, note!.id));
    await tx.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, taskId));
    await notifyTaskNoteAdded(
      tx,
      author.me,
      { id: note!.id, taskId, projectId },
      captured,
      new Set(),
    );
    expect(await tx.select().from(notifications)).toHaveLength(0);
    await tx.update(tasks).set({ teamOverride: false }).where(eq(tasks.id, taskId));
    await tx.delete(taskSubscribers).where(eq(taskSubscribers.taskId, taskId));
    await notifyTaskNoteAdded(
      tx,
      author.me,
      { id: note!.id, taskId, projectId },
      captured,
      new Set(),
    );
    expect(await tx.select().from(notifications)).toHaveLength(0);
  });
});

it('hides existing events/counts/show on note ACL loss and on task loss even if the note stays readable', async () => {
  const note = noteSchema.parse(await (await add()).json());
  const id = (await inbox()).items[0]!.id;
  // A new note starts with its own read rows for the task's teams; this test is about losing them.
  await db.delete(itemTeams).where(eq(itemTeams.resourceId, note.id));
  await db.update(notes).set({ teamOverride: true }).where(eq(notes.id, note.id));
  expect(await inbox()).toMatchObject({ items: [], unreadCount: 0 });
  await expectError(await request(`/notifications/${id}`, subscriber), 404, 'NOT_FOUND');
  await db.update(notes).set({ teamOverride: false }).where(eq(notes.id, note.id));
  await db.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, taskId));
  // A note override cannot restore what the task denies: the note and its event stay hidden.
  await db.update(notes).set({ teamOverride: true }).where(eq(notes.id, note.id));
  const teamId = await seedTeam([subscriber]);
  await db.insert(projectTeams).values({ projectId, teamId, level: 'read' });
  await db
    .insert(itemTeams)
    .values({ resourceType: 'note', resourceId: note.id, teamId, level: 'read' });
  await expectError(await request(`/notes/${note.id}`, subscriber), 404, 'NOT_FOUND');
  expect(await inbox()).toMatchObject({ items: [], unreadCount: 0 });
  await expectError(await request(`/notifications/${id}`, subscriber), 404, 'NOT_FOUND');
});

/** Restricts the task to a new team of the author only, leaving the project teams untouched. */
async function restrictTaskToAuthor() {
  const teamId = await seedTeam([author]);
  await db.insert(projectTeams).values({ projectId, teamId, level: 'write' });
  await db.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, taskId));
  await db
    .insert(itemTeams)
    .values({ resourceType: 'task', resourceId: taskId, teamId, level: 'write' });
}

it('hides an existing task note event from a team removed from the task, and shows it again on restore', async () => {
  const note = noteSchema.parse(await (await add()).json());
  const id = (await inbox()).items[0]!.id;
  expect((await inbox()).unreadCount).toBe(1);
  await restrictTaskToAuthor();
  // The note keeps its own read rows for the subscriber's team, yet the task no longer allows it.
  expect(await inbox()).toMatchObject({ items: [], unreadCount: 0 });
  await expectError(await request(`/notifications/${id}`, subscriber), 404, 'NOT_FOUND');
  await expectError(await request(`/notes/${note.id}`, subscriber), 404, 'NOT_FOUND');
  await db.update(tasks).set({ teamOverride: false }).where(eq(tasks.id, taskId));
  expect((await inbox()).unreadCount).toBe(1);
  expect((await request(`/notes/${note.id}`, subscriber)).status).toBe(200);
});

it('notifies neither a subscriber nor a mentioned user who cannot read the task', async () => {
  await restrictTaskToAuthor();
  expect((await add(`Hi @${mentioned.email}`)).status).toBe(201);
  expect(await events()).toEqual([]);
  expect(await inbox(subscriber)).toMatchObject({ items: [], unreadCount: 0 });
  expect(await inbox(mentioned)).toMatchObject({ items: [], unreadCount: 0 });
});

it('retargets task/note moves and hides deleted notes using the existing note-resource contract', async () => {
  const note = noteSchema.parse(await (await add()).json());
  const id = (await inbox()).items[0]!.id;
  const destination = randomUUID();
  await db.insert(projects).values({ id: destination, name: 'Moved project' });
  const teamId = await seedTeam([author, subscriber, mentioned]);
  await db.insert(projectTeams).values({ projectId: destination, teamId, level: 'write' });
  expect(
    (await request(`/tasks/${taskId}/move`, author, 'POST', { projectId: destination })).status,
  ).toBe(200);
  expect((await inbox()).items[0]).toMatchObject({
    projectId: destination,
    resourceId: note.id,
    context: { projectName: 'Moved project', taskTitle: 'Secret task title canary' },
  });
  expect((await request(`/notes/${note.id}/move`, author, 'POST', { projectId })).status).toBe(200);
  expect((await inbox()).items[0]).toMatchObject({ projectId, resourceId: note.id });
  expect((await request(`/notes/${note.id}`, author, 'DELETE')).status).toBe(204);
  expect(await inbox()).toMatchObject({ items: [], unreadCount: 0 });
  await expectError(await request(`/notifications/${id}`, subscriber), 404, 'NOT_FOUND');
});

it('rolls back the note, successful mentions and autosubscriptions if subscriber event storage fails', async () => {
  await seedTeam([author, newcomer]);
  await getSql()
    .unsafe(`create function note_event_reject() returns trigger language plpgsql as $$ begin
    if NEW.type = 'task_note_added' then raise exception 'test notification failure'; end if; return NEW; end $$`);
  await getSql().unsafe(
    'create trigger note_event_reject before insert on notifications for each row execute function note_event_reject()',
  );
  try {
    await expectError(await add(`@${newcomer.email}`), 500, 'INTERNAL_ERROR');
    expect(await db.select().from(notes)).toHaveLength(0);
    expect(await events()).toHaveLength(0);
    expect(await db.select().from(taskSubscribers)).toHaveLength(3);
  } finally {
    await getSql().unsafe('drop trigger note_event_reject on notifications');
    await getSql().unsafe('drop function note_event_reject()');
  }
});

async function enroll() {
  pushTestConfig();
  await seedPushHeartbeat();
  const account = await patchPushPreferences(subscriber.id, { revision: 0, pushEnabled: true });
  const device = await registerPushDevice(subscriber.id, hashToken(subscriber.token), {
    revision: account.revision,
    intent: 'enable',
    bindingId: null,
    keyId: 'test-key',
    label: 'Fake test browser',
    subscription: browserSubscription(),
  });
  return device.preferencesRevision;
}

it('keeps new and missing stored type preferences off; explicit opt-in enqueues only later events with generic fake push', async () => {
  expect((await pushPreferences(subscriber.id)).types.task_note_added).toBe(false);
  const revision = await enroll();
  expect((await pushPreferences(subscriber.id)).types.task_note_added).toBe(false);
  await db
    .delete(notificationTypePreferences)
    .where(
      and(
        eq(notificationTypePreferences.userId, subscriber.id),
        eq(notificationTypePreferences.type, 'task_note_added'),
      ),
    );
  expect((await pushPreferences(subscriber.id)).types.task_note_added).toBe(false);
  expect((await add('Before opt in')).status).toBe(201);
  expect(await db.select().from(pushDeliveries)).toHaveLength(0);
  await patchPushPreferences(subscriber.id, { revision, types: { task_note_added: true } });
  expect((await add('After opt in body canary')).status).toBe(201);
  expect(await db.select().from(pushDeliveries)).toHaveLength(1);
  const transport = vi.fn<typeof sendWebPush>(async () => ({
    status: 201,
    retryAfterSeconds: null,
  }));
  expect((await dispatchPushBatch({ transport })).accepted).toBe(1);
  expect(transport).toHaveBeenCalledTimes(1);
  const payload = transport.mock.calls[0]?.[1];
  expect(payload).toMatchObject({ v: 1, notificationId: expect.any(String) });
  expect(JSON.stringify(payload)).not.toMatch(/canary|Current project|Secret task/);
});

it('cancels queued note events after task revocation, without invoking push transport', async () => {
  const revision = await enroll();
  await patchPushPreferences(subscriber.id, { revision, types: { task_note_added: true } });
  expect((await add()).status).toBe(201);
  expect(await db.select().from(pushDeliveries)).toHaveLength(1);
  await db.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, taskId));
  const transport = vi.fn(async () => ({ status: 201, retryAfterSeconds: null }));
  const result = await dispatchPushBatch({ transport });
  expect(result.accepted).toBe(0);
  expect(result.terminal).toBe(1);
  expect(transport).not.toHaveBeenCalled();
});

it('rolls back note storage when the opted-in fake push outbox cannot store delivery', async () => {
  const revision = await enroll();
  await patchPushPreferences(subscriber.id, { revision, types: { task_note_added: true } });
  await getSql().unsafe(
    `create function note_enqueue_reject() returns trigger language plpgsql as $$ begin raise exception 'test enqueue failure'; end $$`,
  );
  await getSql().unsafe(
    'create trigger note_enqueue_reject before insert on push_deliveries for each row execute function note_enqueue_reject()',
  );
  try {
    await expectError(await add(), 500, 'INTERNAL_ERROR');
    expect(await db.select().from(notes)).toHaveLength(0);
    expect(await events()).toHaveLength(0);
    expect(await db.select().from(pushDeliveries)).toHaveLength(0);
  } finally {
    await getSql().unsafe('drop trigger note_enqueue_reject on push_deliveries');
    await getSql().unsafe('drop function note_enqueue_reject()');
  }
});
