import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SUGGESTIONS_MAX, suggestionsSchema } from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { assets, projectAssets, projects, properties, tasks } from '../db/schema';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor } from '../test/http';
import { seedProjectAccess } from '../test/project-access';

type Actor = Awaited<ReturnType<typeof createActor>>;
const app = createApp();
const db = getDb();
let writer: Actor;
let reader: Actor;
let admin: Actor;
let projectId: string;
let hiddenProject: string;
async function tagResponse(params: Record<string, string>, who: Actor) {
  const search = new URLSearchParams(params).toString();
  return apiRequest(app, `/suggestions/tags${search ? `?${search}` : ''}`, { token: who.token });
}
async function tags(q = '', who = reader, scope: Record<string, string> = {}) {
  const response = await tagResponse({ ...(q ? { q } : {}), ...scope }, who);
  expect(response.status).toBe(200);
  return suggestionsSchema.parse(await response.json()).items;
}
async function makeTask(values: Partial<typeof tasks.$inferInsert> = {}) {
  const [row] = await db
    .insert(tasks)
    .values({ projectId, title: 'Tagged task', createdBy: writer.id, ...values })
    .returning();
  return row!;
}
async function makeAsset(
  status: 'ready' | 'pending',
  values: Partial<typeof projectAssets.$inferInsert> = {},
) {
  const [asset] = await db
    .insert(assets)
    .values({
      kind: status === 'pending' ? 'file' : 'link',
      name: 'Tagged link',
      url: status === 'pending' ? null : 'https://example.com',
      blobPathname: status === 'pending' ? `test/${randomUUID()}` : null,
      status,
      uploadedBy: writer.id,
    })
    .returning();
  const [link] = await db
    .insert(projectAssets)
    .values({ projectId, assetId: asset!.id, createdBy: writer.id, ...values })
    .returning();
  return link!;
}
beforeAll(assertEmptyDb);
beforeEach(async () => {
  writer = await createActor();
  reader = await createActor();
  admin = await createActor({ isAdmin: true });
  const rows = await db
    .insert(projects)
    .values([{ name: 'Vocabulary' }, { name: 'Hidden' }])
    .returning();
  projectId = rows[0]!.id;
  hiddenProject = rows[1]!.id;
  await seedProjectAccess(projectId, [writer, { ...reader, level: 'read' }, admin]);
  await seedProjectAccess(hiddenProject, [writer]);
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('shared readable tag vocabulary', () => {
  it('unions task/property/ready-link tags and deduplicates across sources', async () => {
    await makeTask({ tags: ['function', 'layout', 'shared'] });
    await db.insert(properties).values({
      projectId,
      key: 'key',
      value: 'value',
      tags: ['property', 'shared'],
      createdBy: writer.id,
    });
    await makeAsset('ready', { tags: ['asset', 'shared'] });
    expect(await tags()).toEqual(['asset', 'function', 'layout', 'property', 'shared']);
    expect(await tags('LAY')).toEqual(['layout']);
    expect(await tags('missing')).toEqual([]);
  });

  it('never exposes hidden projects/items or pending asset tags, even to member admins', async () => {
    await makeTask({ tags: ['hidden-task'], teamOverride: true });
    await makeTask({ projectId: hiddenProject, tags: ['hidden-project'] });
    await db.insert(properties).values({
      projectId,
      key: 'hidden',
      value: 'value',
      tags: ['hidden-property'],
      createdBy: writer.id,
      teamOverride: true,
    });
    await makeAsset('ready', { tags: ['hidden-asset'], teamOverride: true });
    await makeAsset('pending', { tags: ['pending'] });
    for (const who of [reader, admin]) expect(await tags('', who)).toEqual([]);
    expect(await tags('', writer)).toEqual([
      'hidden-asset',
      'hidden-project',
      'hidden-property',
      'hidden-task',
    ]);
  });

  it('inherits visibility from a task-owned ready asset link', async () => {
    const task = await makeTask({ teamOverride: true });
    const link = await makeAsset('ready', {
      projectId: null,
      taskId: task.id,
      tags: ['owned-link'],
    });
    expect(await tags()).toEqual([]);
    await db.update(tasks).set({ teamOverride: false }).where(eq(tasks.id, task.id));
    expect(await tags()).toEqual(['owned-link']);
    await db.update(projectAssets).set({ teamOverride: true }).where(eq(projectAssets.id, link.id));
    expect(await tags()).toEqual([]);
  });

  it('applies escaped prefix, sorting and cap after the source union', async () => {
    await makeTask({ tags: ['literal%tag', 'literal_tag', 'literal\\tag', 'literalx'] });
    for (const prefix of ['literal%', 'literal_', 'literal\\'])
      expect(await tags(prefix)).toEqual([`${prefix}tag`]);
    await db.insert(properties).values({
      projectId,
      key: 'many',
      value: 'value',
      tags: ['z-property'],
      createdBy: writer.id,
    });
    for (let start = 0; start < SUGGESTIONS_MAX + 5; start += 20)
      await makeAsset('ready', {
        tags: Array.from(
          { length: Math.min(20, SUGGESTIONS_MAX + 5 - start) },
          (_, i) => `a-${String(start + i).padStart(3, '0')}`,
        ),
      });
    const all = await tags();
    expect(all).toHaveLength(SUGGESTIONS_MAX);
    expect(all.every((tag) => tag.startsWith('a-'))).toBe(true);
    expect(await tags('z-')).toEqual(['z-property']);
  });

  it('reflects task tag edits and deletion on the next suggestion request', async () => {
    const task = await makeTask({ tags: ['before'] });
    expect(await tags()).toEqual(['before']);
    const update = await apiRequest(app, `/tasks/${task.id}`, {
      token: writer.token,
      method: 'PATCH',
      data: { tags: ['after'] },
    });
    expect(update.status).toBe(200);
    expect(await tags()).toEqual(['after']);
    const remove = await apiRequest(app, `/tasks/${task.id}`, {
      token: writer.token,
      method: 'DELETE',
    });
    expect(remove.status).toBe(204);
    expect(await tags()).toEqual([]);
  });
});

describe('project-scoped tag vocabulary', () => {
  let otherProject: string;
  let childProject: string;
  beforeEach(async () => {
    const rows = await db
      .insert(projects)
      .values([{ name: 'Other' }, { name: 'Child', parentId: projectId }])
      .returning();
    otherProject = rows[0]!.id;
    childProject = rows[1]!.id;
    await seedProjectAccess(otherProject, [writer]);
    await seedProjectAccess(childProject, [writer]);
  });
  const here = () => ({ projectId });

  it('keeps tags of tasks, properties and assets inside their own project', async () => {
    await makeTask({ tags: ['mine-task'] });
    await makeTask({ projectId: otherProject, tags: ['other-task'] });
    await db.insert(properties).values([
      { projectId, key: 'a', value: 'v', tags: ['mine-prop'], createdBy: writer.id },
      { projectId: otherProject, key: 'b', value: 'v', tags: ['other-prop'], createdBy: writer.id },
    ]);
    await makeAsset('ready', { tags: ['mine-asset'] });
    await makeAsset('ready', { projectId: otherProject, tags: ['other-asset'] });
    expect(await tags('', writer, here())).toEqual(['mine-asset', 'mine-prop', 'mine-task']);
    expect(await tags('', writer, { projectId: otherProject })).toEqual([
      'other-asset',
      'other-prop',
      'other-task',
    ]);
    expect(await tags('', writer)).toHaveLength(6);
  });

  it('shares identical tag names across projects without leaking either side', async () => {
    await makeTask({ tags: ['same'] });
    await makeTask({ projectId: otherProject, tags: ['same', 'only-other'] });
    expect(await tags('', writer, here())).toEqual(['same']);
  });

  it('adds child projects only when asked', async () => {
    await makeTask({ projectId: childProject, tags: ['child-task'] });
    await makeAsset('ready', { projectId: childProject, tags: ['child-asset'] });
    expect(await tags('', writer, here())).toEqual([]);
    expect(await tags('', writer, { ...here(), includeChildren: 'true' })).toEqual([
      'child-asset',
      'child-task',
    ]);
  });

  it('scopes task-owned assets to the task project and follows moved tasks', async () => {
    const task = await makeTask({ projectId: otherProject });
    await makeAsset('ready', { projectId: null, taskId: task.id, tags: ['owned'] });
    expect(await tags('', writer, here())).toEqual([]);
    expect(await tags('', writer, { projectId: otherProject })).toEqual(['owned']);
    await db.update(tasks).set({ projectId }).where(eq(tasks.id, task.id));
    expect(await tags('', writer, here())).toEqual(['owned']);
    expect(await tags('', writer, { projectId: otherProject })).toEqual([]);
  });

  it('follows a moved property', async () => {
    const [property] = await db
      .insert(properties)
      .values({ projectId, key: 'k', value: 'v', tags: ['moving'], createdBy: writer.id })
      .returning();
    const move = await apiRequest(app, `/properties/${property!.id}/move`, {
      token: writer.token,
      method: 'POST',
      data: { projectId: otherProject },
    });
    expect(move.status).toBe(200);
    expect(await tags('', writer, here())).toEqual([]);
    expect(await tags('', writer, { projectId: otherProject })).toEqual(['moving']);
  });

  it('rejects unreadable projects and still hides unreadable items in readable ones', async () => {
    await makeTask({ projectId: hiddenProject, tags: ['secret'] });
    await makeTask({ tags: ['override'], teamOverride: true });
    expect((await tagResponse({ projectId: hiddenProject }, reader)).status).toBe(404);
    expect(await tags('', reader, here())).toEqual([]);
    expect(await tags('', writer, { projectId: hiddenProject })).toEqual(['secret']);
  });
});
