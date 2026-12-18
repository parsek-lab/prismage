import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  notificationSchema,
  notificationsSchema,
  notesSchema,
  taskSchema,
  tasksSchema,
  unreadCountSchema,
  type Me,
} from 'shared';

import { createApp } from './app';
import { getDb, getSql } from './db/client';
import {
  notes,
  notifications,
  projects,
  projectTeams,
  taskSubscribers,
  teamMembers,
  tasks,
  users,
} from './db/schema';
import { parseMentions } from './services/notifications';
import { seedProjectAccess, seedTeam } from './test/project-access';
import { apiRequest, createActor, expectError } from './test/http';
import { assertEmptyDb, resetDb } from './test/db';

type Actor = { id: string; email: string; token: string; me: Me };
const db = getDb();
const app = createApp();
let actors: Record<'A' | 'M1' | 'M2' | 'M3' | 'G1' | 'G2', Actor>;
let projectId: string;
let otherProjectId: string;

const actor = (isAdmin: boolean, status: 'active' | 'disabled' = 'active'): Promise<Actor> =>
  createActor({ isAdmin, status });

const request = (path: string, who?: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who?.token, data });

async function json<T>(response: Response): Promise<T> {
  expect(response.ok).toBe(true);
  return (await response.json()) as T;
}

async function teamOf(who: Actor): Promise<string> {
  const [row] = await db
    .select({ id: teamMembers.teamId })
    .from(teamMembers)
    .innerJoin(projectTeams, eq(projectTeams.teamId, teamMembers.teamId))
    .where(and(eq(teamMembers.userId, who.id), eq(projectTeams.projectId, projectId)));
  if (!row) throw new Error('Missing fixture team');
  return row.id;
}

async function makeNote(
  creator: Actor,
  visibility: 'team' | 'private',
  parent = projectId,
): Promise<string> {
  const [row] = await db
    .insert(notes)
    .values({
      projectId: parent,
      body: `${visibility} note`,
      teamOverride: visibility === 'private',
      createdBy: creator.id,
    })
    .returning();
  if (!row) throw new Error('Missing fixture note');
  return row.id;
}

async function makeTask(
  creator: Actor,
  visibility: 'team' | 'private',
  extra: { assigneeId?: string; dueDate?: string; status?: 'todo' | 'doing' | 'done' } = {},
  parent = projectId,
): Promise<string> {
  const [row] = await db
    .insert(tasks)
    .values({
      projectId: parent,
      title: `${visibility} task`,
      createdBy: creator.id,
      ...extra,
    })
    .returning();
  if (!row) throw new Error('Missing fixture task');
  return row.id;
}

/** UTC calendar dates, because the due-soon shortcut compares in UTC. */
function utcDate(offsetDays: number): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays))
    .toISOString()
    .slice(0, 10);
}

beforeAll(async () => {
  await assertEmptyDb();
  await getSql()`select 1 from notes limit 1`;
});

beforeEach(async () => {
  vi.stubEnv('APP_URL', 'http://localhost:5183');
  actors = {
    A: await actor(true),
    M1: await actor(false),
    M2: await actor(false),
    M3: await actor(false),
    G1: await actor(false),
    G2: await actor(false),
  };
  const [project, otherProject] = await db
    .insert(projects)
    .values([{ name: 'Primary' }, { name: 'Other' }])
    .returning();
  if (!project || !otherProject) throw new Error('Missing fixture projects');
  projectId = project.id;
  otherProjectId = otherProject.id;
  await seedProjectAccess(projectId, [
    actors.A,
    actors.M1,
    actors.M2,
    { ...actors.G1, level: 'read' },
  ]);
  await seedProjectAccess(otherProjectId, [actors.A, actors.M3, { ...actors.G2, level: 'read' }]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await resetDb();
});

afterAll(async () => {
  await getSql().end();
});

describe('notes API', () => {
  it('creates, updates and validates notes', async () => {
    await expectError(
      await request(`/projects/${projectId}/notes`, actors.M1, 'POST', { body: '   ' }),
      400,
      'VALIDATION_ERROR',
    );
    const created = await json<{ id: string; teamOverride: boolean; projectId: string }>(
      await request(`/projects/${projectId}/notes`, actors.M1, 'POST', { body: '# Hello' }),
    );
    // New notes carry their own read-only team set (see note-default-access.test.ts).
    expect(created).toMatchObject({ projectId, teamOverride: true });
    const updated = await json<{ body: string; teamOverride: boolean }>(
      await request(`/notes/${created.id}`, actors.M1, 'PATCH', {
        body: 'Updated',
        teams: [],
      }),
    );
    expect(updated).toMatchObject({ body: 'Updated', teamOverride: true });
    // Immutable fields are rejected instead of silently ignored.
    await expectError(
      await request(`/notes/${created.id}`, actors.M1, 'PATCH', { projectId }),
      400,
      'VALIDATION_ERROR',
    );
    await expectError(
      await request(`/notes/${created.id}`, actors.M1, 'PATCH', {}),
      400,
      'VALIDATION_ERROR',
    );
    await expectError(
      await request(`/projects/${projectId}/notes`, undefined),
      401,
      'UNAUTHENTICATED',
    );
    expect((await request(`/notes/${created.id}`, actors.M1, 'DELETE')).status).toBe(204);
    expect((await db.select().from(notes)).length).toBe(0);
    expect(notesSchema.safeParse({ items: [] }).success).toBe(true);
  });
});

describe('tasks API', () => {
  it('creates tasks, rejects unreadable assignees and notifies the assignee once', async () => {
    await expectError(
      await request(`/projects/${projectId}/tasks`, actors.M1, 'POST', {
        title: 'Hidden assignee',
        assigneeId: actors.G2.id,
      }),
      409,
      'ASSIGNEE_CANNOT_READ',
    );
    await expectError(
      await request(`/projects/${projectId}/tasks`, actors.M1, 'POST', {
        title: 'Unknown assignee',
        assigneeId: randomUUID(),
      }),
      409,
      'ASSIGNEE_CANNOT_READ',
    );
    await expectError(
      await request(`/projects/${projectId}/tasks`, actors.M1, 'POST', {
        title: 'Bad date',
        dueDate: '2026-13-01',
      }),
      400,
      'VALIDATION_ERROR',
    );

    const task = await json<{ id: string; status: string; assignee: { id: string } | null }>(
      await request(`/projects/${projectId}/tasks`, actors.M1, 'POST', {
        title: 'Review',
        assigneeId: actors.M2.id,
        dueDate: utcDate(1),
      }),
    );
    expect(task).toMatchObject({ status: 'todo', assignee: { id: actors.M2.id } });
    const [notification] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, actors.M2.id));
    expect(notification).toMatchObject({ type: 'task_assigned', resourceId: task.id });

    // Re-assigning to the same person or editing other fields must not re-notify.
    await request(`/tasks/${task.id}`, actors.M1, 'PATCH', { title: 'Review again' });
    await request(`/tasks/${task.id}`, actors.M1, 'PATCH', { assigneeId: actors.M2.id });
    expect(
      await db.select().from(notifications).where(eq(notifications.resourceId, task.id)),
    ).toHaveLength(1);

    // Self-assignment by the actor never notifies.
    const own = await json<{ id: string }>(
      await request(`/projects/${projectId}/tasks`, actors.M1, 'POST', {
        title: 'Mine',
        assigneeId: actors.M1.id,
      }),
    );
    expect(
      await db.select().from(notifications).where(eq(notifications.resourceId, own.id)),
    ).toEqual([]);

    // Assigning to someone who cannot read the task conflicts and rolls back.
    await expectError(
      await request(`/tasks/${task.id}`, actors.M1, 'PATCH', { assigneeId: actors.G2.id }),
      409,
      'ASSIGNEE_CANNOT_READ',
    );
    expect(
      (
        await json<{ assignee: { id: string } | null }>(
          await request(`/tasks/${task.id}`, actors.M1),
        )
      ).assignee?.id,
    ).toBe(actors.M2.id);

    expect(taskSchema.safeParse({}).success).toBe(false);
    expect(tasksSchema.safeParse({ items: [] }).success).toBe(true);
  });

  it('lists my tasks across projects and applies the due-soon boundaries', async () => {
    await makeTask(actors.M1, 'team', { assigneeId: actors.M1.id, dueDate: utcDate(2) });
    await makeTask(actors.M1, 'team', { assigneeId: actors.M1.id, dueDate: utcDate(3) });
    await makeTask(actors.M1, 'team', { assigneeId: actors.M1.id, dueDate: utcDate(-1) });
    await makeTask(actors.M1, 'team', {
      assigneeId: actors.M1.id,
      dueDate: utcDate(1),
      status: 'done',
    });
    await makeTask(actors.M1, 'team', { assigneeId: actors.M1.id });
    const other = await makeTask(actors.M3, 'team', { assigneeId: actors.M1.id }, otherProjectId);
    const privateTask = await makeTask(actors.M1, 'private', { assigneeId: actors.M1.id });

    const all = await json<{ items: { id: string }[] }>(
      await request('/tasks?assignee=me', actors.M1),
    );
    // M3's task in another project is unreadable and must never be listed.
    expect(all.items.map((item) => item.id)).not.toContain(other);
    expect(all.items.map((item) => item.id)).toContain(privateTask);

    const dueSoon = await json<{ items: { id: string; status: string }[] }>(
      await request('/tasks?assignee=me&dueSoon=true', actors.M1),
    );
    expect(dueSoon.items).toHaveLength(2);
    expect(dueSoon.items.every((item) => item.status !== 'done')).toBe(true);

    await expectError(await request('/tasks', actors.M1), 400, 'VALIDATION_ERROR');
    await expectError(await request('/tasks?assignee=someone', actors.M1), 400, 'VALIDATION_ERROR');
  });
});

describe('notifications', () => {
  it('parses mentions once per email, lowercased', () => {
    expect(
      parseMentions('Hi @Alice@Example.com and @alice@example.com, cc @bob@example.com.'),
    ).toEqual(['alice@example.com', 'bob@example.com']);
    expect(parseMentions('no mentions here @not-an-email')).toEqual([]);
  });

  it('notifies readable active mentions only, never the actor', async () => {
    await seedTeam([actors.M1, actors.M2, actors.M3, actors.G2, actors.A]);
    const body = `Hello @${actors.M2.email.toUpperCase()} @${actors.M2.email} @${actors.M3.email} @${actors.G2.email} @${actors.M1.email} @${actors.A.email}`;
    const note = await json<{ id: string }>(
      await request(`/projects/${projectId}/notes`, actors.M1, 'POST', { body }),
    );
    const rows = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.resourceId, note.id), eq(notifications.type, 'note_mentioned')));
    const recipients = rows.map((row) => row.userId).sort();
    // M2 can read the project; M3 and G2 cannot; the actor and a disabled admin are skipped.
    expect(recipients).toEqual([actors.A.id, actors.M2.id].sort());

    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, actors.A.id));
    const second = await json<{ id: string }>(
      await request(`/projects/${projectId}/notes`, actors.M1, 'POST', {
        body: `Hi @${actors.A.email}`,
      }),
    );
    expect(
      await db.select().from(notifications).where(eq(notifications.resourceId, second.id)),
    ).toEqual([]);
  });

  it('notifies newly added project members without duplicating unchanged members', async () => {
    const notify = () =>
      db.select().from(notifications).where(eq(notifications.type, 'project_shared'));
    const current = await json<{ items: { id: string; level: 'read' | 'write' }[] }>(
      await request(`/projects/${projectId}/teams`, actors.M1),
    );
    const base = current.items.map(({ id, level }) => ({ teamId: id, level }));
    const put = (extra: { teamId: string; level?: 'read' | 'write' }[]) =>
      request(`/projects/${projectId}/teams`, actors.M1, 'PUT', { teams: [...base, ...extra] });
    const g2 = await seedTeam([actors.G2]);
    const m3 = await seedTeam([actors.M3]);
    await put([{ teamId: g2, level: 'read' }]);
    expect((await notify()).map((row) => row.userId)).toEqual([actors.G2.id]);
    await put([{ teamId: g2, level: 'write' }]);
    expect(await notify()).toHaveLength(1);
    await put([{ teamId: g2 }, { teamId: m3 }]);
    expect((await notify()).map((row) => row.userId).sort()).toEqual(
      [actors.G2.id, actors.M3.id].sort(),
    );
  });

  it('lists only readable rows, hides them after access is revoked and marks read', async () => {
    const note = await makeNote(actors.M1, 'private');
    const m2Team = await teamOf(actors.M2);
    const setNoteTeams = (teamIds: string[]) =>
      request(`/notes/${note}`, actors.M1, 'PATCH', {
        teams: teamIds.map((teamId) => ({ teamId, level: 'read' })),
      });
    await setNoteTeams([m2Team]);
    await db.insert(notifications).values([
      {
        userId: actors.M2.id,
        type: 'note_mentioned',
        resourceType: 'note',
        resourceId: note,
        projectId,
        actorId: actors.M1.id,
      },
      {
        userId: actors.M2.id,
        type: 'task_assigned',
        resourceType: 'task',
        resourceId: await makeTask(actors.M3, 'team', {}, otherProjectId),
        projectId,
        actorId: actors.M1.id,
      },
    ]);

    const listed = await json<{ items: { id: string }[]; unreadCount: number }>(
      await request('/notifications', actors.M2),
    );
    // The other project's task is unreadable, so only the note mention is visible.
    expect(listed.items).toHaveLength(1);
    expect(listed.unreadCount).toBe(1);

    await setNoteTeams([]);
    const afterRevoke = await json<{ items: unknown[]; unreadCount: number }>(
      await request('/notifications?unread=true', actors.M2),
    );
    expect(afterRevoke).toEqual({ items: [], unreadCount: 0 });

    await setNoteTeams([m2Team]);
    const [row] = await json<{ items: { id: string }[] }>(
      await request('/notifications', actors.M2),
    ).then((response) => response.items);
    if (!row) throw new Error('Missing notification');
    // Another user cannot mark it read, and receives 404 rather than 403.
    await expectError(
      await request(`/notifications/${row.id}/read`, actors.M3, 'POST'),
      404,
      'NOT_FOUND',
    );
    const marked = await json<{ unreadCount: number }>(
      await request(`/notifications/${row.id}/read`, actors.M2, 'POST'),
    );
    expect(marked).toEqual({ unreadCount: 0 });
    expect(unreadCountSchema.safeParse(marked).success).toBe(true);

    await db.insert(notifications).values({
      userId: actors.M2.id,
      type: 'note_mentioned',
      resourceType: 'note',
      resourceId: note,
      projectId,
      actorId: actors.M1.id,
    });
    const readAll = await json<{ unreadCount: number }>(
      await request('/notifications/read-all', actors.M2, 'POST'),
    );
    expect(readAll).toEqual({ unreadCount: 0 });
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, actors.M2.id));
    expect(rows.every((row) => row.readAt !== null)).toBe(true);
    expect(notificationsSchema.safeParse({ items: [], unreadCount: 0 }).success).toBe(true);
    expect(notificationSchema.safeParse({}).success).toBe(false);
  });
});

describe('mentions', () => {
  const subscribers = async (taskId: string) =>
    (await db.select().from(taskSubscribers).where(eq(taskSubscribers.taskId, taskId)))
      .map((row) => row.userId)
      .sort();
  const mentions = (type: 'note_mentioned' | 'task_mentioned') =>
    db
      .select()
      .from(notifications)
      .where(eq(notifications.type, type))
      .then((rows) => rows.map((row) => row.userId).sort());
  const newTask = async (who: Actor, description?: string) =>
    json<{ id: string }>(
      await request(`/projects/${projectId}/tasks`, who, 'POST', {
        title: 'Mentions',
        ...(description ? { description } : {}),
      }),
    );

  it('lists only active users who share a non-private team, admins included', async () => {
    await seedTeam([actors.M1, actors.M2, actors.A]);
    await seedTeam([actors.M1, actors.G2]);
    const disabled = await actor(false, 'disabled');
    await seedTeam([actors.M1, disabled]);
    const ids = async (who: Actor) =>
      (await json<{ items: { id: string }[] }>(await request('/users/mentionable', who))).items
        .map((item) => item.id)
        .sort();
    expect(await ids(actors.M1)).toEqual([actors.A.id, actors.G2.id, actors.M2.id].sort());
    // Sharing only a private team, or no team, never qualifies; admins get no wider list.
    expect(await ids(actors.G1)).toEqual([]);
    expect(await ids(actors.A)).toEqual([actors.M1.id, actors.M2.id].sort());
    await expectError(await request('/users/mentionable'), 401, 'UNAUTHENTICATED');
  });

  it('subscribes and notifies only shared-team users who can read the task', async () => {
    await seedTeam([actors.M1, actors.M2, actors.G1, actors.M3]);
    const body = `@${actors.M2.email} @${actors.G1.email} @${actors.M3.email} @${actors.A.email} @${actors.M1.email}`;
    const task = await newTask(actors.M1, body);
    // M3 cannot read the project and A shares no team with M1; the author is only the creator.
    expect(await subscribers(task.id)).toEqual([actors.G1.id, actors.M1.id, actors.M2.id].sort());
    expect(await mentions('task_mentioned')).toEqual([actors.G1.id, actors.M2.id].sort());
  });

  it('mentions in a task note subscribe to the task, plain notes only notify', async () => {
    await seedTeam([actors.M1, actors.M2]);
    const task = await newTask(actors.M1);
    await json(
      await request(`/projects/${projectId}/notes`, actors.M1, 'POST', {
        body: `Hi @${actors.M2.email}`,
        taskId: task.id,
      }),
    );
    expect(await subscribers(task.id)).toEqual([actors.M1.id, actors.M2.id].sort());
    expect(await mentions('note_mentioned')).toEqual([actors.M2.id]);
    const plain = await newTask(actors.M1);
    await json(
      await request(`/projects/${projectId}/notes`, actors.M1, 'POST', {
        body: `Hi @${actors.M2.email}`,
      }),
    );
    expect(await subscribers(plain.id)).toEqual([actors.M1.id]);
  });

  it('acts only on new mentions when editing and never unsubscribes', async () => {
    await seedTeam([actors.M1, actors.M2, actors.A]);
    const task = await newTask(actors.M1);
    const edit = (description: string) =>
      request(`/tasks/${task.id}`, actors.M1, 'PATCH', { description });
    expect((await edit(`@${actors.M2.email}`)).status).toBe(200);
    expect(await subscribers(task.id)).toEqual([actors.M1.id, actors.M2.id].sort());
    // Dropping the mention keeps the subscription; unsubscribing by hand is not undone by a re-save.
    expect((await edit('no mention')).status).toBe(200);
    expect(await subscribers(task.id)).toEqual([actors.M1.id, actors.M2.id].sort());
    await db.delete(taskSubscribers).where(eq(taskSubscribers.userId, actors.M2.id));
    expect((await edit(`@${actors.M2.email} and @${actors.A.email}`)).status).toBe(200);
    expect((await edit(`@${actors.M2.email} and @${actors.A.email}!`)).status).toBe(200);
    expect(await subscribers(task.id)).toEqual([actors.A.id, actors.M1.id, actors.M2.id].sort());
    // M2 was mentioned twice from scratch (no mention in between), A once.
    expect(await mentions('task_mentioned')).toEqual(
      [actors.A.id, actors.M2.id, actors.M2.id].sort(),
    );
  });

  it('notes notify on edit, once per new mention', async () => {
    await seedTeam([actors.M1, actors.M2]);
    const note = await json<{ id: string }>(
      await request(`/projects/${projectId}/notes`, actors.M1, 'POST', { body: 'Draft' }),
    );
    const edit = (body: string) => request(`/notes/${note.id}`, actors.M1, 'PATCH', { body });
    await edit(`Hi @${actors.M2.email}`);
    await edit(`Hi again @${actors.M2.email}`);
    expect(await mentions('note_mentioned')).toEqual([actors.M2.id]);
  });
});
