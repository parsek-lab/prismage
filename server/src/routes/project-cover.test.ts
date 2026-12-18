import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectDetailSchema, projectsSchema } from 'shared';

vi.mock('../lib/files', async (original) => ({
  ...(await original<typeof import('../lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { assets, auditLog, projectAssets, projects } from '../db/schema';
import { fileStore } from '../lib/files';
import { seedProjectAccess } from '../test/project-access';
import { apiRequest, createActor } from '../test/http';
import { assertEmptyDb, resetDb } from '../test/db';

const db = getDb();
const app = createApp();
type Actor = { id: string; token: string };
let actors: Record<'M' | 'W' | 'G' | 'X', Actor>; // manager, other team member, team guest, outsider
let projectId: string;
let otherProjectId: string;

const actor = (isAdmin: boolean): Promise<Actor> => createActor({ isAdmin });
const request = (path: string, who: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data });
async function makeLink(
  opts: {
    contentType?: string | null;
    status?: 'ready' | 'pending';
    kind?: 'file' | 'link';
    parent?: string;
  } = {},
) {
  const kind = opts.kind ?? 'file';
  const [asset] = await db
    .insert(assets)
    .values({
      kind,
      status: kind === 'link' ? 'ready' : (opts.status ?? 'ready'),
      name: `cover-${randomUUID()}.png`,
      ...(kind === 'file'
        ? {
            blobPathname: `assets/${randomUUID()}/cover.png`,
            contentType: opts.contentType ?? 'image/png',
            sizeBytes: 10,
          }
        : { url: 'https://example.com/x.png' }),
      uploadedBy: actors.M.id,
    })
    .returning();
  if (!asset) throw new Error('Missing asset');
  const [link] = await db
    .insert(projectAssets)
    .values({
      projectId: opts.parent ?? projectId,
      assetId: asset.id,
      createdBy: actors.M.id,
    })
    .returning();
  if (!link) throw new Error('Missing link');
  return { asset, link };
}
const setCover = (linkId: string | null, who = actors.M, id = projectId) =>
  request(`/projects/${id}`, who, 'PATCH', { coverLinkId: linkId });
async function cover(id = projectId) {
  const [row] = await db.select().from(projects).where(eq(projects.id, id));
  return row?.coverLinkId ?? null;
}

beforeAll(async () => {
  await assertEmptyDb();
});
beforeEach(async () => {
  vi.mocked(fileStore.del).mockResolvedValue(undefined);
  actors = {
    M: await actor(false),
    W: await actor(false),
    G: await actor(false),
    X: await actor(false),
  };
  const [project, other] = await db
    .insert(projects)
    .values([{ name: 'Cover project', status: 'active' }, { name: 'Other cover project' }])
    .returning();
  if (!project || !other) throw new Error('Missing projects');
  projectId = project.id;
  otherProjectId = other.id;
  for (const parent of [projectId, otherProjectId])
    await seedProjectAccess(parent, [actors.M, actors.W, { ...actors.G, level: 'read' }]);
});
afterEach(async () => {
  vi.clearAllMocks();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

describe('project cover', () => {
  it('sets, exposes and clears a valid cover, and audits the field', async () => {
    const { asset, link } = await makeLink({ contentType: 'image/webp' });
    const response = await setCover(link.id);
    expect(response.status).toBe(200);
    expect(projectDetailSchema.parse(await response.json()).cover).toEqual({
      linkId: link.id,
      assetId: asset.id,
    });
    const audits = await db.select().from(auditLog);
    expect(JSON.stringify(audits.at(-1))).toContain('coverLinkId');
    const cleared = await setCover(null);
    expect(projectDetailSchema.parse(await cleared.json()).cover).toBeNull();
  });

  it.each([
    ['another project link', { parent: 'other' as const }],
    ['a non-image file', { contentType: 'application/pdf' }],
    ['a pending asset', { status: 'pending' as const }],
    ['an external link asset', { kind: 'link' as const }],
  ])('rejects %s with INVALID_COVER', async (_name, opts) => {
    const { parent, ...rest } = opts as { parent?: 'other' };
    const { link } = await makeLink({ ...rest, ...(parent ? { parent: otherProjectId } : {}) });
    const response = await setCover(link.id);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_COVER' } });
    expect(await cover()).toBeNull();
  });

  it('accepts an SVG image as cover', async () => {
    const { link } = await makeLink({ contentType: 'image/svg+xml' });
    expect((await setCover(link.id)).status).toBe(200);
  });

  it('rejects an unknown link id', async () => {
    expect((await setCover(randomUUID())).status).toBe(400);
  });

  it('allows project writers to edit covers, forbids readers and hides unreadable projects', async () => {
    const { link } = await makeLink();
    expect((await setCover(link.id, actors.W)).status).toBe(200);
    expect((await setCover(link.id, actors.G)).status).toBe(403);
    expect((await setCover(link.id, actors.X)).status).toBe(404);
    expect(await cover()).toBe(link.id);
  });

  it('rejects the removed link visibility input without clearing the cover', async () => {
    const { link } = await makeLink();
    await setCover(link.id);
    const response = await request(`/project-assets/${link.id}`, actors.M, 'PATCH', {
      visibility: 'private',
    });
    expect(response.status).toBe(400);
    expect(await cover()).toBe(link.id);
  });

  it('keeps the cover: a project link can no longer be unlinked', async () => {
    const { link } = await makeLink();
    await setCover(link.id);
    expect((await request(`/project-assets/${link.id}`, actors.M, 'DELETE')).status).toBe(409);
    expect(await cover()).toBe(link.id);
  });

  it('clears the cover when the asset is deleted', async () => {
    const { asset, link } = await makeLink();
    await setCover(link.id);
    expect((await request(`/assets/${asset.id}`, actors.M, 'DELETE')).status).toBe(204);
    expect(await cover()).toBeNull();
  });

  it('exposes the cover in list and detail to members and guests who can read the project', async () => {
    const { asset, link } = await makeLink();
    await setCover(link.id);
    for (const who of [actors.M, actors.W, actors.G]) {
      const list = projectsSchema.parse(
        await (await request('/projects?status=active', who)).json(),
      );
      expect(list.items.map((item) => item.cover)).toEqual([
        { linkId: link.id, assetId: asset.id },
      ]);
      const detail = projectDetailSchema.parse(
        await (await request(`/projects/${projectId}`, who)).json(),
      );
      expect(detail.cover?.assetId).toBe(asset.id);
    }
  });
});
