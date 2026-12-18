import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  notesSchema,
  projectAssetsSchema,
  projectsSchema,
  propertiesSchema,
  searchResponseSchema,
  tasksSchema,
  type Me,
} from 'shared';

import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { assets, notes, projectAssets, projects, properties, tasks } from '../db/schema';
import { seedProjectAccess } from '../test/project-access';
import { apiRequest, createActor } from '../test/http';
import { assertEmptyDb, resetDb } from '../test/db';

type Actor = { id: string; token: string; me: Me };
type SearchItem = { type: string; id: string };

const db = getDb();
const app = createApp();

let writer: Actor;
let reader: Actor;
let root: string;

const request = (path: string, who: Actor = reader) => apiRequest(app, path, { token: who.token });
const withQuery = (path: string, q: string) => `${path}?${new URLSearchParams({ q })}`;

async function json<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

/** First 8 characters of a uuid: enough of an id fragment to be a plausible paste. */
const fragment = (id: string) => id.slice(0, 8);

async function listProjects(q: string) {
  return projectsSchema.parse(await json(await request(withQuery('/projects', q)))).items;
}
async function listProjectTasks(projectId: string, q: string) {
  return tasksSchema.parse(await json(await request(withQuery(`/projects/${projectId}/tasks`, q))))
    .items;
}
async function listGlobalTasks(q: string) {
  // The global list requires an explicit assignee scope; `all` keeps both fixtures visible.
  const query = new URLSearchParams({ q, assignee: 'all' });
  const response = await request(`/tasks?${query}`);
  return tasksSchema.parse(await json(response)).items;
}
async function listProperties(q: string) {
  return propertiesSchema.parse(
    await json(await request(withQuery(`/projects/${root}/properties`, q))),
  ).items;
}
async function listAssets(q: string) {
  return projectAssetsSchema.parse(
    await json(await request(withQuery(`/projects/${root}/assets`, q))),
  ).items;
}
async function listNotes(q: string) {
  return notesSchema.parse(await json(await request(withQuery(`/projects/${root}/notes`, q))))
    .items;
}
async function search(q: string): Promise<SearchItem[]> {
  return searchResponseSchema.parse(await json(await request(withQuery('/search', q)))).items;
}

async function makeProject(name: string) {
  const [row] = await db.insert(projects).values({ name }).returning();
  if (!row) throw new Error('Missing fixture project');
  await seedProjectAccess(row.id, [writer, { ...reader, level: 'read' }]);
  return row;
}

async function makeTask(projectId: string, title: string) {
  const [row] = await db
    .insert(tasks)
    .values({ title, projectId, createdBy: writer.id })
    .returning();
  if (!row) throw new Error('Missing fixture task');
  return row;
}

async function makeProperty(key: string) {
  const [row] = await db
    .insert(properties)
    .values({ projectId: root, key, value: 'value', createdBy: writer.id })
    .returning();
  if (!row) throw new Error('Missing fixture property');
  return row;
}

async function makeAssetLink(name: string) {
  const [asset] = await db
    .insert(assets)
    .values({
      kind: 'link',
      status: 'ready',
      name,
      url: `https://example.com/${encodeURIComponent(name)}`,
      uploadedBy: writer.id,
    })
    .returning();
  if (!asset) throw new Error('Missing fixture asset');
  const [link] = await db
    .insert(projectAssets)
    .values({ projectId: root, assetId: asset.id, tags: [], createdBy: writer.id })
    .returning();
  if (!link) throw new Error('Missing fixture link');
  return { asset, link };
}

async function makeNote(body: string) {
  const [row] = await db
    .insert(notes)
    .values({ projectId: root, body, createdBy: writer.id })
    .returning();
  if (!row) throw new Error('Missing fixture note');
  return row;
}

beforeAll(assertEmptyDb);
beforeEach(async () => {
  writer = await createActor({ values: { name: 'Writer' } });
  reader = await createActor({ values: { name: 'Reader' } });
  const [row] = await db.insert(projects).values({ name: 'Root' }).returning();
  if (!row) throw new Error('Missing fixture project');
  root = row.id;
  await seedProjectAccess(root, [writer, { ...reader, level: 'read' }]);
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('list search by id', () => {
  it('finds a project by full id and by id fragment', async () => {
    const alpha = await makeProject('Alpha board');
    const beta = await makeProject('Beta board');
    for (const q of [alpha.id, fragment(alpha.id)])
      expect((await listProjects(q)).map((item) => item.id)).toEqual([alpha.id]);
    expect((await listProjects(fragment(beta.id))).map((item) => item.id)).toEqual([beta.id]);
  });

  it('finds project and global tasks by full id and by id fragment', async () => {
    const alpha = await makeTask(root, 'Alpha work');
    const beta = await makeTask(root, 'Beta work');
    for (const q of [alpha.id, fragment(alpha.id)]) {
      expect((await listProjectTasks(root, q)).map((item) => item.id)).toEqual([alpha.id]);
      expect((await listGlobalTasks(q)).map((item) => item.id)).toEqual([alpha.id]);
    }
    expect((await listProjectTasks(root, fragment(beta.id))).map((item) => item.id)).toEqual([
      beta.id,
    ]);
  });

  it('finds a property by full id and by id fragment', async () => {
    const alpha = await makeProperty('alpha-key');
    const beta = await makeProperty('beta-key');
    for (const q of [alpha.id, fragment(alpha.id)])
      expect((await listProperties(q)).map((item) => item.id)).toEqual([alpha.id]);
    expect((await listProperties(fragment(beta.id))).map((item) => item.id)).toEqual([beta.id]);
  });

  it('finds a project asset by full asset id and by id fragment', async () => {
    const alpha = await makeAssetLink('alpha-file.pdf');
    const beta = await makeAssetLink('beta-file.pdf');
    for (const q of [alpha.asset.id, fragment(alpha.asset.id)])
      expect((await listAssets(q)).map((item) => item.id)).toEqual([alpha.link.id]);
    expect((await listAssets(fragment(beta.asset.id))).map((item) => item.id)).toEqual([
      beta.link.id,
    ]);
  });

  it('finds a note by full id and by id fragment', async () => {
    const alpha = await makeNote('Alpha note body');
    const beta = await makeNote('Beta note body');
    for (const q of [alpha.id, fragment(alpha.id)])
      expect((await listNotes(q)).map((item) => item.id)).toEqual([alpha.id]);
    expect((await listNotes(fragment(beta.id))).map((item) => item.id)).toEqual([beta.id]);
  });

  it('does not match an unrelated id fragment', async () => {
    const alpha = await makeProject('Alpha board');
    const beta = await makeProject('Beta board');
    // A fragment of alpha must not surface beta, and vice versa.
    expect((await listProjects(fragment(alpha.id))).map((item) => item.id)).not.toContain(beta.id);
    expect((await listProjects(fragment(beta.id))).map((item) => item.id)).not.toContain(alpha.id);
  });
});

describe('global search by id', () => {
  it('finds every searchable type by full id and by id fragment', async () => {
    const projectAlpha = await makeProject('Alpha board');
    const projectBeta = await makeProject('Beta board');
    const taskAlpha = await makeTask(root, 'Alpha work');
    const taskBeta = await makeTask(root, 'Beta work');
    const propertyAlpha = await makeProperty('alpha-key');
    const propertyBeta = await makeProperty('beta-key');
    const assetAlpha = await makeAssetLink('alpha-file.pdf');
    const assetBeta = await makeAssetLink('beta-file.pdf');
    const noteAlpha = await makeNote('Alpha note body');
    const noteBeta = await makeNote('Beta note body');

    const sources: [SearchItem['type'], string, string][] = [
      ['project', projectAlpha.id, projectBeta.id],
      ['task', taskAlpha.id, taskBeta.id],
      ['property', propertyAlpha.id, propertyBeta.id],
      ['asset', assetAlpha.asset.id, assetBeta.asset.id],
      ['note', noteAlpha.id, noteBeta.id],
    ];
    for (const [type, id, otherId] of sources) {
      for (const q of [id, fragment(id)]) {
        const ids = (await search(q)).filter((item) => item.type === type).map((item) => item.id);
        expect(ids).toEqual([id]);
      }
      const otherIds = (await search(fragment(otherId)))
        .filter((item) => item.type === type)
        .map((item) => item.id);
      expect(otherIds).toEqual([otherId]);
    }
  }, 30_000);
});
