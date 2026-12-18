import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  noteSchema,
  notesSchema,
  notificationsSchema,
  assetDetailSchema,
  projectAssetSchema,
  projectAssetsSchema,
  projectsSchema,
  taskSchema,
  taskSubscribersSchema,
  tasksSchema,
  type Me,
  type Task,
  type TaskStatus,
  TASK_STATUSES,
} from 'shared';

vi.mock('../lib/files', async (original) => ({
  ...(await original<typeof import('../lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import {
  apiTokens,
  assets,
  auditLog,
  notes,
  notifications,
  projectAssets,
  projectTeams,
  teamMembers,
  projects,
  taskRanks,
  taskSubscribers,
  users,
} from '../db/schema';
import * as auditModule from '../lib/audit';
import { fileStore } from '../lib/files';
import { hashToken } from '../lib/session';
import { seedProjectAccess } from '../test/project-access';
import { apiRequest, createActor, expectError } from '../test/http';
import { assertEmptyDb, resetDb } from '../test/db';

type Actor = { id: string; token: string; me: Me };
const db = getDb();
const app = createApp();
let writer: Actor;
let reader: Actor;
let outsider: Actor;
let admin: Actor;
let projectId: string;
let otherProjectId: string;
const actor = (isAdmin = false): Promise<Actor> => createActor({ isAdmin });
const request = (path: string, who = writer, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data });
const error = expectError<{ error: { taskIds?: string[] } }>;
/** Deleting something that owns assets needs the previewed fingerprint and an explicit choice. */
async function deleteWith(path: string, who: Actor, choice: Record<string, unknown>) {
  const preview = (await (await request(`${path}/deletion-preview`, who)).json()) as {
    fingerprint: string;
  };
  return request(path, who, 'DELETE', { ...choice, fingerprint: preview.fingerprint });
}
async function makeTask(
  input: { assigneeId?: string; title?: string; dueDate?: string; status?: TaskStatus } = {},
  parent = projectId,
) {
  const body = { title: 'Release checklist', ...input };
  let response = await request(`/projects/${parent}/tasks`, writer, 'POST', body);
  // A read-only assignee is asked about first (agent-task-default-access); these tests predate
  // the question, so they answer No, which keeps the level the assignee had before it existed.
  if (response.status === 409) {
    const { error } = (await response.json()) as {
      error: { code: string; assigneeAccess: { precondition: string } };
    };
    expect(error.code).toBe('ASSIGNEE_READ_ONLY');
    response = await request(`/projects/${parent}/tasks`, writer, 'POST', {
      ...body,
      assigneeAccess: 'read-only',
      accessPrecondition: error.assigneeAccess.precondition,
    });
  }
  expect(response.status).toBe(201);
  return taskSchema.parse(await response.json());
}
async function makeLink(parent = projectId, file = false) {
  const [asset] = await db
    .insert(assets)
    .values({
      kind: file ? 'file' : 'link',
      status: 'ready',
      name: 'Release document',
      uploadedBy: writer.id,
      url: file ? null : 'https://example.com/release',
      blobPathname: file ? `assets/${randomUUID()}/report.pdf` : null,
      contentType: file ? 'application/pdf' : null,
      sizeBytes: file ? 100 : null,
    })
    .returning();
  if (!asset) throw new Error('Missing fixture asset');
  const [link] = await db
    .insert(projectAssets)
    .values({ projectId: parent, assetId: asset.id, createdBy: writer.id })
    .returning();
  if (!link) throw new Error('Missing fixture link');
  return { asset, link };
}
/** A file asset owned by the task, inserted directly: uploads need a real store. */
async function makeTaskFile(taskId: string) {
  const { asset, link } = await makeLink(projectId, true);
  const [owned] = await db
    .update(projectAssets)
    .set({ projectId: null, taskId })
    .where(eq(projectAssets.id, link.id))
    .returning();
  return { asset, link: owned! };
}
const addToTask = (taskId: string, parent = projectId, who = writer) =>
  request(`/projects/${parent}/assets`, who, 'POST', {
    kind: 'link',
    name: 'Release document',
    url: 'https://example.com/release',
    taskId,
  });
const subscription = (id: string, userId: string, who = writer, method = 'PUT') =>
  request(`/tasks/${id}/subscribers/${userId}`, who, method);
async function subscribers(id: string, who = writer) {
  return taskSubscribersSchema
    .parse(await (await request(`/tasks/${id}/subscribers`, who)).json())
    .items.map((user) => user.userId)
    .sort();
}

beforeAll(assertEmptyDb);
beforeEach(async () => {
  vi.stubEnv('APP_URL', 'http://localhost:5184');
  writer = await actor();
  reader = await actor();
  outsider = await actor();
  admin = await actor(true);
  const [project, other] = await db
    .insert(projects)
    .values([{ name: 'Task features' }, { name: 'Other project' }])
    .returning();
  if (!project || !other) throw new Error('Missing fixture projects');
  projectId = project.id;
  otherProjectId = other.id;
  await seedProjectAccess(projectId, [writer, { ...reader, level: 'read' }, admin]);
  await seedProjectAccess(otherProjectId, [writer]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

describe('blocked task contract', () => {
  it('creates blocked explicitly, keeps todo as the default and permits every transition to and from blocked', async () => {
    expect((await makeTask()).status).toBe('todo');
    for (const status of TASK_STATUSES) {
      const task = await makeTask({ status: 'blocked' });
      expect(task.status).toBe('blocked');
      for (const next of [status, 'blocked'] as const) {
        const response = await request(`/tasks/${task.id}`, writer, 'PATCH', { status: next });
        expect(response.status).toBe(200);
        expect(taskSchema.parse(await response.json()).status).toBe(next);
      }
    }
  });

  it('keeps blocked tasks, notes and assets writable without changing ACL or read-scope enforcement', async () => {
    const task = await makeTask({ status: 'blocked' });
    const edited = await request(`/tasks/${task.id}`, writer, 'PATCH', {
      title: 'Waiting for review',
      description: 'Ordinary description',
      tags: ['review'],
    });
    expect(edited.status).toBe(200);
    expect(taskSchema.parse(await edited.json())).toMatchObject({
      status: 'blocked',
      canWrite: true,
    });
    const noteResponse = await request(`/projects/${projectId}/notes`, writer, 'POST', {
      taskId: task.id,
      body: 'Reason for the block',
    });
    expect(noteResponse.status).toBe(201);
    const note = noteSchema.parse(await noteResponse.json());
    expect(
      (await request(`/notes/${note.id}`, writer, 'PATCH', { body: 'Updated reason' })).status,
    ).toBe(200);
    const assetResponse = await addToTask(task.id);
    expect(assetResponse.status).toBe(201);
    const asset = projectAssetSchema.parse(await assetResponse.json());
    expect(
      (await request(`/project-assets/${asset.id}`, writer, 'PATCH', { tags: ['review'] })).status,
    ).toBe(200);
    expect(
      taskSchema.parse(await (await request(`/tasks/${task.id}`, reader)).json()),
    ).toMatchObject({
      status: 'blocked',
      canWrite: false,
      noteCount: 1,
      assetCount: 1,
    });
    await error(
      await request(`/tasks/${task.id}`, reader, 'PATCH', { status: 'todo' }),
      403,
      'FORBIDDEN',
    );
    await error(
      await request(`/notes/${note.id}`, reader, 'PATCH', { body: 'Denied' }),
      403,
      'FORBIDDEN',
    );
    await error(await addToTask(task.id, projectId, reader), 403, 'FORBIDDEN');
    await error(await request(`/tasks/${task.id}`, outsider), 404, 'NOT_FOUND');

    const raw = `pmg_${randomBytes(32).toString('base64url')}`;
    await db.insert(apiTokens).values({
      userId: writer.id,
      name: 'Blocked read fixture',
      prefix: raw.slice(0, 12),
      tokenHash: hashToken(raw),
      scope: 'read',
      expiresAt: new Date(Date.now() + 3600_000),
    });
    const headers = { Authorization: `Bearer ${raw}` };
    const read = await apiRequest(app, `/tasks/${task.id}`, { headers });
    expect(read.status).toBe(200);
    expect(taskSchema.parse(await read.json()).status).toBe('blocked');
    for (const [path, method, data] of [
      [`/tasks/${task.id}`, 'PATCH', { status: 'todo' }],
      [`/projects/${projectId}/tasks`, 'POST', { title: 'Denied', status: 'blocked' }],
      [`/projects/${projectId}/notes`, 'POST', { taskId: task.id, body: 'Denied' }],
      [
        `/projects/${projectId}/assets`,
        'POST',
        { taskId: task.id, kind: 'link', name: 'Denied', url: 'https://example.invalid' },
      ],
    ] as const)
      await error(
        await apiRequest(app, path, { method, headers, data }),
        403,
        'INSUFFICIENT_SCOPE',
      );
    expect((await request(`/notes/${note.id}`, writer, 'DELETE')).status).toBe(204);
    expect((await request(`/project-assets/${asset.id}`, writer, 'DELETE')).status).toBe(204);
  });
});

describe('public tasks and assets', () => {
  it('all members read tasks, assets and owning task titles; outsiders and unlisted admins cannot', async () => {
    const task = await makeTask();
    expect((await addToTask(task.id)).status).toBe(201);
    for (const who of [reader, admin, writer]) {
      const value = await request(`/tasks/${task.id}`, who);
      expect(value.status).toBe(200);
      const dto = taskSchema.parse(await value.json());
      // An unassigned task gives normal teams read (agent-task-default-access): only its creator writes.
      expect(dto.canWrite).toBe(who.id === writer.id);
      expect(dto).not.toHaveProperty('visibility');
      expect(dto).not.toHaveProperty('canShare');
      const list = projectAssetsSchema.parse(
        await (await request(`/projects/${projectId}/assets`, who)).json(),
      );
      expect(list.items[0]).toMatchObject({
        projectId,
        task: { id: task.id, title: task.title },
        taskOwned: true,
        canRemove: who.id === writer.id,
      });
      expect(list.items[0]).not.toHaveProperty('visibility');
    }
    await error(await request(`/tasks/${task.id}`, outsider), 404, 'NOT_FOUND');
    await db.delete(teamMembers).where(eq(teamMembers.userId, admin.id));
    await error(await request(`/tasks/${task.id}`, admin), 404, 'NOT_FOUND');
  });
  it('rejects removed visibility and share inputs; a personal note stays out of task counts', async () => {
    const task = await makeTask();
    const { link } = await makeLink();
    await error(
      await request(`/projects/${projectId}/tasks`, writer, 'POST', {
        title: 'No private tasks',
        visibility: 'private',
      }),
      400,
      'VALIDATION_ERROR',
    );
    await error(
      await request(`/tasks/${task.id}`, writer, 'PATCH', { visibility: 'team' }),
      400,
      'VALIDATION_ERROR',
    );
    expect(
      (await request(`/project-assets/${link.id}`, writer, 'PATCH', { visibility: 'private' }))
        .status,
    ).toBe(400);
    await error(
      await request(`/shares?resourceType=task&resourceId=${task.id}`, writer),
      404,
      'NOT_FOUND',
    );
    const response = await request(`/projects/${projectId}/notes`, writer, 'POST', {
      body: 'Private task note',
      taskId: task.id,
    });
    const note = noteSchema.parse(await response.json());
    await request(`/notes/${note.id}`, writer, 'PATCH', { teams: [] });
    await error(await request(`/notes/${note.id}`, reader), 404, 'NOT_FOUND');
    expect(
      taskSchema.parse(await (await request(`/tasks/${task.id}`, reader)).json()).noteCount,
    ).toBe(0);
  });
  it('filters project and global task lists server-side without restricting detail deep links', async () => {
    const mine = await makeTask({ assigneeId: reader.id });
    const other = await makeTask();
    const foreign = await makeTask({}, otherProjectId);
    const list = async (path: string) =>
      tasksSchema
        .parse(await (await request(path, reader)).json())
        .items.map((task) => task.id)
        .sort();
    expect(await list(`/projects/${projectId}/tasks?assignee=me`)).toEqual([mine.id]);
    expect(await list(`/projects/${projectId}/tasks?assignee=all`)).toEqual(
      [mine.id, other.id].sort(),
    );
    expect(await list('/tasks?assignee=all')).toEqual([mine.id, other.id].sort());
    expect(await list('/tasks?assignee=me')).toEqual([mine.id]);
    expect((await request(`/tasks/${other.id}`, reader)).status).toBe(200);
    await error(await request(`/tasks/${foreign.id}`, reader), 404, 'NOT_FOUND');
    await error(
      await request(`/projects/${projectId}/tasks?assignee=invalid`, reader),
      400,
      'VALIDATION_ERROR',
    );
  });
  it('orders the global list by due date, undated last, and names each task project', async () => {
    const undated = await makeTask({ title: 'Undated' });
    const late = await makeTask({ title: 'Late', dueDate: '2030-02-01' });
    const soon = await makeTask({ title: 'Soon', dueDate: '2030-01-01' }, otherProjectId);
    const items = tasksSchema.parse(await (await request('/tasks?assignee=all')).json()).items;
    expect(items.map((task) => task.id)).toEqual([soon.id, late.id, undated.id]);
    expect(items.map((task) => task.projectName)).toEqual([
      'Other project',
      'Task features',
      'Task features',
    ]);
  });

  it('normalizes, stores and clears task tags; rejects too many', async () => {
    const task = await makeTask();
    expect(task.tags).toEqual([]);
    const set = await request(`/tasks/${task.id}`, writer, 'PATCH', {
      tags: [' Urgent ', 'urgent', 'api'],
    });
    expect(taskSchema.parse(await set.json()).tags).toEqual(['urgent', 'api']);
    const kept = await request(`/tasks/${task.id}`, writer, 'PATCH', { title: 'Renamed' });
    expect(taskSchema.parse(await kept.json()).tags).toEqual(['urgent', 'api']);
    const many = Array.from({ length: 21 }, (_, index) => `t${index}`);
    expect((await request(`/tasks/${task.id}`, writer, 'PATCH', { tags: many })).status).toBe(400);
    const cleared = await request(`/tasks/${task.id}`, writer, 'PATCH', { tags: [] });
    expect(taskSchema.parse(await cleared.json()).tags).toEqual([]);
  });
  it('lists only active project members as assignees', async () => {
    const disabled = await actor();
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, disabled.id));
    await seedProjectAccess(projectId, [disabled]);
    const response = await request(`/projects/${projectId}/tasks/assignees`, reader);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: { id: string }[] };
    expect(body.items.map((user) => user.id).sort()).toEqual(
      [writer.id, reader.id, admin.id].sort(),
    );
    await error(
      await request(`/projects/${projectId}/tasks/assignees`, outsider),
      404,
      'NOT_FOUND',
    );
    await error(
      await app.request(`/api/projects/${projectId}/tasks/assignees`),
      401,
      'UNAUTHENTICATED',
    );
  });
});

describe('personal task order', () => {
  const ids = async (path: string, who = writer) =>
    tasksSchema.parse(await (await request(path, who)).json()).items.map((task) => task.id);
  const move = (id: string, beforeId: string | null, who = writer) =>
    request(`/tasks/${id}/rank`, who, 'PUT', { beforeId });

  it('puts unranked tasks first, newest first, and keeps one order per user across views', async () => {
    const a = await makeTask({ title: 'A' });
    const b = await makeTask({ title: 'B' }, otherProjectId);
    const c = await makeTask({ title: 'C' });
    const dated = await makeTask({ title: 'Dated', dueDate: '2030-01-01' });
    expect(await ids('/tasks?assignee=all')).toEqual([dated.id, c.id, b.id, a.id]);
    expect((await move(c.id, a.id)).status).toBe(204);
    expect(await ids('/tasks?assignee=all')).toEqual([dated.id, b.id, c.id, a.id]);
    expect(await ids(`/projects/${projectId}/tasks`)).toEqual([dated.id, c.id, a.id]);
    // A new task is unranked, so it lands above everything the user already ordered.
    const late = await makeTask({ title: 'Late' });
    expect(await ids('/tasks?assignee=all')).toEqual([dated.id, late.id, b.id, c.id, a.id]);
    expect((await move(c.id, null)).status).toBe(204);
    expect(await ids('/tasks?assignee=all')).toEqual([dated.id, late.id, b.id, a.id, c.id]);
    expect(await ids('/tasks?assignee=all', reader)).toEqual([dated.id, late.id, c.id, a.id]);
  });

  it('keeps hidden tasks in place when moving inside a filtered list', async () => {
    const [a, b, c, d] = [
      await makeTask({ assigneeId: reader.id }),
      await makeTask(),
      await makeTask({ assigneeId: reader.id }),
      await makeTask({ assigneeId: reader.id }),
    ] as [Task, Task, Task, Task];
    expect(await ids('/tasks?assignee=me', reader)).toEqual([d.id, c.id, a.id]);
    expect((await move(a.id, c.id, reader)).status).toBe(204);
    expect(await ids('/tasks?assignee=me', reader)).toEqual([d.id, a.id, c.id]);
    expect((await move(c.id, d.id, reader)).status).toBe(204);
    expect(await ids('/tasks?assignee=me', reader)).toEqual([c.id, d.id, a.id]);
    expect(await ids('/tasks?assignee=all', reader)).toEqual([c.id, d.id, a.id, b.id]);
    const e = await makeTask({ assigneeId: reader.id });
    expect(await ids('/tasks?assignee=me', reader)).toEqual([e.id, c.id, d.id, a.id]);
  });

  it('orders tasks within their due date and rejects a reference from another day', async () => {
    const a = await makeTask({ title: 'A', dueDate: '2030-01-01' });
    const b = await makeTask({ title: 'B', dueDate: '2030-01-01' });
    const c = await makeTask({ title: 'C', dueDate: '2030-01-01' });
    const other = await makeTask({ title: 'Other day', dueDate: '2030-01-02' });
    const undated = await makeTask({ title: 'Undated' });
    expect(await ids('/tasks?assignee=all')).toEqual([c.id, b.id, a.id, other.id, undated.id]);
    expect((await move(a.id, c.id)).status).toBe(204);
    expect(await ids('/tasks?assignee=all')).toEqual([a.id, c.id, b.id, other.id, undated.id]);
    expect((await move(c.id, null)).status).toBe(204);
    expect(await ids('/tasks?assignee=all')).toEqual([a.id, b.id, c.id, other.id, undated.id]);
    // Personal: the reader still sees the default order.
    expect(await ids('/tasks?assignee=all', reader)).toEqual([
      c.id,
      b.id,
      a.id,
      other.id,
      undated.id,
    ]);
    await error(await move(a.id, other.id), 400, 'INVALID_REFERENCE');
    await error(await move(a.id, undated.id), 400, 'INVALID_REFERENCE');
    await error(await move(undated.id, a.id), 400, 'INVALID_REFERENCE');
    // Ranking a day never touches the ranks of another day or of undated tasks.
    const rankOf = async (taskId: string) =>
      (await db.select().from(taskRanks).where(eq(taskRanks.taskId, taskId))).length;
    expect([await rankOf(other.id), await rankOf(undated.id)]).toEqual([0, 0]);
    // A rescheduled task keeps its rank number, so it sorts after the new day's unranked task.
    const patched = await request(`/tasks/${b.id}`, writer, 'PATCH', { dueDate: '2030-01-02' });
    expect(patched.status).toBe(200);
    expect(await ids('/tasks?assignee=all')).toEqual([a.id, c.id, other.id, b.id, undated.id]);
  });

  it('needs only read access, is personal, and rejects dated, unknown or hidden tasks', async () => {
    const a = await makeTask();
    const b = await makeTask();
    const dated = await makeTask({ dueDate: '2030-01-01' });
    const foreign = await makeTask({}, otherProjectId);
    expect((await move(a.id, b.id, reader)).status).toBe(204);
    expect(await ids(`/projects/${projectId}/tasks`, reader)).toEqual([dated.id, a.id, b.id]);
    expect(await ids(`/projects/${projectId}/tasks`)).toEqual([dated.id, b.id, a.id]);
    await error(await move(dated.id, a.id), 400, 'INVALID_REFERENCE');
    await error(await move(a.id, dated.id), 400, 'INVALID_REFERENCE');
    await error(await move(foreign.id, a.id, reader), 404, 'NOT_FOUND');
    await error(await move(a.id, foreign.id, reader), 404, 'NOT_FOUND');
    await error(await move(a.id, a.id), 400, 'INVALID_REFERENCE');
    await error(await move(a.id, a.id, outsider), 404, 'NOT_FOUND');
  });

  it('leaves no rank behind when a task or its project is deleted', async () => {
    const a = await makeTask();
    await makeTask({}, otherProjectId);
    const c = await makeTask();
    await move(c.id, a.id);
    const count = async () => (await db.select().from(taskRanks)).length;
    expect(await count()).toBe(3);
    expect((await request(`/tasks/${c.id}`, writer, 'DELETE')).status).toBe(204);
    expect(await count()).toBe(2);
    await db.delete(projects).where(eq(projects.id, otherProjectId));
    expect(await count()).toBe(1);
  });
});

describe('project todo count', () => {
  const todoCounts = async (who: Actor) =>
    new Map(
      projectsSchema
        .parse(await (await request('/projects', who)).json())
        .items.map((item) => [item.id, item.todoCount]),
    );
  it('counts only readable todo tasks of each project', async () => {
    await makeTask();
    const hidden = await makeTask();
    await makeTask({}, otherProjectId);
    const done = await makeTask();
    await request(`/tasks/${done.id}`, writer, 'PATCH', { status: 'done' });
    // An empty override hides the task from everyone but its creator.
    await request(`/tasks/${hidden.id}`, writer, 'PATCH', { teams: [] });
    expect(await todoCounts(writer)).toEqual(
      new Map([
        [projectId, 2],
        [otherProjectId, 1],
      ]),
    );
    expect(await todoCounts(reader)).toEqual(new Map([[projectId, 1]]));
  });
});

describe('task notes and task-owned assets', () => {
  it('owns task notes, lists them in the project and deletes them with the task', async () => {
    const task = await makeTask();
    const foreign = await makeTask({}, otherProjectId);
    await error(
      await request(`/projects/${projectId}/notes`, writer, 'POST', {
        body: 'Wrong project',
        taskId: foreign.id,
      }),
      400,
      'INVALID_REFERENCE',
    );
    const note = noteSchema.parse(
      await (
        await request(`/projects/${projectId}/notes`, writer, 'POST', {
          body: 'Task discussion',
          taskId: task.id,
        })
      ).json(),
    );
    expect(note.task).toEqual({ id: task.id, title: task.title });
    expect(note.projectId).toBe(projectId);
    const [stored] = await db.select().from(notes).where(eq(notes.id, note.id));
    expect(stored).toMatchObject({ projectId: null, taskId: task.id });
    for (const path of [`/tasks/${task.id}/notes`, `/projects/${projectId}/notes`])
      expect(
        notesSchema.parse(await (await request(path, reader)).json()).items.map((row) => row.id),
      ).toEqual([note.id]);
    expect(taskSchema.parse(await (await request(`/tasks/${task.id}`)).json()).noteCount).toBe(1);
    const { link } = await makeLink();
    expect((await request(`/tasks/${task.id}`, writer, 'DELETE')).status).toBe(204);
    await error(await request(`/notes/${note.id}`), 404, 'NOT_FOUND');
    expect(await db.select().from(projectAssets).where(eq(projectAssets.id, link.id))).toHaveLength(
      1,
    );
  });
  it('a task-owned note needs read access to its task: a team removed from the task loses it, whatever the note says', async () => {
    const task = await makeTask();
    const created = (body: string) =>
      request(`/projects/${projectId}/notes`, writer, 'POST', { body, taskId: task.id });
    const byDefault = noteSchema.parse(await (await created('Default access')).json());
    const widened = noteSchema.parse(await (await created('Own override')).json());
    const projectTeamsRows = await db
      .select()
      .from(projectTeams)
      .where(eq(projectTeams.projectId, projectId));
    const readerTeam = projectTeamsRows.find((row) => row.level === 'read')!.teamId;
    const writerTeam = projectTeamsRows.find((row) => row.level === 'write')!.teamId;
    await request(`/notes/${widened.id}`, writer, 'PATCH', {
      teams: [{ teamId: readerTeam, level: 'read' }],
    });
    const listed = async () =>
      notesSchema
        .parse(await (await request(`/projects/${projectId}/notes`, reader)).json())
        .items.map((row) => row.id)
        .sort();
    expect(await listed()).toEqual([byDefault.id, widened.id].sort());
    await request(`/tasks/${task.id}`, writer, 'PATCH', {
      teams: [{ teamId: writerTeam, level: 'write' }],
    });
    // The reader's team is gone from the task: neither note is listed or readable, including the one
    // whose own override names that team.
    expect(await listed()).toEqual([]);
    await error(await request(`/notes/${byDefault.id}`, reader), 404, 'NOT_FOUND');
    await error(await request(`/notes/${widened.id}`, reader), 404, 'NOT_FOUND');
    await error(await request(`/tasks/${task.id}/notes`, reader), 404, 'NOT_FOUND');
    expect((await request(`/notes/${widened.id}`, writer)).status).toBe(200);
  });
  it('deleting a project needs the asset choice; "delete" removes its task-owned and own assets', async () => {
    const task = await makeTask();
    const { asset: owned } = await makeTaskFile(task.id);
    const { asset: own } = await makeLink(projectId, true);
    // Retired: a body-less delete used to keep the project's own assets with no association.
    await error(await request(`/projects/${projectId}`, admin, 'DELETE'), 409, 'CONFLICT');
    expect(await db.select({ id: assets.id }).from(assets)).toHaveLength(2);
    expect((await deleteWith(`/projects/${projectId}`, admin, { assets: 'delete' })).status).toBe(
      204,
    );
    expect(await db.select({ id: assets.id }).from(assets)).toEqual([]);
    expect(
      vi
        .mocked(fileStore.del)
        .mock.calls.map(([path]) => path)
        .sort(),
    ).toEqual([owned.blobPathname, own.blobPathname].sort());
  });
  it('adds an asset to a task with project write and task read, only in its own project', async () => {
    const task = await makeTask();
    const foreign = await makeTask({}, otherProjectId);
    await error(await addToTask(foreign.id), 400, 'INVALID_REFERENCE');
    await error(await addToTask(task.id, projectId, reader), 403, 'FORBIDDEN');
    await error(await addToTask(task.id, projectId, outsider), 404, 'NOT_FOUND');
    const created = await addToTask(task.id);
    expect(created.status).toBe(201);
    const row = projectAssetSchema.parse(await created.json());
    const [stored] = await db.select().from(projectAssets).where(eq(projectAssets.id, row.id));
    expect(stored).toMatchObject({ projectId: null, taskId: task.id });
    expect(
      taskSchema.parse(await (await request(`/tasks/${task.id}`, reader)).json()).assetCount,
    ).toBe(1);
    for (const path of [`/tasks/${task.id}/assets`, `/projects/${projectId}/assets`])
      expect(
        projectAssetsSchema.parse(await (await request(path, reader)).json()).items[0]?.id,
      ).toBe(row.id);
    expect(
      assetDetailSchema.parse(await (await request(`/assets/${row.asset.id}`, reader)).json())
        .linkedProjectIds,
    ).toEqual([projectId]);
    for (const path of [`/tasks/${task.id}/assets`, `/tasks/${task.id}/assets/${row.id}`])
      for (const method of ['POST', 'DELETE'])
        expect((await request(path, writer, method, {})).status).toBe(404);
  });
  it('removing a task asset detaches it with task write and deletes neither the asset nor its file', async () => {
    const task = await makeTask();
    const { asset, link } = await makeTaskFile(task.id);
    await error(await request(`/project-assets/${link.id}`, reader, 'DELETE'), 403, 'FORBIDDEN');
    await error(await request(`/project-assets/${link.id}`, outsider, 'DELETE'), 404, 'NOT_FOUND');
    expect(fileStore.del).not.toHaveBeenCalled();
    // A project writer who did not create the task only reads it (agent-task-default-access).
    await error(await request(`/project-assets/${link.id}`, admin, 'DELETE'), 403, 'FORBIDDEN');
    expect(fileStore.del).not.toHaveBeenCalled();
    expect((await request(`/project-assets/${link.id}`, writer, 'DELETE')).status).toBe(204);
    expect(await db.select().from(assets).where(eq(assets.id, asset.id))).toHaveLength(1);
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)),
    ).toMatchObject([{ projectId, taskId: null }]);
    expect(fileStore.del).not.toHaveBeenCalled();
    for (const [action, id, count] of [
      ['asset.unlink', link.id, 1],
      ['asset.delete', asset.id, 0],
    ] as const)
      expect(
        await db
          .select()
          .from(auditLog)
          .where(and(eq(auditLog.action, action), eq(auditLog.resourceId, id))),
      ).toHaveLength(count);
  });
  it('refuses to delete a task whose asset has another association, then deletes it with the choice', async () => {
    const task = await makeTask();
    const { asset, link } = await makeTaskFile(task.id);
    const [other] = await db
      .insert(projectAssets)
      .values({ projectId: otherProjectId, assetId: asset.id, createdBy: writer.id })
      .returning();
    // A legacy cross-project association is never resolved silently.
    await error(await request(`/tasks/${task.id}`, writer, 'DELETE'), 409, 'CONFLICT');
    await error(
      await request(`/tasks/${task.id}`, writer, 'DELETE', {
        assets: 'delete',
        fingerprint: `v1:${'0'.repeat(64)}`,
      }),
      409,
      'CONFLICT',
    );
    expect(await db.select().from(projectAssets).where(eq(projectAssets.id, link.id))).toHaveLength(
      1,
    );
    expect(fileStore.del).not.toHaveBeenCalled();
    await db.delete(projectAssets).where(eq(projectAssets.id, other!.id));
    vi.mocked(fileStore.del).mockRejectedValue(new Error('Blob unavailable'));
    expect((await deleteWith(`/tasks/${task.id}`, writer, { assets: 'delete' })).status).toBe(204);
    expect(await db.select().from(assets).where(eq(assets.id, asset.id))).toEqual([]);
    expect(vi.mocked(fileStore.del).mock.calls).toEqual([[asset.blobPathname]]);
  });
  it('preserves search, notifications, permission revocation and project deletion cascades', async () => {
    const task = await makeTask({ assigneeId: reader.id });
    const { asset } = await makeLink();
    const note = noteSchema.parse(
      await (
        await request(`/projects/${projectId}/notes`, writer, 'POST', {
          body: `Release @${reader.me.email}`,
          taskId: task.id,
        })
      ).json(),
    );
    const search = (await (await request('/search?q=Release', reader)).json()) as {
      items: { id: string }[];
    };
    expect(search.items.map((hit) => hit.id)).toEqual(
      expect.arrayContaining([task.id, asset.id, note.id]),
    );
    await db.delete(teamMembers).where(eq(teamMembers.userId, reader.id));
    expect(await (await request('/search?q=Release', reader)).json()).toMatchObject({ items: [] });
    expect(await (await request('/notifications', reader)).json()).toMatchObject({
      items: [],
      unreadCount: 0,
    });
    expect((await deleteWith(`/projects/${projectId}`, admin, { assets: 'delete' })).status).toBe(
      204,
    );
    expect(await db.select().from(taskSubscribers)).toHaveLength(0);
  });
  it('rolls back adding and removing on audit failure', async () => {
    const task = await makeTask();
    const spy = vi.spyOn(auditModule, 'audit').mockRejectedValue(new Error('Audit unavailable'));
    await error(await addToTask(task.id), 500, 'INTERNAL_ERROR');
    expect(await db.select().from(projectAssets)).toHaveLength(0);
    spy.mockRestore();
    const { asset, link } = await makeTaskFile(task.id);
    vi.spyOn(auditModule, 'audit').mockRejectedValue(new Error('Audit unavailable'));
    await error(
      await request(`/project-assets/${link.id}`, writer, 'DELETE'),
      500,
      'INTERNAL_ERROR',
    );
    expect(await db.select().from(projectAssets)).toHaveLength(1);
    expect(await db.select().from(assets).where(eq(assets.id, asset.id))).toHaveLength(1);
    expect(fileStore.del).not.toHaveBeenCalled();
  });
});

describe('task subscribers', () => {
  it('auto-subscribes creator and assignee, does not duplicate, retains previous assignees', async () => {
    const task = await makeTask({ assigneeId: reader.id });
    expect(await subscribers(task.id)).toEqual([writer.id, reader.id].sort());
    await request(`/tasks/${task.id}`, writer, 'PATCH', { assigneeId: admin.id });
    expect(await subscribers(task.id)).toEqual([writer.id, reader.id, admin.id].sort());
    await request(`/tasks/${task.id}`, writer, 'PATCH', { assigneeId: admin.id });
    expect(
      await db.select().from(auditLog).where(eq(auditLog.action, 'task.subscribe')),
    ).toHaveLength(3);
    const own = await makeTask({ assigneeId: writer.id });
    expect(await subscribers(own.id)).toEqual([writer.id]);
  });
  it('allows self subscribe/unsubscribe with read, requires write for others, validates membership and ids', async () => {
    const task = await makeTask();
    expect((await subscription(task.id, reader.id, reader)).status).toBe(200);
    expect((await subscription(task.id, reader.id, reader)).status).toBe(200);
    expect((await subscription(task.id, reader.id, reader, 'DELETE')).status).toBe(204);
    expect((await subscription(task.id, reader.id, reader, 'DELETE')).status).toBe(204);
    await error(await subscription(task.id, admin.id, reader), 403, 'FORBIDDEN');
    await error(await subscription(task.id, writer.id, reader, 'DELETE'), 403, 'FORBIDDEN');
    await error(await subscription(task.id, outsider.id), 400, 'INVALID_REFERENCE');
    await error(
      await subscription(task.id, outsider.id, writer, 'DELETE'),
      400,
      'INVALID_REFERENCE',
    );
    await error(await subscription(task.id, outsider.id, outsider), 404, 'NOT_FOUND');
    await error(await request(`/tasks/${task.id}/subscribers`, outsider), 404, 'NOT_FOUND');
    await error(await subscription(task.id, 'invalid'), 400, 'VALIDATION_ERROR');
    await error(await app.request(`/api/tasks/${task.id}/subscribers`), 401, 'UNAUTHENTICATED');
    expect((await subscription(task.id, admin.id)).status).toBe(200);
    const events = await db.select().from(auditLog).where(eq(auditLog.action, 'task.unsubscribe'));
    expect(events).toHaveLength(1);
    expect(events[0]?.meta).toEqual({ ids: [reader.id] });
  });
  it('notifies only current active subscribers excluding the actor, with title and old/new statuses', async () => {
    const task = await makeTask({ assigneeId: reader.id });
    await subscription(task.id, admin.id);
    await db.delete(teamMembers).where(eq(teamMembers.userId, admin.id));
    expect(await subscribers(task.id)).toEqual([writer.id, reader.id].sort());
    await request(`/tasks/${task.id}`, writer, 'PATCH', {
      title: 'Updated title',
      status: 'doing',
    });
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'task_status_changed'));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.userId).toBe(reader.id);
    expect(rows[0]?.payload).toEqual({
      taskId: task.id,
      projectId,
      title: 'Updated title',
      oldStatus: 'todo',
      newStatus: 'doing',
    });
    const bell = notificationsSchema.parse(await (await request('/notifications', reader)).json());
    expect(bell.items.some((notification) => notification.type === 'task_status_changed')).toBe(
      true,
    );
    await request(`/tasks/${task.id}`, writer, 'PATCH', { status: 'doing' });
    expect(
      await db.select().from(notifications).where(eq(notifications.type, 'task_status_changed')),
    ).toHaveLength(1);
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, reader.id));
    expect((await request(`/tasks/${task.id}`, writer, 'PATCH', { status: 'done' })).status).toBe(
      200,
    );
    expect(
      await db.select().from(notifications).where(eq(notifications.type, 'task_status_changed')),
    ).toHaveLength(1);
  });
  it('checks the assignee only when it or the teams change', async () => {
    const task = await makeTask({ assigneeId: reader.id });
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, reader.id));
    const edited = await request(`/tasks/${task.id}`, writer, 'PATCH', { title: 'Still editable' });
    expect(edited.status).toBe(200);
    await error(
      await request(`/tasks/${task.id}`, writer, 'PATCH', { teams: [] }),
      409,
      'ASSIGNEE_CANNOT_READ',
    );
    await error(
      await request(`/tasks/${task.id}`, writer, 'PATCH', { assigneeId: reader.id }),
      409,
      'ASSIGNEE_CANNOT_READ',
    );
  });
  it('unsubscribing stops status notifications and permission revocation hides historical bell items', async () => {
    const task = await makeTask({ assigneeId: reader.id });
    await request(`/tasks/${task.id}`, admin, 'PATCH', { status: 'doing' });
    const first = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'task_status_changed'));
    expect(first.map((row) => row.userId).sort()).toEqual([writer.id, reader.id].sort());
    await subscription(task.id, reader.id, reader, 'DELETE');
    await request(`/tasks/${task.id}`, admin, 'PATCH', { status: 'done' });
    expect(
      await db
        .select()
        .from(notifications)
        .where(
          and(eq(notifications.type, 'task_status_changed'), eq(notifications.userId, reader.id)),
        ),
    ).toHaveLength(1);
    await db.delete(teamMembers).where(eq(teamMembers.userId, reader.id));
    expect(
      notificationsSchema.parse(await (await request('/notifications', reader)).json()),
    ).toEqual({ items: [], unreadCount: 0 });
  });
  it('rolls back subscribe, unsubscribe, automatic subscriptions and notifications on audit failure', async () => {
    const task = await makeTask();
    const spy = vi.spyOn(auditModule, 'audit').mockRejectedValue(new Error('Audit unavailable'));
    await error(await subscription(task.id, reader.id), 500, 'INTERNAL_ERROR');
    expect(await subscribers(task.id)).toEqual([writer.id]);
    await error(await subscription(task.id, writer.id, writer, 'DELETE'), 500, 'INTERNAL_ERROR');
    expect(await subscribers(task.id)).toEqual([writer.id]);
    // The read-only question comes before any write, so the audit failure needs the answer (No).
    const change = { assigneeId: reader.id, status: 'doing' };
    const asked = await expectError<{ error: { assigneeAccess: { precondition: string } } }>(
      await request(`/tasks/${task.id}`, writer, 'PATCH', change),
      409,
      'ASSIGNEE_READ_ONLY',
    );
    await error(
      await request(`/tasks/${task.id}`, writer, 'PATCH', {
        ...change,
        assigneeAccess: 'read-only',
        accessPrecondition: asked.error.assigneeAccess.precondition,
      }),
      500,
      'INTERNAL_ERROR',
    );
    expect(taskSchema.parse(await (await request(`/tasks/${task.id}`)).json())).toMatchObject({
      assignee: null,
      status: 'todo',
    });
    expect(await db.select().from(notifications)).toHaveLength(0);
    spy.mockRestore();
  });
});
