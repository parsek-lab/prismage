import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  noteSchema,
  projectAssetSchema,
  taskParentOptionsSchema,
  taskScheduleSchema,
  taskSchema,
  tasksSchema,
  type Me,
} from 'shared';
import { createApp } from '../app';
import { getDb, getSql, one } from '../db/client';
import {
  assets,
  notes,
  notifications,
  projectAssets,
  projects,
  taskSubscribers,
  tasks,
} from '../db/schema';
import type { FileStore } from '../lib/files';
import { completeUpload, registerPendingUpload } from '../services/assets';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor } from '../test/http';
import { holdTopologyLock, holdTransaction, waitForWaiters } from '../test/locks';
import { seedProjectAccess } from '../test/project-access';

type Actor = { id: string; token: string; me: Me };
type Status = 'todo' | 'doing' | 'blocked' | 'done' | 'archived';
const db = getDb();
const app = createApp();
let owner: Actor;
let writer: Actor;
let reader: Actor;
let outsider: Actor;
// Writer: write on A and B. Reader: read on A. Owner: write everywhere.
let projectA: string;
let projectB: string;

const request = (path: string, who: Actor = writer, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data });
const patch = (id: string, data: unknown, who: Actor = writer) =>
  request(`/tasks/${id}`, who, 'PATCH', data);

async function expectCode(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe(code);
}

/** Inserted directly; `hidden` sets an override without grants, so only the owner reads it. */
async function task(
  projectId: string,
  {
    parentId = null,
    hidden = false,
    title = 'Task',
    status = 'todo',
    dueDate = null,
    durationMinutes = null,
  }: Partial<{
    parentId: string | null;
    hidden: boolean;
    title: string;
    status: Status;
    dueDate: string | null;
    durationMinutes: number | null;
  }> = {},
) {
  return one(
    await db
      .insert(tasks)
      .values({
        projectId,
        title,
        parentId,
        status,
        dueDate,
        durationMinutes,
        teamOverride: hidden,
        createdBy: owner.id,
      })
      .returning(),
  );
}
const rowOf = async (id: string) => one(await db.select().from(tasks).where(eq(tasks.id, id)));
const snapshot = (ids: string[]) =>
  db.select().from(tasks).where(inArray(tasks.id, ids)).orderBy(tasks.id);
const titles = async (response: Response) => {
  expect(response.status).toBe(200);
  return tasksSchema
    .parse(await response.json())
    .items.map((item) => item.title)
    .sort();
};
async function ownedLink(taskId: string) {
  const asset = one(
    await db
      .insert(assets)
      .values({
        kind: 'link',
        status: 'ready',
        name: 'Link',
        url: 'https://example.com',
        uploadedBy: writer.id,
      })
      .returning(),
  );
  return one(
    await db
      .insert(projectAssets)
      .values({ taskId, assetId: asset.id, createdBy: writer.id })
      .returning(),
  );
}
const ownedNote = async (taskId: string) =>
  one(await db.insert(notes).values({ taskId, body: 'Note', createdBy: writer.id }).returning());

beforeAll(assertEmptyDb);
beforeEach(async () => {
  [owner, writer, reader, outsider] = await Promise.all([
    createActor(),
    createActor(),
    createActor(),
    createActor(),
  ]);
  const rows = await db
    .insert(projects)
    .values([{ name: 'Alpha' }, { name: 'Beta' }])
    .returning();
  [projectA, projectB] = rows.map((row) => row.id) as [string, string];
  await seedProjectAccess(projectA, [owner, writer, { ...reader, level: 'read' }]);
  await seedProjectAccess(projectB, [owner, writer]);
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('visibility', () => {
  beforeEach(async () => {
    for (const status of ['todo', 'doing', 'done', 'archived'] as const)
      await task(projectA, { title: status, status });
  });

  it('lists hide archived tasks unless includeArchived or status=archived asks for them', async () => {
    for (const base of [`/projects/${projectA}/tasks?`, `/tasks?assignee=all&`]) {
      expect(await titles(await request(base))).toEqual(['doing', 'done', 'todo']);
      expect(await titles(await request(`${base}hideDone=true`))).toEqual(['doing', 'todo']);
      expect(await titles(await request(`${base}includeArchived=true`))).toEqual([
        'archived',
        'doing',
        'done',
        'todo',
      ]);
      expect(await titles(await request(`${base}includeArchived=true&hideDone=true`))).toEqual([
        'archived',
        'doing',
        'todo',
      ]);
      expect(await titles(await request(`${base}status=archived`))).toEqual(['archived']);
      expect(await titles(await request(`${base}status=archived&includeArchived=false`))).toEqual([
        'archived',
      ]);
      expect(await titles(await request(`${base}status=todo&includeArchived=true`))).toEqual([
        'todo',
      ]);
      await expectCode(await request(`${base}includeArchived=1`), 400, 'VALIDATION_ERROR');
    }
  });

  it('combines includeArchived with the other filters and authorization', async () => {
    await task(projectA, { title: 'secret', status: 'archived', hidden: true });
    expect(
      await titles(await request(`/projects/${projectA}/tasks?includeArchived=true&q=arch`)),
    ).toEqual(['archived']);
    expect(await titles(await request(`/tasks?assignee=me&includeArchived=true`, writer))).toEqual(
      [],
    );
    // The hidden archived task is listed only for the owner.
    expect(
      await titles(await request(`/projects/${projectA}/tasks?status=archived`, reader)),
    ).toEqual(['archived']);
    expect(
      await titles(await request(`/projects/${projectA}/tasks?status=archived`, owner)),
    ).toEqual(['archived', 'secret']);
  });

  it('due soon never returns archived or done tasks', async () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const status of ['todo', 'done', 'archived'] as const)
      await task(projectA, { title: `due-${status}`, status, dueDate: today });
    expect(
      await titles(await request('/tasks?assignee=all&dueSoon=true&includeArchived=true')),
    ).toEqual(['due-todo']);
  });

  it('detail, subtasks and search still return archived tasks; parent options do not', async () => {
    const parent = await task(projectA, { title: 'Parent' });
    const child = await task(projectA, {
      title: 'Hidden child',
      status: 'archived',
      parentId: parent.id,
    });
    expect(taskSchema.parse(await (await request(`/tasks/${child.id}`)).json()).status).toBe(
      'archived',
    );
    expect(await titles(await request(`/tasks/${parent.id}/subtasks`))).toEqual(['Hidden child']);
    const search = (await (await request('/search?q=Hidden')).json()) as {
      items: { id: string }[];
    };
    expect(search.items.map((item) => item.id)).toContain(child.id);
    const options = taskParentOptionsSchema.parse(
      await (await request('/tasks/parent-options')).json(),
    );
    expect(options.items.map((item) => item.title)).not.toContain('archived');
    expect(options.items.map((item) => item.title)).not.toContain('Hidden child');
  });
});

describe('archive', () => {
  it('requires confirmation for a blocked parent and restores it to blocked without restoring descendants', async () => {
    const root = await task(projectA, { status: 'blocked' });
    const child = await task(projectA, { parentId: root.id, status: 'blocked' });
    const before = await snapshot([root.id, child.id]);
    await expectCode(
      await patch(root.id, { status: 'archived' }),
      409,
      'SUBTASKS_ARCHIVE_REQUIRED',
    );
    expect(await snapshot([root.id, child.id])).toEqual(before);
    expect((await patch(root.id, { status: 'archived', archiveSubtasks: true })).status).toBe(200);
    for (const id of [root.id, child.id]) expect((await rowOf(id)).status).toBe('archived');
    await expectCode(await patch(root.id, { title: 'Denied' }), 409, 'TASK_ARCHIVED');
    await expectCode(await patch(root.id, { status: 'blocked' }, reader), 403, 'FORBIDDEN');
    expect((await patch(root.id, { status: 'blocked' })).status).toBe(200);
    expect((await rowOf(root.id)).status).toBe('blocked');
    expect((await rowOf(child.id)).status).toBe('archived');
    expect((await patch(root.id, { title: 'Editable again' })).status).toBe(200);
  });

  it('needs no confirmation without subtasks', async () => {
    const root = await task(projectA);
    const response = await patch(root.id, { status: 'archived' });
    expect(response.status).toBe(200);
    expect(taskSchema.parse(await response.json()).status).toBe('archived');
  });

  it('always asks for confirmation with subtasks, even when they are all archived', async () => {
    const root = await task(projectA);
    const child = await task(projectA, { parentId: root.id, status: 'archived' });
    const before = await snapshot([root.id, child.id]);
    await expectCode(
      await patch(root.id, { status: 'archived' }),
      409,
      'SUBTASKS_ARCHIVE_REQUIRED',
    );
    expect(await snapshot([root.id, child.id])).toEqual(before);
  });

  it('archives every descendant, done ones included, across projects, notifying each', async () => {
    const root = await task(projectA);
    const done = await task(projectA, { parentId: root.id, status: 'done' });
    const doing = await task(projectB, { parentId: done.id, status: 'doing' });
    const already = await task(projectA, { parentId: root.id, status: 'archived' });
    await db.insert(taskSubscribers).values({ taskId: doing.id, userId: owner.id });
    const response = await patch(root.id, { status: 'archived', archiveSubtasks: true });
    expect(response.status).toBe(200);
    for (const id of [root.id, done.id, doing.id, already.id])
      expect((await rowOf(id)).status).toBe('archived');
    const sent = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, owner.id), eq(notifications.resourceId, doing.id)));
    expect(sent.map((row) => row.payload)).toEqual([
      expect.objectContaining({ oldStatus: 'doing', newStatus: 'archived' }),
    ]);
  });

  it('changes nothing when a descendant to archive is not writable', async () => {
    const root = await task(projectA);
    const hidden = await task(projectA, { parentId: root.id, hidden: true });
    const before = await snapshot([root.id, hidden.id]);
    await expectCode(
      await patch(root.id, { status: 'archived', archiveSubtasks: true }),
      403,
      'SUBTASKS_FORBIDDEN',
    );
    expect(await snapshot([root.id, hidden.id])).toEqual(before);
  });

  it('is not blocked by a hidden descendant that is already archived', async () => {
    const root = await task(projectA);
    const hidden = await task(projectA, { parentId: root.id, hidden: true, status: 'archived' });
    expect((await patch(root.id, { status: 'archived', archiveSubtasks: true })).status).toBe(200);
    expect((await rowOf(hidden.id)).status).toBe('archived');
  });

  it('accepts archiveSubtasks only with status archived', async () => {
    const root = await task(projectA);
    await expectCode(
      await patch(root.id, { status: 'todo', archiveSubtasks: true }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('completing ignores archived descendants', async () => {
    const root = await task(projectA);
    const child = await task(projectA, { parentId: root.id, status: 'archived' });
    expect((await patch(root.id, { status: 'done' })).status).toBe(200);
    expect((await rowOf(child.id)).status).toBe('archived');
  });

  it('schedule ignores archived descendants and has no latest start for an archived task', async () => {
    const root = await task(projectA, { dueDate: '2030-01-31' });
    await task(projectA, { parentId: root.id, durationMinutes: 480 });
    await task(projectA, { parentId: root.id, durationMinutes: 960, status: 'archived' });
    const schedule = taskScheduleSchema.parse(
      await (await request(`/tasks/${root.id}/schedule`)).json(),
    );
    expect(schedule.effortMinutes).toBe(480);
    const archived = await task(projectA, {
      status: 'archived',
      dueDate: '2030-01-31',
      durationMinutes: 60,
    });
    expect(
      taskScheduleSchema.parse(await (await request(`/tasks/${archived.id}/schedule`)).json())
        .latestStart,
    ).toBeNull();
  });
});

describe('read-only archived task', () => {
  let archived: Awaited<ReturnType<typeof task>>;
  beforeEach(async () => {
    archived = await task(projectA, { status: 'archived' });
  });

  it('accepts only the status change that restores it', async () => {
    const before = await snapshot([archived.id]);
    for (const data of [
      { title: 'Edited' },
      { status: 'todo', title: 'Edited' },
      { teams: null },
      { dueDate: '2030-01-01' },
      { status: 'archived', archiveSubtasks: true },
    ])
      await expectCode(await patch(archived.id, data), 409, 'TASK_ARCHIVED');
    expect(await snapshot([archived.id])).toEqual(before);
    // Re-archiving is a no-op.
    expect((await patch(archived.id, { status: 'archived' })).status).toBe(200);
    expect(await snapshot([archived.id])).toEqual(before);
    const restored = await patch(archived.id, { status: 'doing' });
    expect(restored.status).toBe(200);
    expect((await patch(archived.id, { title: 'Edited' })).status).toBe(200);
  });

  it('restores only the task itself (R1) and completes open subtasks only on request', async () => {
    const child = await task(projectA, { parentId: archived.id, status: 'archived' });
    expect((await patch(archived.id, { status: 'todo' })).status).toBe(200);
    expect((await rowOf(child.id)).status).toBe('archived');
    await patch(archived.id, { status: 'archived', archiveSubtasks: true });
    const open = await task(projectA, { parentId: archived.id, status: 'archived' });
    await db.update(tasks).set({ status: 'todo' }).where(eq(tasks.id, open.id));
    await expectCode(await patch(archived.id, { status: 'done' }), 409, 'SUBTASKS_OPEN');
    expect((await patch(archived.id, { status: 'done', completeSubtasks: true })).status).toBe(200);
    expect((await rowOf(open.id)).status).toBe('done');
  });

  it('needs write to restore and hides itself from outsiders before revealing anything', async () => {
    await expectCode(await patch(archived.id, { status: 'todo' }, reader), 403, 'FORBIDDEN');
    await expectCode(await patch(archived.id, { title: 'x' }, outsider), 404, 'NOT_FOUND');
    await expectCode(await request(`/tasks/${archived.id}`, outsider, 'DELETE'), 404, 'NOT_FOUND');
  });

  it('cannot gain subtasks; a restored child under it stays editable', async () => {
    await expectCode(
      await request(`/projects/${projectA}/tasks`, writer, 'POST', {
        title: 'Child',
        parentId: archived.id,
      }),
      409,
      'PARENT_ARCHIVED',
    );
    const other = await task(projectA);
    await expectCode(await patch(other.id, { parentId: archived.id }), 409, 'PARENT_ARCHIVED');
    const child = await task(projectA, { parentId: archived.id });
    expect((await patch(child.id, { title: 'Edited' })).status).toBe(200);
  });

  it('cannot be moved or deleted, not even by its creator', async () => {
    await expectCode(
      await request(`/tasks/${archived.id}/move`, writer, 'POST', { projectId: projectB }),
      409,
      'TASK_ARCHIVED',
    );
    for (const who of [writer, owner])
      await expectCode(await request(`/tasks/${archived.id}`, who, 'DELETE'), 409, 'TASK_ARCHIVED');
    expect((await rowOf(archived.id)).projectId).toBe(projectA);
  });

  it('moving or deleting an active ancestor carries or detaches archived subtasks (R2)', async () => {
    const parent = await task(projectA);
    await db.update(tasks).set({ parentId: parent.id }).where(eq(tasks.id, archived.id));
    expect(
      (await request(`/tasks/${parent.id}/move`, writer, 'POST', { projectId: projectB })).status,
    ).toBe(200);
    expect(await rowOf(archived.id)).toMatchObject({ projectId: projectB, status: 'archived' });
    expect((await request(`/tasks/${parent.id}`, writer, 'DELETE')).status).toBe(204);
    expect(await rowOf(archived.id)).toMatchObject({ parentId: null, status: 'archived' });
  });

  it('keeps personal subscription and rank writes', async () => {
    expect(
      (await request(`/tasks/${archived.id}/subscribers/${writer.id}`, writer, 'PUT')).status,
    ).toBeLessThan(300);
    expect(
      (await request(`/tasks/${archived.id}/rank`, writer, 'PUT', { beforeId: null })).status,
    ).toBeLessThan(300);
  });
});

describe('notes and assets of an archived task', () => {
  let archived: Awaited<ReturnType<typeof task>>;
  beforeEach(async () => {
    archived = await task(projectA, { status: 'archived' });
  });

  it('rejects every note write and marks the notes read-only', async () => {
    const note = await ownedNote(archived.id);
    await expectCode(
      await request(`/projects/${projectA}/notes`, writer, 'POST', {
        body: 'New',
        taskId: archived.id,
      }),
      409,
      'TASK_ARCHIVED',
    );
    await expectCode(
      await request(`/notes/${note.id}`, writer, 'PATCH', { body: 'Edited' }),
      409,
      'TASK_ARCHIVED',
    );
    await expectCode(
      await request(`/notes/${note.id}/move`, writer, 'POST', { projectId: projectB }),
      409,
      'TASK_ARCHIVED',
    );
    await expectCode(await request(`/notes/${note.id}`, writer, 'DELETE'), 409, 'TASK_ARCHIVED');
    expect(noteSchema.parse(await (await request(`/notes/${note.id}`)).json()).canWrite).toBe(
      false,
    );
    // Project notes are unaffected.
    expect(
      (await request(`/projects/${projectA}/notes`, writer, 'POST', { body: 'Project' })).status,
    ).toBe(201);
  });

  it('rejects every asset write and marks the links read-only', async () => {
    const link = await ownedLink(archived.id);
    await expectCode(
      await request(`/projects/${projectA}/assets`, writer, 'POST', {
        kind: 'link',
        name: 'New',
        url: 'https://example.com/new',
        taskId: archived.id,
      }),
      409,
      'TASK_ARCHIVED',
    );
    await expectCode(
      await request(`/project-assets/${link.id}`, writer, 'PATCH', { tags: ['x'] }),
      409,
      'TASK_ARCHIVED',
    );
    // A task-linked asset never moves on its own, so the archive check is not reached (generic code).
    await expectCode(
      await request(`/project-assets/${link.id}/move`, writer, 'POST', { projectId: projectB }),
      409,
      'CONFLICT',
    );
    await expectCode(
      await request(`/project-assets/${link.id}`, writer, 'DELETE'),
      409,
      'TASK_ARCHIVED',
    );
    await expectCode(
      await request(`/assets/${link.assetId}`, writer, 'DELETE'),
      409,
      'TASK_ARCHIVED',
    );
    const listed = (await (await request(`/tasks/${archived.id}/assets`)).json()) as {
      items: unknown[];
    };
    expect(listed.items.map((item) => projectAssetSchema.parse(item).canRemove)).toEqual([false]);
  });

  it('rejects uploads to the task at registration and at completion', async () => {
    const id = randomUUID();
    await expect(
      registerPendingUpload(writer.me, `assets/${id}/report.pdf`, {
        projectId: projectA,
        name: 'report.pdf',
        taskId: archived.id,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'TASK_ARCHIVED' });
    await db.insert(assets).values({
      id,
      kind: 'file',
      status: 'pending',
      name: 'report.pdf',
      blobPathname: `assets/${id}/report.pdf`,
      uploadedBy: writer.id,
      projectId: projectA,
    });
    const store = {
      head: async () => ({
        pathname: `assets/${id}/report.pdf`,
        size: 10,
        contentType: 'application/pdf',
      }),
    } as unknown as FileStore;
    await expect(completeUpload(writer.me, id, projectA, archived.id, store)).rejects.toMatchObject(
      { status: 409, code: 'TASK_ARCHIVED' },
    );
  });
});

describe('concurrency', () => {
  it('an archive waits for a writer holding the task FOR SHARE', async () => {
    const root = await task(projectA);
    const held = await holdTransaction(
      (sql) => sql`select id from tasks where id = ${root.id} for share`,
    );
    let pending: Promise<Response>;
    try {
      pending = Promise.resolve(patch(root.id, { status: 'archived' }));
      await waitForWaiters(1, 'row', held);
    } finally {
      await held.release();
    }
    expect((await pending!).status).toBe(200);
  });

  it('a note writer waiting on an archive sees it committed and gets 409', async () => {
    const root = await task(projectA);
    const held = await holdTransaction(
      (sql) => sql`update tasks set status = 'archived' where id = ${root.id}`,
    );
    let pending: Promise<Response>;
    try {
      pending = Promise.resolve(
        request(`/projects/${projectA}/notes`, writer, 'POST', { body: 'Late', taskId: root.id }),
      );
      await waitForWaiters(1, 'row', held);
    } finally {
      await held.release();
    }
    await expectCode(await pending!, 409, 'TASK_ARCHIVED');
  });

  it('a subtask created while the archive waits for the topology lock needs confirmation', async () => {
    const root = await task(projectA);
    const held = await holdTopologyLock();
    const pending: Promise<Response>[] = [];
    try {
      pending.push(
        Promise.resolve(
          request(`/projects/${projectA}/tasks`, writer, 'POST', { title: 'C', parentId: root.id }),
        ),
      );
      await waitForWaiters(1, 'topology');
      pending.push(Promise.resolve(patch(root.id, { status: 'archived' })));
      await waitForWaiters(2, 'topology');
    } finally {
      await held.release();
    }
    const [created, archive] = await Promise.all(pending);
    expect(created!.status).toBe(201);
    await expectCode(archive!, 409, 'SUBTASKS_ARCHIVE_REQUIRED');
  });
});
