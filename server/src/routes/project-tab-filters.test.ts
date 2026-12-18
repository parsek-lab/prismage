import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  notesSchema,
  noteFilterOptionsSchema,
  projectAssetsSchema,
  propertiesSchema,
  tagFilterOptionsSchema,
  type Me,
} from 'shared';

import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { assets, itemTeams, notes, projectAssets, projects, properties, tasks } from '../db/schema';
import { seedProjectAccess, seedTeam } from '../test/project-access';
import { apiRequest, createActor, expectError } from '../test/http';
import { assertEmptyDb, resetDb } from '../test/db';

const db = getDb();
const app = createApp();

type Actor = { id: string; token: string; me: Me };
type Tab = 'properties' | 'assets' | 'notes';
type ItemResource = 'property' | 'asset_link' | 'note' | 'task';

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

const listProperties = async (query = '', projectId = root, who: Actor = reader) =>
  propertiesSchema.parse(
    await json(await request(`/projects/${projectId}/properties${query}`, who)),
  ).items;
const listAssets = async (query = '', projectId = root, who: Actor = reader) =>
  projectAssetsSchema.parse(await json(await request(`/projects/${projectId}/assets${query}`, who)))
    .items;
const listNotes = async (query = '', projectId = root, who: Actor = reader) =>
  notesSchema.parse(await json(await request(`/projects/${projectId}/notes${query}`, who))).items;

const tags = async (tab: Extract<Tab, 'properties' | 'assets'>, query = '', who: Actor = reader) =>
  tagFilterOptionsSchema.parse(
    await json(await request(`/projects/${root}/${tab}/filter-options${query}`, who)),
  ).tags;
const authors = async (query = '', projectId = root, who: Actor = reader) =>
  noteFilterOptionsSchema.parse(
    await json(await request(`/projects/${projectId}/notes/filter-options${query}`, who)),
  ).authors;

type PropertyValues = Partial<typeof properties.$inferInsert> & { key: string };
async function makeProperty(values: PropertyValues, projectId = root, who: Actor = writer) {
  const [row] = await db
    .insert(properties)
    .values({ projectId, value: 'value', createdBy: who.id, ...values })
    .returning();
  if (!row) throw new Error('Missing fixture property');
  return row;
}

type LinkValues = {
  name: string;
  kind?: 'file' | 'link';
  status?: 'pending' | 'ready';
  tags?: string[];
  taskId?: string;
  teamOverride?: boolean;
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
      teamOverride: values.teamOverride ?? false,
      createdBy: who.id,
    })
    .returning();
  if (!link) throw new Error('Missing fixture link');
  return { asset, link };
}

type NoteValues = Partial<typeof notes.$inferInsert> & { body: string };
async function makeNote(values: NoteValues, projectId = root, who: Actor = writer) {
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
async function restrictTo(teamId: string, resourceType: ItemResource, id: string) {
  await db.insert(itemTeams).values({ resourceType, resourceId: id, teamId, level: 'read' });
  const table =
    resourceType === 'property'
      ? properties
      : resourceType === 'note'
        ? notes
        : resourceType === 'asset_link'
          ? projectAssets
          : tasks;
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

describe('search beyond the list cap', () => {
  it('finds a property past the first 200 rows and lists every tag', async () => {
    await db.insert(properties).values([
      ...Array.from({ length: 201 }, (_, index) => ({
        projectId: root,
        key: `a${String(index).padStart(3, '0')}`,
        value: 'ordinary value',
        tags: ['common'],
        createdBy: writer.id,
      })),
      { projectId: root, key: 'zzz', value: 'needle value', tags: ['rare'], createdBy: writer.id },
    ]);
    const all = await listProperties();
    expect(all).toHaveLength(200);
    expect(all.some((item) => item.key === 'zzz')).toBe(false);
    expect((await listProperties('?q=needle')).map((item) => item.key)).toEqual(['zzz']);
    expect((await listProperties('?q=ZZ')).map((item) => item.key)).toEqual(['zzz']);
    expect((await listProperties('?tag=rare')).map((item) => item.key)).toEqual(['zzz']);
    expect(await tags('properties')).toEqual(['common', 'rare']);
  });

  it('finds an asset link past the first 200 rows and lists every tag', async () => {
    const rows = await db
      .insert(assets)
      .values(
        Array.from({ length: 202 }, (_, index) => ({
          kind: 'link' as const,
          status: 'ready' as const,
          name: index === 201 ? 'zzz' : `a${String(index).padStart(3, '0')}`,
          url: 'https://example.com/page',
          uploadedBy: writer.id,
        })),
      )
      .returning();
    await db.insert(projectAssets).values(
      rows.map((asset) => ({
        projectId: root,
        assetId: asset.id,
        tags: [asset.name === 'zzz' ? 'rare' : 'common'],
        createdBy: writer.id,
      })),
    );
    const all = await listAssets();
    expect(all).toHaveLength(200);
    expect(all.some((item) => item.asset.name === 'zzz')).toBe(false);
    expect((await listAssets('?q=zzz')).map((item) => item.asset.name)).toEqual(['zzz']);
    expect((await listAssets('?tag=rare')).map((item) => item.asset.name)).toEqual(['zzz']);
    expect(await tags('assets')).toEqual(['common', 'rare']);
  });

  it('finds a note past the first 200 rows and lists every author', async () => {
    await db.insert(notes).values(
      Array.from({ length: 201 }, () => ({
        projectId: root,
        body: 'ordinary note',
        createdBy: writer.id,
      })),
    );
    const older = await makeNote(
      { body: 'uniqueword note', createdAt: new Date(Date.now() - 3_600_000) },
      root,
      hiddenOwner,
    );
    const all = await listNotes();
    expect(all).toHaveLength(200);
    expect(all.some((item) => item.id === older.id)).toBe(false);
    expect((await listNotes('?q=uniqueword')).map((item) => item.id)).toEqual([older.id]);
    expect((await listNotes(`?author=${hiddenOwner.id}`)).map((item) => item.id)).toEqual([
      older.id,
    ]);
    expect((await authors()).map((author) => author.id).sort()).toEqual(
      [writer.id, hiddenOwner.id].sort(),
    );
  });
});

describe('authorization and scope', () => {
  it('never matches or reveals items hidden by a team override', async () => {
    const property = await makeProperty({
      key: 'hidden key',
      value: 'hiddenneedle',
      tags: ['hidden-tag'],
    });
    await restrictTo(privateTeam, 'property', property.id);
    const { link } = await makeLink({ name: 'hiddenneedle', tags: ['hidden-tag'] });
    await restrictTo(privateTeam, 'asset_link', link.id);
    const note = await makeNote({ body: 'hiddenneedle note' }, root, hiddenOwner);
    await restrictTo(privateTeam, 'note', note.id);

    expect(await listProperties('?q=hiddenneedle')).toEqual([]);
    expect(await listProperties('?tag=hidden-tag')).toEqual([]);
    expect(await tags('properties')).toEqual([]);
    expect(await listAssets('?q=hiddenneedle')).toEqual([]);
    expect(await listAssets('?tag=hidden-tag')).toEqual([]);
    expect(await tags('assets')).toEqual([]);
    expect(await listNotes('?q=hiddenneedle')).toEqual([]);
    expect(await listNotes(`?author=${hiddenOwner.id}`)).toEqual([]);
    expect(await authors()).toEqual([]);

    expect(
      (await listProperties('?q=hiddenneedle', root, hiddenOwner)).map((item) => item.id),
    ).toEqual([property.id]);
    expect((await listAssets('?q=hiddenneedle', root, hiddenOwner)).map((item) => item.id)).toEqual(
      [link.id],
    );
    expect((await listNotes('?q=hiddenneedle', root, hiddenOwner)).map((item) => item.id)).toEqual([
      note.id,
    ]);
    expect(await tags('properties', '', hiddenOwner)).toEqual(['hidden-tag']);
    expect(await tags('assets', '', hiddenOwner)).toEqual(['hidden-tag']);
    expect((await authors('', root, hiddenOwner)).map((author) => author.id)).toEqual([
      hiddenOwner.id,
    ]);
  });

  it('excludes other projects and includes children only when asked', async () => {
    await makeProperty({ key: 'elsewhere', value: 'otherneedle', tags: ['other-tag'] }, other);
    await makeLink({ name: 'otherneedle', tags: ['other-tag'] }, other);
    await makeNote({ body: 'otherneedle' }, other);
    await makeProperty({ key: 'elsewhere', value: 'childneedle', tags: ['child-tag'] }, child);
    await makeLink({ name: 'childneedle', tags: ['child-tag'] }, child);
    const childNote = await makeNote({ body: 'childneedle' }, child);

    expect(await listProperties('?q=otherneedle')).toEqual([]);
    expect(await listAssets('?q=otherneedle')).toEqual([]);
    expect(await listNotes('?q=otherneedle')).toEqual([]);
    expect(await tags('properties')).toEqual([]);
    expect(await tags('assets')).toEqual([]);
    expect(await authors()).toEqual([]);

    expect(await listProperties('?q=childneedle')).toEqual([]);
    expect(await listAssets('?q=childneedle')).toEqual([]);
    expect(await listNotes('?q=childneedle')).toEqual([]);
    expect(await tags('properties')).toEqual([]);
    expect(await tags('assets')).toEqual([]);
    expect(await authors()).toEqual([]);

    expect((await listProperties('?q=childneedle&includeChildren=true')).map((i) => i.key)).toEqual(
      ['elsewhere'],
    );
    expect(
      (await listAssets('?q=childneedle&includeChildren=true')).map((i) => i.asset.name),
    ).toEqual(['childneedle']);
    expect((await listNotes('?q=childneedle&includeChildren=true')).map((i) => i.id)).toEqual([
      childNote.id,
    ]);
    expect(await tags('properties', '?includeChildren=true')).toEqual(['child-tag']);
    expect(await tags('assets', '?includeChildren=true')).toEqual(['child-tag']);
    expect((await authors('?includeChildren=true')).map((author) => author.id)).toEqual([
      writer.id,
    ]);
  });

  it('keeps task-owned records filterable and unreadable tasks unexposed', async () => {
    const task = await makeTask();
    const taskNote = await makeNote({ body: 'taskneedle note', taskId: task.id });
    const { link } = await makeLink({
      name: 'taskassetneedle',
      tags: ['task-tag'],
      taskId: task.id,
    });

    expect((await listNotes('?q=taskneedle')).map((item) => item.id)).toEqual([taskNote.id]);
    expect((await listNotes(`?author=${writer.id}`)).map((item) => item.id)).toEqual([taskNote.id]);
    expect((await listAssets('?q=taskassetneedle')).map((item) => item.id)).toEqual([link.id]);
    expect((await listAssets('?tag=task-tag')).map((item) => item.id)).toEqual([link.id]);
    expect((await listAssets('?kind=link')).map((item) => item.id)).toEqual([link.id]);
    expect(await tags('assets')).toEqual(['task-tag']);

    const privateTask = await makeTask({ teamOverride: true });
    await restrictTo(privateTeam, 'task', privateTask.id);
    await makeNote({ body: 'readableneedle', taskId: privateTask.id }, root, reader);
    // The reader cannot read the task, so a note owned by it is not listed either.
    expect(await listNotes('?q=readableneedle')).toEqual([]);
  });

  it('never matches or lists a pending upload link', async () => {
    const { link } = await makeLink({
      name: 'pendingneedle',
      kind: 'file',
      status: 'pending',
      tags: ['pending-tag'],
    });
    expect(await listAssets('?q=pendingneedle')).toEqual([]);
    expect(await listAssets('?tag=pending-tag')).toEqual([]);
    expect(await listAssets(`?q=pendingneedle&kind=file`)).toEqual([]);
    expect(await tags('assets')).toEqual([]);
    // The pending row exists, so the empty answer comes from the predicate, not from a missing link.
    expect(link.id).toBeTruthy();
  });

  it('answers 401 without a session and hides projects from outsiders', async () => {
    for (const path of [
      `/projects/${root}/properties`,
      `/projects/${root}/assets`,
      `/projects/${root}/notes`,
      `/projects/${root}/properties/filter-options`,
      `/projects/${root}/assets/filter-options`,
      `/projects/${root}/notes/filter-options`,
    ]) {
      await expectError(await request(path), 401, 'UNAUTHENTICATED');
      await expectError(await request(path, outsider), 404, 'NOT_FOUND');
    }
    expect(await listProperties()).toEqual([]);
  });
});

describe('matching semantics', () => {
  it('escapes LIKE wildcards in the search term', async () => {
    const literal = 'Literal 50%_\\ finish';
    const decoy = 'Literal 50xx finish';
    await makeProperty({ key: 'literal', value: literal, tags: ['t'] });
    await makeProperty({ key: 'decoy', value: decoy, tags: ['t'] });
    const { link } = await makeLink({ name: literal });
    const decoyLink = await makeLink({ name: decoy });
    const note = await makeNote({ body: literal });
    const decoyNote = await makeNote({ body: decoy });
    const query = `?q=${encodeURIComponent('50%_\\')}`;

    expect((await listProperties(query)).map((item) => item.value)).toEqual([literal]);
    expect((await listAssets(query)).map((item) => item.id)).toEqual([link.id]);
    expect((await listNotes(query)).map((item) => item.id)).toEqual([note.id]);
    expect((await listProperties(`?q=50xx`)).map((item) => item.value)).toEqual([decoy]);
    expect((await listAssets(`?q=50xx`)).map((item) => item.id)).toEqual([decoyLink.link.id]);
    expect((await listNotes(`?q=50xx`)).map((item) => item.id)).toEqual([decoyNote.id]);
  });

  it('matches case-insensitively over both property fields and combines filters with AND', async () => {
    const byKey = await makeProperty({ key: 'ship', value: 'nothing', tags: ['release'] });
    const byValue = await makeProperty({ key: 'other', value: 'SHIP ready', tags: ['old'] });
    expect((await listProperties('?q=SHIP')).map((item) => item.id).sort()).toEqual(
      [byKey.id, byValue.id].sort(),
    );
    expect((await listProperties('?q=SHIP&tag=release')).map((item) => item.id)).toEqual([
      byKey.id,
    ]);
    expect(await listProperties('?q=SHIP&tag=missing')).toEqual([]);

    const link = await makeLink({ name: 'Ship link', tags: ['release'] });
    await makeLink({ name: 'ship link', tags: ['old'] });
    expect((await listAssets('?q=SHIP&tag=release')).map((item) => item.id)).toEqual([
      link.link.id,
    ]);

    const note = await makeNote({ body: 'SHIP note' });
    await makeNote({ body: 'ship note' }, root, hiddenOwner);
    expect((await listNotes(`?q=SHIP&author=${writer.id}`)).map((item) => item.id)).toEqual([
      note.id,
    ]);
  });

  it('partitions assets by kind', async () => {
    const file = await makeLink({ name: 'a file', kind: 'file' });
    const link = await makeLink({ name: 'a link', kind: 'link' });
    expect((await listAssets('?kind=file')).map((item) => item.id)).toEqual([file.link.id]);
    expect((await listAssets('?kind=link')).map((item) => item.id)).toEqual([link.link.id]);
    expect((await listAssets()).map((item) => item.id).sort()).toEqual(
      [file.link.id, link.link.id].sort(),
    );
  });

  it('ignores list filters in facets and accepts only includeChildren', async () => {
    await makeProperty({ key: 'a', value: 'v', tags: ['one'] });
    const { link } = await makeLink({ name: 'nothing matches this', tags: ['two'] });
    await makeNote({ body: 'unrelated' }, root, hiddenOwner);

    expect(await listProperties('?q=nothing')).toEqual([]);
    expect(await tags('properties')).toEqual(['one']);
    expect(await tags('assets')).toEqual(['two']);
    expect((await authors()).map((author) => author.id)).toEqual([hiddenOwner.id]);
    expect(link.id).toBeTruthy();
    await expectError(
      await request(`/projects/${root}/properties/filter-options?q=one`, reader),
      400,
      'VALIDATION_ERROR',
    );
    await expectError(
      await request(`/projects/${root}/assets/filter-options?tag=two`, reader),
      400,
      'VALIDATION_ERROR',
    );
    await expectError(
      await request(`/projects/${root}/notes/filter-options?author=${writer.id}`, reader),
      400,
      'VALIDATION_ERROR',
    );
  });
});

describe('query validation', () => {
  it('rejects empty, overlong and unknown parameters', async () => {
    const long = 'a'.repeat(101);
    for (const path of [
      `/projects/${root}/properties?q=`,
      `/projects/${root}/properties?q=%20%20`,
      `/projects/${root}/properties?q=${long}`,
      `/projects/${root}/properties?unknown=1`,
      `/projects/${root}/assets?q=`,
      `/projects/${root}/assets?kind=pdf`,
      `/projects/${root}/assets?unknown=1`,
      `/projects/${root}/notes?q=`,
      `/projects/${root}/notes?author=nope`,
      `/projects/${root}/notes?unknown=1`,
      `/projects/${root}/properties/filter-options?unknown=1`,
    ])
      await expectError(await request(path, reader), 400, 'VALIDATION_ERROR');
  });
});
