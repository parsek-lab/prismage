import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  noteFilterOptionsSchema,
  notesSchema,
  projectAssetsSchema,
  propertiesSchema,
  tagFilterOptionsSchema,
  type Me,
} from 'shared';

import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { assets, itemTeams, notes, projectAssets, projects, tasks } from '../db/schema';
import { seedProjectAccess, seedTeam } from '../test/project-access';
import { apiRequest, createActor, expectError } from '../test/http';
import { assertEmptyDb, resetDb } from '../test/db';

const db = getDb();
const app = createApp();

type Actor = { id: string; token: string; me: Me };

let writer: Actor;
let reader: Actor;
let hiddenOwner: Actor;
let outsider: Actor;
let root: string;
let child: string;
let other: string;
let privateTeam: string;

const request = (path: string, who?: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who?.token, data });

async function json<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

const listAssets = async (query = '', projectId = root, who: Actor = reader) =>
  projectAssetsSchema.parse(await json(await request(`/projects/${projectId}/assets${query}`, who)))
    .items;
const listNotes = async (query = '', projectId = root, who: Actor = reader) =>
  notesSchema.parse(await json(await request(`/projects/${projectId}/notes${query}`, who))).items;
const tags = async (query = '', who: Actor = reader) =>
  tagFilterOptionsSchema.parse(
    await json(await request(`/projects/${root}/assets/filter-options${query}`, who)),
  ).tags;
const authors = async (query = '', who: Actor = reader) =>
  noteFilterOptionsSchema.parse(
    await json(await request(`/projects/${root}/notes/filter-options${query}`, who)),
  ).authors;

type LinkValues = {
  name: string;
  kind?: 'file' | 'link';
  status?: 'pending' | 'ready';
  tags?: string[];
  taskId?: string;
};
async function makeLink(values: LinkValues, projectId = root, who: Actor = writer) {
  const isFile = (values.kind ?? 'link') === 'file';
  const [asset] = await db
    .insert(assets)
    .values({
      kind: values.kind ?? 'link',
      status: values.status ?? 'ready',
      name: values.name,
      url: isFile ? null : `https://example.com/${encodeURIComponent(values.name)}`,
      blobPathname: isFile ? `assets/${randomUUID()}/file` : null,
      contentType: isFile && values.status !== 'pending' ? 'application/pdf' : null,
      sizeBytes: isFile && values.status !== 'pending' ? 10 : null,
      uploadedBy: who.id,
    })
    .returning();
  if (!asset) throw new Error('Missing fixture asset');
  const [link] = await db
    .insert(projectAssets)
    .values({
      projectId: values.taskId ? null : projectId,
      taskId: values.taskId ?? null,
      assetId: asset.id,
      tags: values.tags ?? [],
      createdBy: who.id,
    })
    .returning();
  if (!link) throw new Error('Missing fixture link');
  return { asset, link };
}

async function makeNote(
  values: Partial<typeof notes.$inferInsert> & { body: string },
  projectId = root,
  who: Actor = writer,
) {
  const [row] = await db
    .insert(notes)
    .values({
      ...values,
      // A task-owned note must not carry a project of its own.
      projectId: values.taskId ? null : projectId,
      createdBy: values.createdBy ?? who.id,
    })
    .returning();
  if (!row) throw new Error('Missing fixture note');
  return row;
}

async function makeTask(values: Partial<typeof tasks.$inferInsert> = {}, projectId = root) {
  const [row] = await db
    .insert(tasks)
    .values({ title: 'Task', projectId, createdBy: writer.id, ...values })
    .returning();
  if (!row) throw new Error('Missing fixture task');
  return row;
}

/** Restricts the item to a team the reader is not in. */
async function restrictTo(
  teamId: string,
  resourceType: 'task' | 'note' | 'asset_link',
  id: string,
) {
  await db.insert(itemTeams).values({ resourceType, resourceId: id, teamId, level: 'read' });
  const table =
    resourceType === 'note' ? notes : resourceType === 'asset_link' ? projectAssets : tasks;
  await db.update(table).set({ teamOverride: true }).where(eq(table.id, id));
}

beforeAll(assertEmptyDb);
beforeEach(async () => {
  writer = await createActor({ values: { name: 'Writer' } });
  reader = await createActor({ values: { name: 'Reader' } });
  hiddenOwner = await createActor({ values: { name: 'Hidden owner' } });
  outsider = await createActor({ values: { name: 'Outsider' } });
  const rows = await db
    .insert(projects)
    .values([{ name: 'Root' }, { name: 'Child' }, { name: 'Other' }])
    .returning();
  [root, child, other] = rows.map((row) => row.id) as [string, string, string];
  await db.update(projects).set({ parentId: root }).where(eq(projects.id, child));
  for (const projectId of [root, child, other])
    await seedProjectAccess(projectId, [writer, { ...reader, level: 'read' }, hiddenOwner]);
  privateTeam = await seedTeam([hiddenOwner]);
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('hide task items', () => {
  it('shows task items by default and with false, and hides them only with true', async () => {
    const task = await makeTask();
    const projectNote = await makeNote({ body: 'project note' });
    const taskNote = await makeNote({ body: 'task note', taskId: task.id });
    const projectLink = await makeLink({ name: 'project asset' });
    const taskLink = await makeLink({ name: 'task asset', taskId: task.id });

    for (const query of ['', '?hideTaskItems=false']) {
      expect((await listNotes(query)).map((item) => item.id).sort()).toEqual(
        [projectNote.id, taskNote.id].sort(),
      );
      expect((await listAssets(query)).map((item) => item.id).sort()).toEqual(
        [projectLink.link.id, taskLink.link.id].sort(),
      );
    }

    expect((await listNotes('?hideTaskItems=true')).map((item) => item.id)).toEqual([
      projectNote.id,
    ]);
    expect((await listAssets('?hideTaskItems=true')).map((item) => item.id)).toEqual([
      projectLink.link.id,
    ]);
  });

  it('keeps project and child scope while hiding child task items', async () => {
    const rootTask = await makeTask();
    const childTask = await makeTask({}, child);
    const childNote = await makeNote({ body: 'child project note' }, child);
    const childLink = await makeLink({ name: 'child project asset' }, child);
    const rootNote = await makeNote({ body: 'root project note' });
    const rootLink = await makeLink({ name: 'root project asset' });
    await makeNote({ body: 'root task note', taskId: rootTask.id });
    await makeLink({ name: 'root task asset', taskId: rootTask.id });
    await makeNote({ body: 'child task note', taskId: childTask.id }, child);
    await makeLink({ name: 'child task asset', taskId: childTask.id }, child);

    expect((await listNotes('?hideTaskItems=true')).map((item) => item.id)).toEqual([rootNote.id]);
    expect((await listAssets('?hideTaskItems=true')).map((item) => item.id)).toEqual([
      rootLink.link.id,
    ]);
    expect(
      (await listNotes('?hideTaskItems=true&includeChildren=true')).map((i) => i.id).sort(),
    ).toEqual([rootNote.id, childNote.id].sort());
    expect(
      (await listAssets('?hideTaskItems=true&includeChildren=true')).map((i) => i.id).sort(),
    ).toEqual([rootLink.link.id, childLink.link.id].sort());
    // Child items stay absent without includeChildren, even when readable.
    expect((await listNotes('?includeChildren=false&hideTaskItems=true')).map((i) => i.id)).toEqual(
      [rootNote.id],
    );
  });

  it('hides a readable record owned by an unreadable task, whose DTO task is null', async () => {
    const privateTask = await makeTask({ teamOverride: true });
    await restrictTo(privateTeam, 'task', privateTask.id);
    const note = await makeNote({ body: 'readable note', taskId: privateTask.id }, root, reader);
    const { link } = await makeLink(
      { name: 'readable asset', taskId: privateTask.id },
      root,
      reader,
    );

    // A task's note needs read access to the task too: the reader gets neither note nor title.
    expect((await listNotes()).map((item) => item.id)).not.toContain(note.id);
    const [defaultAsset] = await listAssets();
    expect(defaultAsset?.id).toBe(link.id);
    expect(defaultAsset?.task).toBeNull();
    expect(defaultAsset?.taskOwned).toBe(true);

    expect(await listNotes('?hideTaskItems=true')).toEqual([]);
    expect(await listAssets('?hideTaskItems=true')).toEqual([]);
  });

  it('combines the flag with search, tag, kind and author filters', async () => {
    const task = await makeTask();
    const projectNote = await makeNote({ body: 'needle project note' });
    await makeNote({ body: 'needle task note', taskId: task.id });
    const projectLink = await makeLink({ name: 'needle project', tags: ['shared'] });
    await makeLink({ name: 'needle task', kind: 'file', tags: ['task-tag'], taskId: task.id });

    expect((await listNotes('?q=needle&hideTaskItems=true')).map((item) => item.id)).toEqual([
      projectNote.id,
    ]);
    expect(
      (await listNotes(`?q=needle&author=${writer.id}&hideTaskItems=true`)).map((i) => i.id),
    ).toEqual([projectNote.id]);
    expect(
      (await listNotes(`?author=${hiddenOwner.id}&hideTaskItems=true`)).map((i) => i.id),
    ).toEqual([]);

    expect((await listAssets('?q=needle&hideTaskItems=true')).map((item) => item.id)).toEqual([
      projectLink.link.id,
    ]);
    expect((await listAssets('?q=needle&kind=file&hideTaskItems=true')).map((i) => i.id)).toEqual(
      [],
    );
    expect((await listAssets('?q=needle&tag=shared&hideTaskItems=true')).map((i) => i.id)).toEqual([
      projectLink.link.id,
    ]);
    expect(
      (await listAssets('?q=needle&tag=task-tag&hideTaskItems=true')).map((i) => i.id),
    ).toEqual([]);
  });

  it('filters before the list cap so hidden task rows cannot push out a project item', async () => {
    const task = await makeTask();
    const assetRows = await db
      .insert(assets)
      .values(
        Array.from({ length: 200 }, (_, index) => ({
          kind: 'link' as const,
          status: 'ready' as const,
          name: `a${String(index).padStart(3, '0')}`,
          url: 'https://example.com/page',
          uploadedBy: writer.id,
        })),
      )
      .returning();
    await db.insert(projectAssets).values(
      assetRows.map((asset) => ({
        projectId: null,
        taskId: task.id,
        assetId: asset.id,
        createdBy: writer.id,
      })),
    );
    const projectLink = await makeLink({ name: 'zzz project asset' });
    // The unfiltered list is capped before reaching the project row.
    expect((await listAssets()).some((item) => item.id === projectLink.link.id)).toBe(false);
    expect((await listAssets('?hideTaskItems=true')).map((item) => item.id)).toEqual([
      projectLink.link.id,
    ]);

    await db.insert(notes).values(
      Array.from({ length: 200 }, () => ({
        projectId: null,
        taskId: task.id,
        body: 'task note',
        createdBy: writer.id,
      })),
    );
    const projectNote = await makeNote(
      { body: 'project note', createdAt: new Date(Date.now() - 3_600_000) },
      root,
    );
    expect((await listNotes()).some((item) => item.id === projectNote.id)).toBe(false);
    expect((await listNotes('?hideTaskItems=true')).map((item) => item.id)).toEqual([
      projectNote.id,
    ]);
  });

  it('applies the same predicate to facets and keeps other filters ignored', async () => {
    const task = await makeTask();
    await makeLink({ name: 'task asset', tags: ['task-tag'], taskId: task.id });
    await makeLink({ name: 'project asset', tags: ['project-tag'] });
    await makeNote({ body: 'task note', taskId: task.id }, root, hiddenOwner);
    await makeNote({ body: 'project note' }, root, writer);

    expect(await tags()).toEqual(['project-tag', 'task-tag']);
    expect(await tags('?hideTaskItems=true')).toEqual(['project-tag']);
    expect((await authors()).map((author) => author.id).sort()).toEqual(
      [writer.id, hiddenOwner.id].sort(),
    );
    expect((await authors('?hideTaskItems=true')).map((author) => author.id)).toEqual([writer.id]);
    expect(await tags('?hideTaskItems=false')).toEqual(['project-tag', 'task-tag']);
    // List filters stay rejected by the facet endpoints.
    await expectError(
      await request(`/projects/${root}/assets/filter-options?q=project`, reader),
      400,
      'VALIDATION_ERROR',
    );
    await expectError(
      await request(`/projects/${root}/notes/filter-options?author=${writer.id}`, reader),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('keeps pending uploads, ACL and error semantics unchanged', async () => {
    const { link } = await makeLink({
      name: 'pending asset',
      kind: 'file',
      status: 'pending',
      tags: ['pending-tag'],
    });
    expect(link.id).toBeTruthy();
    expect(await listAssets('?hideTaskItems=true')).toEqual([]);
    expect(await tags('?hideTaskItems=true')).toEqual([]);

    for (const path of [
      `/projects/${root}/assets?hideTaskItems=true`,
      `/projects/${root}/notes?hideTaskItems=true`,
      `/projects/${root}/assets/filter-options?hideTaskItems=true`,
      `/projects/${root}/notes/filter-options?hideTaskItems=true`,
    ]) {
      await expectError(await request(path), 401, 'UNAUTHENTICATED');
      await expectError(await request(path, outsider), 404, 'NOT_FOUND');
    }
  });

  it('rejects invalid values and leaves the Properties tab without the flag', async () => {
    for (const path of [
      `/projects/${root}/assets?hideTaskItems=maybe`,
      `/projects/${root}/notes?hideTaskItems=1`,
      `/projects/${root}/assets/filter-options?hideTaskItems=yes`,
      `/projects/${root}/notes/filter-options?hideTaskItems=TRUE`,
      `/projects/${root}/properties?hideTaskItems=true`,
      `/projects/${root}/properties/filter-options?hideTaskItems=true`,
    ])
      await expectError(await request(path, reader), 400, 'VALIDATION_ERROR');

    // Undefined/empty lists still answer as before.
    expect(await listAssets()).toEqual([]);
    expect(await listNotes()).toEqual([]);
    expect(
      propertiesSchema.parse(await json(await request(`/projects/${root}/properties`, reader)))
        .items,
    ).toEqual([]);
  });
});
