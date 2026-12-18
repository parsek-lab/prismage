import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { notificationsSchema, type Me, type Notification } from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import * as dbClient from '../db/client';
import { notes, notifications, projects, projectTeams, tasks, users } from '../db/schema';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor, expectError } from '../test/http';
import { revokeProjectAccess, seedProjectAccess } from '../test/project-access';
import { listNotifications, retargetNotifications } from './notifications';

type Actor = { id: string; email: string; token: string; me: Me };
const db = getDb();
const app = createApp();
let reader: Actor;
let writer: Actor;
let projectId: string;
let taskId: string;
let noteId: string;
let taskNoteId: string;
let readerTeam: string;

beforeAll(assertEmptyDb);
beforeEach(async () => {
  reader = await createActor({ isAdmin: false });
  writer = await createActor({ isAdmin: false });
  const [project] = await db.insert(projects).values({ name: 'Original project' }).returning();
  projectId = project!.id;
  await seedProjectAccess(projectId, [writer, { ...reader, level: 'read' }]);
  // The helper creates one team per actor; the sole read grant belongs to the reader.
  const [grant] = await db
    .select()
    .from(projectTeams)
    .where(and(eq(projectTeams.projectId, projectId), eq(projectTeams.level, 'read')));
  readerTeam = grant!.teamId;
  const [task] = await db
    .insert(tasks)
    .values({ projectId, title: 'Original task', createdBy: writer.id })
    .returning();
  taskId = task!.id;
  const [note, taskNote] = await db
    .insert(notes)
    .values([
      { projectId, body: 'Project note', createdBy: writer.id },
      { taskId, body: 'Task note', createdBy: writer.id },
    ])
    .returning();
  noteId = note!.id;
  taskNoteId = taskNote!.id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

async function seedEvents() {
  await db.insert(notifications).values([
    ...(['task_assigned', 'task_mentioned'] as const).map((type) => ({
      type,
      userId: reader.id,
      actorId: writer.id,
      projectId,
      resourceType: 'task' as const,
      resourceId: taskId,
    })),
    {
      type: 'task_status_changed',
      userId: reader.id,
      actorId: writer.id,
      projectId,
      resourceType: 'task',
      resourceId: taskId,
      payload: {
        taskId,
        projectId,
        title: 'Historical title',
        oldStatus: 'todo',
        newStatus: 'doing',
      },
    },
    ...[noteId, taskNoteId].map((resourceId) => ({
      type: 'note_mentioned' as const,
      userId: reader.id,
      actorId: writer.id,
      projectId,
      resourceType: 'note' as const,
      resourceId,
    })),
    {
      type: 'project_shared',
      userId: reader.id,
      actorId: writer.id,
      projectId,
      resourceType: 'project',
      resourceId: projectId,
    },
  ]);
}
const list = async () => {
  const response = await apiRequest(app, '/notifications', { token: reader.token });
  expect(response.status).toBe(200);
  return notificationsSchema.parse(await response.json());
};
const expectedContext = (
  notification: Notification,
  level = 'read',
  projectName = 'Renamed project',
) => ({
  projectName,
  // A task note carries its parent task title; a project note has none.
  taskTitle:
    notification.resourceType === 'task' || notification.resourceId === taskNoteId
      ? 'Renamed task'
      : null,
  projectLevel: level,
});

it('enriches every legacy event with current authorized names and access, without rewriting payloads', async () => {
  await seedEvents();
  const persisted = await db.select().from(notifications);
  await db.update(projects).set({ name: 'Renamed project' }).where(eq(projects.id, projectId));
  await db.update(tasks).set({ title: 'Renamed task' }).where(eq(tasks.id, taskId));
  const response = await list();
  expect(response.items).toHaveLength(6);
  expect(response.unreadCount).toBe(6);
  for (const item of response.items) expect(item.context).toEqual(expectedContext(item));
  expect(response.items.find((item) => item.type === 'task_status_changed')?.payload).toMatchObject(
    { title: 'Historical title', oldStatus: 'todo', newStatus: 'doing' },
  );
  expect(
    response.items
      .filter((item) => item.type !== 'task_status_changed')
      .every((item) => item.payload === null),
  ).toBe(true);
  expect(await db.select().from(notifications)).toEqual(persisted);
  await db
    .update(projectTeams)
    .set({ level: 'write' })
    .where(and(eq(projectTeams.projectId, projectId), eq(projectTeams.teamId, readerTeam)));
  for (const item of (await list()).items) expect(item.context.projectLevel).toBe('write');
  // Multiple teams: the highest grant wins, including for actual admin readers.
  await seedProjectAccess(projectId, [{ ...reader, level: 'read' }]);
  expect((await list()).items.every((item) => item.context.projectLevel === 'write')).toBe(true);
  await db.update(projectTeams).set({ level: 'read' }).where(eq(projectTeams.projectId, projectId));
  await db.update(users).set({ isAdmin: true }).where(eq(users.id, reader.id));
  expect((await list()).items.every((item) => item.context.projectLevel === 'read')).toBe(true);
  await revokeProjectAccess(projectId, reader.id);
  expect(await list()).toEqual({ items: [], unreadCount: 0 });
});

it('omits hidden/deleted task and note names and their unread totals in settled state', async () => {
  await seedEvents();
  await db.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, taskId));
  await db.update(notes).set({ teamOverride: true }).where(eq(notes.id, noteId));
  const response = await list();
  expect(response.items.map((item) => item.type)).toEqual(['project_shared']);
  expect(response.unreadCount).toBe(1);
  await db.delete(tasks).where(eq(tasks.id, taskId));
  await db.delete(notes).where(eq(notes.id, noteId));
  expect((await list()).unreadCount).toBe(1);
  await db.delete(projects).where(eq(projects.id, projectId));
  expect(await list()).toEqual({ items: [], unreadCount: 0 });
});

it('rechecks target access when it changes after the initial page query', async () => {
  await seedEvents();
  vi.spyOn(dbClient, 'getDb').mockReturnValue(db);
  const originalSelect = db.select.bind(db);
  // Inject a revocation at the actor-read boundary, after the page has already been selected.
  vi.spyOn(db, 'select')
    .mockImplementationOnce(originalSelect)
    .mockImplementationOnce(
      () =>
        ({
          from: () => ({
            where: async () => {
              await db.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, taskId));
              return [];
            },
          }),
        }) as unknown as ReturnType<typeof db.select>,
    );
  const response = await listNotifications(reader.me, { unread: false });
  expect(response.items.map((item) => item.resourceId).sort()).toEqual([noteId, projectId].sort());
  expect(response.unreadCount).toBe(2);
});

it('keeps moved task and task-note context on the authorized destination project', async () => {
  await seedEvents();
  const [destination] = await db.insert(projects).values({ name: 'Destination' }).returning();
  await seedProjectAccess(destination!.id, [reader, writer]);
  await db.transaction(async (tx) => {
    await tx
      .update(tasks)
      .set({ projectId: destination!.id, title: 'Renamed task' })
      .where(eq(tasks.id, taskId));
    await retargetNotifications(tx, 'task', [taskId], destination!.id);
    await retargetNotifications(tx, 'note', [taskNoteId], destination!.id);
  });
  const moved = (await list()).items.filter(
    (item) => item.resourceId === taskId || item.resourceId === taskNoteId,
  );
  expect(moved).toHaveLength(4);
  for (const item of moved) {
    expect(item.projectId).toBe(destination!.id);
    expect(item.context).toEqual(expectedContext(item, 'write', 'Destination'));
  }
  await revokeProjectAccess(destination!.id, reader.id);
  expect((await list()).items).toHaveLength(2);
});

it('keeps the current destination when a task and its note move between page and context reads', async () => {
  await seedEvents();
  const [destination] = await db.insert(projects).values({ name: 'New destination' }).returning();
  await seedProjectAccess(destination!.id, [reader, writer]);
  vi.spyOn(dbClient, 'getDb').mockReturnValue(db);
  const originalSelect = db.select.bind(db);
  vi.spyOn(db, 'select')
    .mockImplementationOnce(originalSelect)
    .mockImplementationOnce(
      () =>
        ({
          from: () => ({
            where: async () => {
              await db.transaction(async (tx) => {
                await tx
                  .update(tasks)
                  .set({ projectId: destination!.id })
                  .where(eq(tasks.id, taskId));
                await retargetNotifications(tx, 'task', [taskId], destination!.id);
                await retargetNotifications(tx, 'note', [taskNoteId], destination!.id);
              });
              await revokeProjectAccess(projectId, reader.id);
              return [];
            },
          }),
        }) as unknown as ReturnType<typeof db.select>,
    );
  const response = await listNotifications(reader.me, { unread: false });
  expect(response.items).toHaveLength(4);
  for (const item of response.items) {
    expect(item.projectId).toBe(destination!.id);
    expect(item.context.projectName).toBe('New destination');
  }
});

it('batches context/actors for a full page and preserves recipient-only idempotent read mutations', async () => {
  await db.insert(notifications).values(
    Array.from({ length: 50 }, () => ({
      userId: reader.id,
      actorId: writer.id,
      type: 'task_assigned' as const,
      resourceType: 'task' as const,
      resourceId: taskId,
      projectId,
    })),
  );
  vi.spyOn(dbClient, 'getDb').mockReturnValue(db);
  const select = vi.spyOn(db, 'select');
  const response = await listNotifications(reader.me, { unread: false });
  expect(response.items).toHaveLength(50);
  expect(select).toHaveBeenCalledTimes(4); // page, actors, context, unread count
  select.mockRestore();
  const id = response.items[0]!.id;
  await expectError(
    await apiRequest(app, `/notifications/${id}/read`, { token: writer.token, method: 'POST' }),
    404,
    'NOT_FOUND',
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const marked = await apiRequest(app, `/notifications/${id}/read`, {
      token: reader.token,
      method: 'POST',
    });
    expect(await marked.json()).toEqual({ unreadCount: 49 });
  }
  await expectError(
    await apiRequest(app, `/notifications/${randomUUID()}/read`, {
      token: reader.token,
      method: 'POST',
    }),
    404,
    'NOT_FOUND',
  );
  const unread = await listNotifications(reader.me, { unread: true });
  expect(unread.items).toHaveLength(49);
  expect(unread.items.every((item) => item.readAt === null)).toBe(true);
});
