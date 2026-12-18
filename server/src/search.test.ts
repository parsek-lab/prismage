import { readdirSync, readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AUDIT_ACTIONS,
  auditResponseSchema,
  searchResponseSchema,
  type Me,
  type SearchResult,
} from 'shared';

import { createApp } from './app';
import { getDb, getSql } from './db/client';
import {
  assets,
  auditLog,
  projectTeams,
  teamMembers,
  notes,
  projectAssets,
  projects,
  properties,
  tasks,
} from './db/schema';
import { audit } from './lib/audit';
import { seedProjectAccess, seedTeam } from './test/project-access';
import { apiRequest, createActor } from './test/http';
import { assertEmptyDb, resetDb } from './test/db';

type Actor = { id: string; token: string; me: Me };
const db = getDb();
const app = createApp();
let actors: Record<'A' | 'M1' | 'M2' | 'M3' | 'G1' | 'G2', Actor>;
let p1: string;
let p2: string;

const actor = (isAdmin: boolean): Promise<Actor> => createActor({ isAdmin });
const get = (path: string, who?: Actor) => apiRequest(app, path, { token: who?.token });
async function find(q: string, who: Actor): Promise<SearchResult[]> {
  const response = await get(`/search?${new URLSearchParams({ q })}`, who);
  expect(response.status).toBe(200);
  return searchResponseSchema.parse(await response.json()).items;
}
const ids = (items: SearchResult[]) => items.map((item) => item.id);

async function item(
  table: typeof properties | typeof notes | typeof tasks,
  projectId: string,
  creator: Actor,
  visibility: 'team' | 'private',
  text: string,
) {
  const base = { projectId, createdBy: creator.id };
  const [row] =
    table === properties
      ? await db
          .insert(properties)
          .values({ ...base, key: text, value: `value of ${text}` })
          .returning()
      : table === notes
        ? await db
            .insert(notes)
            .values({ ...base, body: text, teamOverride: visibility === 'private' })
            .returning()
        : await db
            .insert(tasks)
            .values({ ...base, title: text })
            .returning();
  if (!row) throw new Error('Missing fixture item');
  return row.id;
}
async function asset(uploader: Actor, name: string, links: [string, 'team' | 'private'][]) {
  const [row] = await db
    .insert(assets)
    .values({
      kind: 'link',
      status: 'ready',
      name,
      url: 'https://example.invalid/x',
      uploadedBy: uploader.id,
    })
    .returning();
  if (!row) throw new Error('Missing fixture asset');
  for (const [projectId] of links)
    await db.insert(projectAssets).values({ projectId, assetId: row.id, createdBy: uploader.id });
  return row.id;
}
async function project(name: string, audience: Actor[], description?: string) {
  const [row] = await db
    .insert(projects)
    .values({ name, description: description ?? null })
    .returning();
  if (!row) throw new Error('Missing fixture project');
  await seedProjectAccess(row.id, [actors.A, ...audience]);
  return row.id;
}

beforeAll(async () => {
  await assertEmptyDb();
});

beforeEach(async () => {
  actors = {
    A: await actor(true),
    M1: await actor(false),
    M2: await actor(false),
    M3: await actor(false),
    G1: await actor(false),
    G2: await actor(false),
  };
  p1 = await project('Zebra project', [actors.M1, actors.M2, actors.G1]);
  p2 = await project('Zebra elsewhere', [actors.M3, actors.G2]);
});

afterEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await getSql().end();
});

describe('search authorization', () => {
  it('returns exactly the readable items per actor and never private values', async () => {
    const { A, M1, M2, M3 } = actors;
    const teamProp = await item(properties, p1, M1, 'team', 'zebra-key');
    const publicProp = await item(properties, p1, M1, 'team', 'zebra-prop-key');
    const teamNote = await item(notes, p1, M1, 'team', 'zebra team note');
    const privNote = await item(notes, p1, M1, 'private', 'zebra private note');
    const teamTask = await item(tasks, p1, M1, 'team', 'zebra team task');
    const privTask = await item(tasks, p1, M1, 'private', 'zebra private task');
    const teamAsset = await asset(M1, 'zebra team asset', [[p1, 'team']]);
    const privAsset = await asset(M1, 'zebra private asset', [[p1, 'private']]);
    // Uploader without any link, and a link only in a project most actors cannot read.
    await asset(M1, 'zebra unlinked asset', []);
    const foreignAsset = await asset(M1, 'zebra foreign asset', [[p2, 'team']]);
    const otherNote = await item(notes, p2, M3, 'team', 'zebra other note');

    const team = [p1, teamProp, publicProp, teamNote, teamTask, teamAsset, privTask, privAsset];
    const expected: Record<keyof typeof actors, string[]> = {
      A: [...team, p2, otherNote, foreignAsset],
      M1: [...team, privNote],
      M2: team,
      M3: [p2, otherNote, foreignAsset],
      G1: team,
      G2: [p2, otherNote, foreignAsset],
    };
    for (const [name, want] of Object.entries(expected)) {
      const got = await find('zebra', actors[name as keyof typeof actors]);
      expect(ids(got).sort(), name).toEqual([...want].sort());
      expect(got.map((hit) => hit.type)).not.toContain('client');
    }
    // A private value is never matched or echoed to someone who cannot read the item.
    expect(ids(await find('private', M2)).sort()).toEqual([privTask, privAsset].sort());
    expect(await find('private note', A)).toEqual([]);
    const own = await find('value of zebra-prop-key', M2);
    expect(own).toMatchObject([{ type: 'property', snippet: 'value of zebra-prop-key' }]);
  });

  it('returns each asset once with a readable link project', async () => {
    const { M1, M3 } = actors;
    const id = await asset(M1, 'zebra spec sheet', [
      [p2, 'team'],
      [p1, 'team'],
    ]);
    const forM1 = (await find('spec sheet', M1)).filter((r) => r.type === 'asset');
    expect(forM1).toMatchObject([{ id, projectId: p1 }]);
    // M3 reads only the p2 link.
    expect(await find('spec sheet', M3)).toMatchObject([{ id, projectId: p2 }]);
  });

  it('hides everything after the actor loses access', async () => {
    await item(notes, p1, actors.M1, 'team', 'zebra note');
    await db.delete(teamMembers).where(eq(teamMembers.userId, actors.M2.id));
    expect(await find('zebra', actors.M2)).toEqual([]);
  });
});

describe('search behavior', () => {
  it('ranks exact > prefix > contains, then type, title and id', async () => {
    const { M1 } = actors;
    const audience = [M1];
    const contains = await project('the needle', audience);
    const prefixB = await project('needle b', audience);
    const prefixA = await project('needle a', audience);
    const exactProject = await project('Needle', audience);
    const task = await item(tasks, p1, M1, 'team', 'needle');
    const got = await find('needle', M1);
    expect(ids(got)).toEqual([exactProject, task, prefixA, prefixB, contains]);
    expect(got.map((r) => r.type)).toEqual(['project', 'task', 'project', 'project', 'project']);
  });

  it('matches wildcards literally and caps results at 50', async () => {
    const { M1 } = actors;
    await project('100% done', [M1]);
    await project('1000 done', [M1]);
    await project('a_c', [M1]);
    await project('abc', [M1]);
    expect((await find('100%', M1)).map((r) => r.title)).toEqual(['100% done']);
    expect((await find('a_c', M1)).map((r) => r.title)).toEqual(['a_c']);
    expect(await find('\\\\', M1)).toEqual([]);
    const bulk = await db
      .insert(projects)
      .values(Array.from({ length: 60 }, (_, i) => ({ name: `bulk ${i}` })))
      .returning();
    const team = await seedTeam([M1]);
    await db
      .insert(projectTeams)
      .values(bulk.map((row) => ({ projectId: row.id, teamId: team, level: 'write' as const })));
    expect(await find('bulk', M1)).toHaveLength(50);
  });

  it('bounds title and snippet and strips markdown', async () => {
    const { M1 } = actors;
    await item(
      notes,
      p1,
      M1,
      'team',
      `# **${'T'.repeat(300)}**\n${'x'.repeat(500)} marker ${'y'.repeat(500)}`,
    );
    const [hit] = await find('marker', M1);
    expect(hit?.title.length).toBeLessThanOrEqual(200);
    expect(hit?.title).not.toContain('*');
    expect(hit?.snippet.length).toBeLessThanOrEqual(160);
    expect(hit?.snippet).toContain('marker');
  });

  it('validates q and requires a session', async () => {
    for (const path of [
      '/search',
      '/search?q=',
      '/search?q=a',
      `/search?q=${'a'.repeat(101)}`,
      '/search?q=ab&x=1',
    ])
      expect((await get(path, actors.M1)).status, path).toBe(400);
    expect((await get('/search?q=ab')).status).toBe(401);
    expect((await get('/search?q=%20a%20', actors.M1)).status).toBe(400);
  });
});

describe('audit endpoint', () => {
  it('is admin only', async () => {
    for (const who of [actors.M1, actors.G1]) expect((await get('/audit', who)).status).toBe(403);
    expect((await get('/audit')).status).toBe(401);
    expect((await get('/audit', actors.A)).status).toBe(200);
  });

  it('filters, orders newest first, caps at 200 and returns rows as stored', async () => {
    const { A, M1 } = actors;
    const base = Date.parse('2026-01-01T00:00:00Z');
    await db.insert(auditLog).values(
      Array.from({ length: 205 }, (_, i) => ({
        actorId: i % 2 ? A.id : M1.id,
        action: i % 2 ? ('project.create' as const) : ('project.update' as const),
        resourceType: 'project',
        resourceId: p1,
        meta: i % 2 ? { fields: ['name'] } : {},
        createdAt: new Date(base + i * 1000),
      })),
    );
    const list = async (query = '') =>
      auditResponseSchema.parse(await (await get(`/audit${query}`, A)).json()).items;
    const all = await list();
    expect(all).toHaveLength(200);
    expect(all[0]?.createdAt).toBe(new Date(base + 204 * 1000).toISOString());
    expect(all.map((r) => r.createdAt)).toEqual([...all.map((r) => r.createdAt)].sort().reverse());
    expect(all[0]).toEqual({
      id: expect.any(String),
      actorId: M1.id,
      action: 'project.update',
      resourceType: 'project',
      resourceId: p1,
      meta: {},
      createdAt: expect.any(String),
    });
    expect((await list(`?actorId=${M1.id}`)).every((r) => r.actorId === M1.id)).toBe(true);
    expect((await list('?action=project.create')).every((r) => r.action === 'project.create')).toBe(
      true,
    );
    const from = new Date(base + 10_000).toISOString();
    const to = new Date(base + 12_000).toISOString();
    expect((await list(`?${new URLSearchParams({ from, to })}`)).map((r) => r.createdAt)).toEqual([
      new Date(base + 12_000).toISOString(),
      new Date(base + 11_000).toISOString(),
      from,
    ]);
    for (const bad of ['?actorId=x', '?action=nope', '?from=yesterday', '?x=1'])
      expect((await get(`/audit${bad}`, A)).status, bad).toBe(400);
  });

  it('rejects meta carrying anything but ids and field names', async () => {
    const event = {
      actorId: null,
      action: 'settings.update' as const,
      resourceType: 'settings',
      resourceId: null,
    };
    await db.transaction(async (tx) => {
      for (const meta of [
        { title: 'Private note' },
        { fields: ['has space'] },
        { ids: ['not-a-uuid'] },
      ])
        await expect(audit(tx, { ...event, meta } as never)).rejects.toThrow();
    });
  });

  it('has a test that writes every action in the enum', () => {
    const sources = readdirSync(new URL('.', import.meta.url), {
      recursive: true,
      encoding: 'utf8',
    })
      .filter((file) => file.endsWith('.test.ts') && !file.endsWith('search.test.ts'))
      .map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'))
      .join('\n');
    expect(AUDIT_ACTIONS.filter((action) => !sources.includes(`'${action}'`))).toEqual([]);
  });
});
