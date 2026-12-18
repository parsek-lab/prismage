import { randomUUID } from 'node:crypto';
import { asc, count, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPayloadFromClientToken } from '@vercel/blob/client';
import {
  assetDetailSchema,
  assetsSchema,
  DEFAULT_UPLOAD_SETTINGS,
  projectAssetSchema,
  projectAssetsSchema,
  uploadSettingsSchema,
  type Me,
} from 'shared';

vi.mock('../lib/files', async (original) => ({
  ...(await original<typeof import('../lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), put: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
vi.mock('../lib/safe-fetch', () => ({ fetchPublicImage: vi.fn() }));
import { createApp } from '../app';
import { canItem, itemFilter } from '../authz';
import { getDb, getSql } from '../db/client';
import { assets, auditLog, projectAssets, projects, settings, itemTeams } from '../db/schema';
import * as auditModule from '../lib/audit';
import { fetchPublicImage } from '../lib/safe-fetch';
import { contentDisposition, fileStore, sanitizeFilename } from '../lib/files';
import { revokeProjectAccess, seedProjectAccess } from '../test/project-access';
import { apiRequest, createActor, expectError as error } from '../test/http';
import { assertEmptyDb, resetDb } from '../test/db';

const db = getDb();
const app = createApp();
type Actor = { id: string; token: string; me: Me };
let actors: Record<'A' | 'M1' | 'M2' | 'M3' | 'G1' | 'G2' | 'D', Actor>;
let projectId: string;
let otherProjectId: string;
const actor = (isAdmin: boolean, disabled = false): Promise<Actor> =>
  createActor({ isAdmin, status: disabled ? 'disabled' : 'active' });
const request = (
  path: string,
  who?: Actor,
  method = 'GET',
  data?: unknown,
  headers: Record<string, string> = {},
) => apiRequest(app, path, { method, token: who?.token, data, headers });
let extraAccess: { id: string; level?: 'read' | 'write' }[] = [];
/** Replaces the access granted on top of the baseline fixtures. */
async function setExtraAccess(people: { id: string; level?: 'read' | 'write' }[]) {
  for (const person of extraAccess) await revokeProjectAccess(projectId, person.id);
  await seedProjectAccess(projectId, people);
  extraAccess = people;
}
async function makeLink(who = actors.M1, parent = projectId) {
  const [asset] = await db
    .insert(assets)
    .values({
      kind: 'link',
      status: 'ready',
      name: `Link ${randomUUID()}`,
      url: 'https://example.com/document',
      uploadedBy: who.id,
    })
    .returning();
  if (!asset) throw new Error('Missing asset');
  const [link] = await db
    .insert(projectAssets)
    .values({ projectId: parent, assetId: asset.id, createdBy: who.id })
    .returning();
  if (!link) throw new Error('Missing link');
  return { asset, link };
}
async function tokenEvent(
  pathname: string,
  who = actors.M1,
  parent = projectId,
  name = 'report.pdf',
) {
  return request('/assets/upload-token', who, 'POST', {
    type: 'blob.generate-client-token',
    payload: {
      pathname,
      multipart: false,
      clientPayload: JSON.stringify({ projectId: parent, name }),
    },
  });
}
async function pending(who = actors.M1, name = 'report.pdf', parent = projectId) {
  const response = await request(`/projects/${parent}/assets/pathname`, who, 'POST', { name });
  expect(response.status).toBe(200);
  const { pathname } = (await response.json()) as { pathname: string };
  const id = pathname.split('/')[1]!;
  const issued = await tokenEvent(pathname, who, parent, name);
  expect(issued.status).toBe(200);
  vi.mocked(fileStore.head).mockResolvedValue({
    pathname,
    size: 120,
    contentType: 'application/pdf',
  });
  return { id, pathname, issued };
}
async function readyFile(size = 120, type = 'application/pdf', name = 'report.pdf') {
  const upload = await pending(actors.M1, name);
  vi.mocked(fileStore.head).mockResolvedValue({
    pathname: upload.pathname,
    size,
    contentType: type,
  });
  const response = await request(`/assets/${upload.id}/complete`, actors.M1, 'POST', { projectId });
  expect(response.status).toBe(200);
  return projectAssetSchema.parse(await response.json());
}

beforeAll(async () => {
  await assertEmptyDb();
});
beforeEach(async () => {
  vi.stubEnv('APP_URL', 'http://localhost:5182');
  // A syntactically valid local-only signing key; never contacts Blob.
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'vercel_blob_rw_teststore_localtestsecret');
  vi.mocked(fileStore.del).mockResolvedValue(undefined);
  vi.mocked(fileStore.put).mockResolvedValue(undefined);
  vi.mocked(fileStore.signGet).mockResolvedValue('https://blob.example.invalid/file?signed=test');
  vi.mocked(fileStore.get).mockImplementation(
    async () =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('file contents'));
          controller.close();
        },
      }),
  );
  actors = {
    A: await actor(true),
    M1: await actor(false),
    M2: await actor(false),
    M3: await actor(false),
    G1: await actor(false),
    G2: await actor(false),
    D: await actor(true, true),
  };
  const [project, otherProject] = await db
    .insert(projects)
    .values([{ name: 'Assets project' }, { name: 'Other project' }])
    .returning();
  if (!project || !otherProject) throw new Error('Missing projects');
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
  await db
    .update(settings)
    .set({ value: DEFAULT_UPLOAD_SETTINGS })
    .where(eq(settings.key, 'upload'));
  vi.clearAllMocks();
});
afterAll(async () => {
  await getSql().end();
});

describe('public asset_link permissions', () => {
  it('matches project read/write for all links, including SQL aliases and counts', async () => {
    const all = [await makeLink(), await makeLink(actors.M2), await makeLink(actors.M3)];
    for (const key of ['A', 'M1', 'M2', 'G1', 'M3', 'D'] as const) {
      const who = actors[key];
      const readable = ['A', 'M1', 'M2', 'G1'].includes(key);
      const table = alias(projectAssets, 'asset_suggestion');
      const listed = await db
        .select({ id: table.id })
        .from(table)
        .where(itemFilter(who.me, 'asset_link', table))
        .orderBy(asc(table.id));
      expect(listed.map((row) => row.id).sort()).toEqual(
        readable ? all.map((row) => row.link.id).sort() : [],
      );
      const [total] = await db
        .select({ value: count() })
        .from(table)
        .where(itemFilter(who.me, 'asset_link', table));
      expect(total?.value).toBe(readable ? all.length : 0);
      for (const row of all) {
        expect(await canItem(who.me, 'asset_link', row.link.id, 'read')).toBe(readable);
        expect(await canItem(who.me, 'asset_link', row.link.id, 'write')).toBe(
          ['A', 'M1', 'M2'].includes(key),
        );
      }
    }
  });
  it('requires parent access and preserves uploader-only access after unlink', async () => {
    const own = await makeLink(actors.M3);
    expect(await canItem(actors.M3.me, 'asset_link', own.link.id, 'read')).toBe(false);
    expect((await request(`/assets/${own.asset.id}`, actors.M3)).status).toBe(200);
    await setExtraAccess([
      { ...actors.M3, level: 'read' },
      { ...actors.G2, level: 'read' },
    ]);
    expect(await canItem(actors.G2.me, 'asset_link', own.link.id, 'read')).toBe(true);
    expect(await canItem(actors.G2.me, 'asset_link', own.link.id, 'write')).toBe(false);
    await setExtraAccess([]);
    await error(await request(`/assets/${own.asset.id}`, actors.G2), 404, 'NOT_FOUND');
    expect((await request(`/assets/${own.asset.id}`, actors.M3)).status).toBe(200);
  });
  it('creation needs project write, project unlink is retired; visibility and shares are no longer supported', async () => {
    const input = { kind: 'link', name: 'Document', url: 'https://example.com' };
    await error(
      await request(`/projects/${projectId}/assets`, actors.G1, 'POST', input),
      403,
      'FORBIDDEN',
    );
    await setExtraAccess([{ ...actors.G1, level: 'write' }]);
    const response = await request(`/projects/${projectId}/assets`, actors.G1, 'POST', input);
    expect(response.status).toBe(201);
    const row = projectAssetSchema.parse(await response.json());
    expect(row).not.toHaveProperty('visibility');
    await error(
      await request(`/project-assets/${row.id}`, actors.G1, 'PATCH', { visibility: 'private' }),
      400,
      'VALIDATION_ERROR',
    );
    // Removing a project link would leave the stored asset outside its owning project: retired.
    await error(await request(`/project-assets/${row.id}`, actors.M2, 'DELETE'), 409, 'CONFLICT');
    expect((await request(`/assets/${row.asset.id}`, actors.G1)).status).toBe(200);
    expect((await request(`/assets/${row.asset.id}`, actors.M2)).status).toBe(200);
    expect(
      await db.select().from(auditLog).where(eq(auditLog.action, 'asset.unlink')),
    ).toHaveLength(0);
  });
});

describe('project asset tags', () => {
  const tagsOf = async (who: Actor, parent = projectId, query = '') =>
    projectAssetsSchema.parse(
      await (await request(`/projects/${parent}/assets${query}`, who)).json(),
    ).items;
  it('defaults to no tags, normalizes on write and filters the project list', async () => {
    const one = await makeLink();
    const two = await makeLink();
    expect((await tagsOf(actors.M1)).map((row) => row.tags)).toEqual([[], []]);
    const response = await request(`/project-assets/${one.link.id}`, actors.M1, 'PATCH', {
      tags: [' Prod ', 'API', 'prod'],
    });
    expect(response.status).toBe(200);
    expect(projectAssetSchema.parse(await response.json()).tags).toEqual(['prod', 'api']);
    expect(
      (await request(`/project-assets/${two.link.id}`, actors.M2, 'PATCH', { tags: ['dev'] }))
        .status,
    ).toBe(200);
    expect((await tagsOf(actors.G1, projectId, '?tag=PROD')).map((row) => row.id)).toEqual([
      one.link.id,
    ]);
    expect(await tagsOf(actors.G1, projectId, '?tag=none')).toEqual([]);
    expect(
      (await request(`/project-assets/${one.link.id}`, actors.M1, 'PATCH', { tags: [] })).status,
    ).toBe(200);
    expect((await tagsOf(actors.M1, projectId, '?tag=prod')).length).toBe(0);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'asset.update'));
    expect(audits.map((row) => [row.resourceType, row.meta])).toEqual([
      ['asset_link', { fields: ['tags'] }],
      ['asset_link', { fields: ['tags'] }],
      ['asset_link', { fields: ['tags'] }],
    ]);
  });
  it('keeps tags on the link: the same asset in two projects has separate tags', async () => {
    const first = await makeLink();
    const second = await db
      .insert(projectAssets)
      .values({ projectId: otherProjectId, assetId: first.asset.id, createdBy: actors.M3.id })
      .returning();
    await request(`/project-assets/${first.link.id}`, actors.M1, 'PATCH', { tags: ['a'] });
    expect((await tagsOf(actors.M3, otherProjectId))[0]?.tags).toEqual([]);
    expect(second[0]?.tags).toEqual([]);
  });
  it('needs project write, hides unreadable links and validates input', async () => {
    const { link } = await makeLink();
    const patch = (who: Actor, data: unknown, id = link.id) =>
      request(`/project-assets/${id}`, who, 'PATCH', data);
    await error(await patch(actors.G1, { tags: ['a'] }), 403, 'FORBIDDEN');
    await error(await patch(actors.M3, { tags: ['a'] }), 404, 'NOT_FOUND');
    await error(
      await request(`/project-assets/${link.id}`, undefined, 'PATCH', {}),
      401,
      'UNAUTHENTICATED',
    );
    for (const data of [
      {},
      { tags: 'a' },
      { tags: ['  '] },
      { tags: ['t'.repeat(51)] },
      { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) },
      { tags: ['a'], name: 'x' },
    ])
      await error(await patch(actors.M1, data), 400, 'VALIDATION_ERROR');
    await error(await patch(actors.M1, { tags: ['a'] }, randomUUID()), 404, 'NOT_FOUND');
    await error(
      await request(`/projects/${projectId}/assets?tag=`, actors.M1),
      400,
      'VALIDATION_ERROR',
    );
    expect(
      (await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)))[0]?.tags,
    ).toEqual([]);
  });
  it('rolls the tags back when the audit write fails', async () => {
    const { link } = await makeLink();
    vi.spyOn(auditModule, 'audit').mockRejectedValue(new Error('audit unavailable'));
    await error(
      await request(`/project-assets/${link.id}`, actors.M1, 'PATCH', { tags: ['a'] }),
      500,
      'INTERNAL_ERROR',
    );
    expect(
      (await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)))[0]?.tags,
    ).toEqual([]);
  });
});

describe('use an external image link as the project cover', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const useAsCover = (id: string, who = actors.M1) =>
    request(`/project-assets/${id}/use-as-cover`, who, 'POST');
  const imageLink = async () => {
    const made = await makeLink();
    await db
      .update(assets)
      .set({ name: 'Hero shot', url: 'https://images.example.com/hero.png?token=secret' })
      .where(eq(assets.id, made.asset.id));
    return made;
  };
  beforeEach(() => {
    vi.mocked(fetchPublicImage).mockResolvedValue({ bytes: png, contentType: 'image/png' });
  });
  const cover = async () =>
    (await db.select().from(projects).where(eq(projects.id, projectId)))[0]?.coverLinkId;

  it('stores the image as a file asset of the project, sets the cover and keeps the link', async () => {
    const { link, asset } = await imageLink();
    const response = await useAsCover(link.id);
    expect(response.status).toBe(200);
    const project = (await response.json()) as { cover: { linkId: string; assetId: string } };
    expect(project.cover.linkId).not.toBe(link.id);
    expect(await cover()).toBe(project.cover.linkId);
    expect(fetchPublicImage).toHaveBeenCalledWith(
      'https://images.example.com/hero.png?token=secret',
      {
        maxBytes:
          DEFAULT_UPLOAD_SETTINGS.maxBytes > 10 * 1024 * 1024
            ? 10 * 1024 * 1024
            : DEFAULT_UPLOAD_SETTINGS.maxBytes,
      },
    );
    const [created] = await db.select().from(assets).where(eq(assets.id, project.cover.assetId));
    expect(created).toMatchObject({
      kind: 'file',
      status: 'ready',
      name: 'Hero shot.png',
      contentType: 'image/png',
      sizeBytes: png.length,
      uploadedBy: actors.M1.id,
      url: null,
    });
    expect(created?.blobPathname).toBe(`assets/${created?.id}/Hero shot.png`);
    expect(fileStore.put).toHaveBeenCalledWith(created?.blobPathname, png, 'image/png');
    // The original link and asset stay.
    expect(await db.select().from(projectAssets).where(eq(projectAssets.id, link.id))).toHaveLength(
      1,
    );
    expect((await db.select().from(assets).where(eq(assets.id, asset.id)))[0]?.kind).toBe('link');
    const actions = (await db.select().from(auditLog)).map((row) => row.action).sort();
    expect(actions).toEqual(['asset.link', 'asset.upload', 'project.update']);
  });

  it('limits the download to the smaller of the upload setting and 10 MB', async () => {
    const { link } = await imageLink();
    await db
      .update(settings)
      .set({ value: { ...DEFAULT_UPLOAD_SETTINGS, maxBytes: 2048 } })
      .where(eq(settings.key, 'upload'));
    expect((await useAsCover(link.id)).status).toBe(200);
    expect(vi.mocked(fetchPublicImage).mock.calls[0]?.[1]).toEqual({ maxBytes: 2048 });
  });

  it('needs project write: readers get 403, outsiders 404, and nothing is fetched', async () => {
    const { link } = await imageLink();
    await error(await useAsCover(link.id, actors.G1), 403, 'FORBIDDEN');
    await error(await useAsCover(link.id, actors.M3), 404, 'NOT_FOUND');
    await error(
      await request(`/project-assets/${link.id}/use-as-cover`, undefined, 'POST'),
      401,
      'UNAUTHENTICATED',
    );
    await error(await useAsCover(randomUUID()), 404, 'NOT_FOUND');
    expect(fetchPublicImage).not.toHaveBeenCalled();
    expect(fileStore.put).not.toHaveBeenCalled();
    expect(await cover()).toBeNull();
  });

  it('refuses file assets', async () => {
    const file = await readyFile(120, 'image/png', 'photo.png');
    await error(await useAsCover(file.id), 400, 'INVALID_COVER');
    expect(fetchPublicImage).not.toHaveBeenCalled();
  });

  it('answers a generic 400 for every download failure and stores nothing', async () => {
    const { link } = await imageLink();
    vi.mocked(fetchPublicImage).mockRejectedValue(new Error('10.0.0.5 refused the connection'));
    const response = await useAsCover(link.id);
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ error: { code: 'INVALID_COVER' } });
    expect(text).not.toContain('10.0.0.5');
    expect(fileStore.put).not.toHaveBeenCalled();
    expect(await db.select().from(assets).where(eq(assets.kind, 'file'))).toEqual([]);
    expect(await cover()).toBeNull();
  });

  it('refuses a type the upload settings do not allow', async () => {
    const { link } = await imageLink();
    await db
      .update(settings)
      .set({ value: { ...DEFAULT_UPLOAD_SETTINGS, allowedTypes: ['application/pdf'] } })
      .where(eq(settings.key, 'upload'));
    await error(await useAsCover(link.id), 400, 'INVALID_COVER');
    expect(fileStore.put).not.toHaveBeenCalled();
  });

  it('answers 503 without a Blob token and never fetches', async () => {
    const { link } = await imageLink();
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
    await error(await useAsCover(link.id), 503, 'STORAGE_NOT_CONFIGURED');
    expect(fetchPublicImage).not.toHaveBeenCalled();
  });

  it('deletes the uploaded blob and leaves no rows when the transaction fails', async () => {
    const { link } = await imageLink();
    vi.spyOn(auditModule, 'audit').mockRejectedValue(new Error('audit unavailable'));
    await error(await useAsCover(link.id), 500, 'INTERNAL_ERROR');
    const pathname = vi.mocked(fileStore.put).mock.calls[0]?.[0];
    expect(pathname).toMatch(/^assets\/[0-9a-f-]{36}\/Hero shot\.png$/);
    expect(fileStore.del).toHaveBeenCalledWith(pathname);
    expect(await db.select().from(assets).where(eq(assets.kind, 'file'))).toEqual([]);
    expect(await cover()).toBeNull();
  });
});

describe('asset API and cleanup', () => {
  it('creates external links without fetching them; linking requires project write and asset read', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const response = await request(`/projects/${projectId}/assets`, actors.M1, 'POST', {
      kind: 'link',
      name: 'Documentation',
      url: 'https://example.com/doc',
    });
    expect(response.status).toBe(201);
    const row = projectAssetSchema.parse(await response.json());
    expect(row.asset).toMatchObject({
      status: 'ready',
      blobPathname: null,
      contentType: null,
      sizeBytes: null,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    await error(
      await request(`/projects/${otherProjectId}/assets`, actors.M1, 'POST', {
        kind: 'existing',
        assetId: row.asset.id,
      }),
      404,
      'NOT_FOUND',
    );
    await error(
      await request(`/projects/${otherProjectId}/assets`, actors.M3, 'POST', {
        kind: 'existing',
        assetId: row.asset.id,
      }),
      404,
      'NOT_FOUND',
    );
    await setExtraAccess([{ ...actors.M3, level: 'read' }]);
    // One owner per asset: another project cannot link it, whatever the caller may read or write.
    for (let attempt = 0; attempt < 2; attempt++)
      await error(
        await request(`/projects/${otherProjectId}/assets`, actors.M3, 'POST', {
          kind: 'existing',
          assetId: row.asset.id,
        }),
        409,
        'CONFLICT',
      );
    const detail = assetDetailSchema.parse(
      await (await request(`/assets/${row.asset.id}`, actors.M1)).json(),
    );
    expect(detail.linkedProjectIds).toEqual([projectId]);
    expect(
      assetsSchema
        .parse(await (await request('/assets?q=Documentation', actors.M2)).json())
        .items.map((asset) => asset.id),
    ).toEqual([row.asset.id]);
    expect(
      (await request(`/assets/${row.asset.id}/download`, actors.M2)).headers.get('Location'),
    ).toBe('https://example.com/doc');
    expect(fileStore.get).not.toHaveBeenCalled();
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'asset.link'));
    expect(audit).toHaveLength(1);
  });
  it('makes linked assets readable to members but hides unlinked assets from non-uploaders', async () => {
    const own = await makeLink();
    expect((await request(`/assets/${own.asset.id}`, actors.A)).status).toBe(200);
    expect(
      assetsSchema
        .parse(await (await request('/assets', actors.M2)).json())
        .items.map((asset) => asset.id),
    ).toEqual([own.asset.id]);
    // A zero-association asset (legacy state: no API leaves one now) is visible to its uploader only.
    await db.delete(projectAssets).where(eq(projectAssets.id, own.link.id));
    await error(await request(`/assets/${own.asset.id}`, actors.M2), 404, 'NOT_FOUND');
    expect((await request(`/assets/${own.asset.id}`, actors.M1)).status).toBe(200);
  });
  it('delete requires read plus uploader/admin; removes every link/share; blob deleted only after commit', async () => {
    const row = await readyFile();
    await error(await request(`/assets/${row.asset.id}`, actors.M2, 'DELETE'), 403, 'FORBIDDEN');
    expect(fileStore.del).not.toHaveBeenCalled();
    const [secondProject] = await db
      .insert(projects)
      .values({ name: 'Second linked project' })
      .returning();
    if (!secondProject) throw new Error('Missing project');
    await seedProjectAccess(secondProject.id, [
      actors.A,
      actors.M1,
      actors.M2,
      { ...actors.G1, level: 'read' },
    ]);
    // Legacy cross-project state, inserted directly: the API no longer creates it.
    const [linked] = await db
      .insert(projectAssets)
      .values({ projectId: secondProject.id, assetId: row.asset.id, createdBy: actors.M1.id })
      .returning();
    if (!linked) throw new Error('Missing link');
    await error(await request(`/assets/${row.asset.id}`, actors.G2, 'DELETE'), 404, 'NOT_FOUND');
    // A rolled-back delete must keep the blob: storage is touched only after the commit.
    vi.spyOn(auditModule, 'audit').mockRejectedValueOnce(new Error('audit unavailable'));
    expect((await request(`/assets/${row.asset.id}`, actors.M1, 'DELETE')).status).toBe(500);
    expect(fileStore.del).not.toHaveBeenCalled();
    expect(await db.select().from(assets).where(eq(assets.id, row.asset.id))).toHaveLength(1);
    expect(await db.select().from(projectAssets).where(eq(projectAssets.id, row.id))).toHaveLength(
      1,
    );
    expect(
      await db.select().from(auditLog).where(eq(auditLog.action, 'asset.delete')),
    ).toHaveLength(0);
    expect((await request(`/assets/${row.asset.id}`, actors.M1, 'DELETE')).status).toBe(204);
    expect(fileStore.del).toHaveBeenCalledTimes(1);
    expect(fileStore.del).toHaveBeenCalledWith(row.asset.blobPathname);
    expect(await db.select().from(assets).where(eq(assets.id, row.asset.id))).toEqual([]);
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.assetId, row.asset.id)),
    ).toEqual([]);
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, row.id))).toEqual([]);
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, linked.id))).toEqual(
      [],
    );
    expect(
      await db.select().from(auditLog).where(eq(auditLog.action, 'asset.delete')),
    ).toHaveLength(1);
    const team = await makeLink();
    expect((await request(`/assets/${team.asset.id}`, actors.A, 'DELETE')).status).toBe(204);
  });
  it('a storage failure after the commit leaves an orphan blob, not a resurrected row', async () => {
    const row = await readyFile();
    vi.mocked(fileStore.del).mockRejectedValueOnce(new Error('store down'));
    expect((await request(`/assets/${row.asset.id}`, actors.M1, 'DELETE')).status).toBe(204);
    expect(fileStore.del).toHaveBeenCalledTimes(1);
    expect(await db.select().from(assets).where(eq(assets.id, row.asset.id))).toEqual([]);
  });
  it('project deletion without a confirmed asset choice refuses and changes nothing', async () => {
    const own = await makeLink(actors.M2);
    await error(await request(`/projects/${projectId}`, actors.A, 'DELETE'), 409, 'CONFLICT');
    expect(await db.select().from(projects).where(eq(projects.id, projectId))).toHaveLength(1);
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.id, own.link.id)),
    ).toHaveLength(1);
    expect((await request(`/assets/${own.asset.id}`, actors.M2)).status).toBe(200);
  });
  it('audit failure rolls back link creation, completion, rename and settings changes', async () => {
    const own = await makeLink();
    const upload = await pending();
    vi.spyOn(auditModule, 'audit').mockRejectedValue(new Error('audit unavailable'));
    await error(
      await request(`/projects/${projectId}/assets`, actors.M1, 'POST', {
        kind: 'link',
        name: 'Rollback',
        url: 'https://example.com',
      }),
      500,
      'INTERNAL_ERROR',
    );
    expect(await db.select().from(assets).where(eq(assets.name, 'Rollback'))).toEqual([]);
    await error(
      await request(`/assets/${upload.id}/complete`, actors.M1, 'POST', { projectId }),
      500,
      'INTERNAL_ERROR',
    );
    expect((await db.select().from(assets).where(eq(assets.id, upload.id)))[0]?.status).toBe(
      'pending',
    );
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.assetId, upload.id)),
    ).toEqual([]);
    await error(
      await request(`/assets/${own.asset.id}`, actors.M1, 'PATCH', { name: 'Renamed' }),
      500,
      'INTERNAL_ERROR',
    );
    expect((await db.select().from(assets).where(eq(assets.id, own.asset.id)))[0]?.name).toBe(
      own.asset.name,
    );
    await error(
      await request('/settings/upload', actors.A, 'PUT', { maxBytes: 10, allowedTypes: [] }),
      500,
      'INTERNAL_ERROR',
    );
    expect(await (await request('/settings/upload', actors.M1)).json()).toEqual(
      DEFAULT_UPLOAD_SETTINGS,
    );
  });
  it('validates routes, input unions, queries and authentication; never needs Blob env for links/settings', async () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
    for (const path of ['/assets', '/settings/upload', `/projects/${projectId}/assets`])
      await error(await request(path), 401, 'UNAUTHENTICATED');
    for (const input of [
      { kind: 'link', name: '', url: 'https://example.com' },
      { kind: 'link', name: 'Bad', url: 'javascript:alert(1)' },
      { kind: 'link', name: 'Bad', url: 'file:///tmp/a' },
      { kind: 'link', name: 'Bad', url: 'https://example.com', extra: true },
      { kind: 'existing', assetId: 'bad' },
    ])
      await error(
        await request(`/projects/${projectId}/assets`, actors.M1, 'POST', input),
        400,
        'VALIDATION_ERROR',
      );
    for (const path of ['/assets/bad', '/assets?q=', '/assets?q=ok&extra=true'])
      await error(await request(path, actors.M1), 400, 'VALIDATION_ERROR');
    expect((await request('/settings/upload', actors.G1)).status).toBe(200);
    expect(
      (
        await request(`/projects/${projectId}/assets`, actors.M1, 'POST', {
          kind: 'link',
          name: 'No Blob',
          url: 'https://example.com',
        })
      ).status,
    ).toBe(201);
  });
});

describe('uploads and downloads with FileStore fake', () => {
  it('issues pathname UUID as ID, scoped type/size limits, no callback, no overwrite and ten-minute expiry', async () => {
    const { id, pathname, issued } = await pending();
    const { clientToken } = (await issued.json()) as { clientToken: string };
    const payload = getPayloadFromClientToken(clientToken);
    expect(payload).toMatchObject({
      pathname,
      allowedContentTypes: DEFAULT_UPLOAD_SETTINGS.allowedTypes,
      maximumSizeInBytes: 104857600,
      allowOverwrite: false,
      addRandomSuffix: false,
    });
    expect(payload.validUntil).toBeLessThanOrEqual(Date.now() + 600_000);
    expect(payload.validUntil).toBeGreaterThan(Date.now());
    expect(payload).not.toHaveProperty('onUploadCompleted');
    expect(await db.select().from(assets).where(eq(assets.id, id))).toMatchObject([
      { id, blobPathname: pathname, status: 'pending' },
    ]);
    expect((await tokenEvent(pathname)).status).toBe(200);
    await error(await tokenEvent(pathname, actors.M2), 409, 'CONFLICT');
    await error(await request(`/assets/${id}`, actors.M1), 404, 'NOT_FOUND');
    await error(await request(`/assets/${id}/download`, actors.M1), 404, 'NOT_FOUND');
    expect(fileStore.get).not.toHaveBeenCalled();
    expect(assetsSchema.parse(await (await request('/assets', actors.M1)).json()).items).toEqual(
      [],
    );
    expect(
      projectAssetsSchema.parse(
        await (await request(`/projects/${projectId}/assets`, actors.M1)).json(),
      ).items,
    ).toEqual([]);
  });
  it('rejects foreign/malformed pathname, callbacks, missing session, CSRF and read-only project access', async () => {
    for (const pathname of [
      'foreign/file.pdf',
      `assets/${randomUUID()}/other.pdf`,
      `assets/${randomUUID()}/../report.pdf`,
      'assets/not-uuid/report.pdf',
    ])
      await error(await tokenEvent(pathname), 400, 'VALIDATION_ERROR');
    await error(
      await request('/assets/upload-token', actors.M1, 'POST', {
        type: 'blob.upload-completed',
        payload: {},
      }),
      400,
      'VALIDATION_ERROR',
    );
    await error(
      await request('/assets/upload-token', undefined, 'POST', {}),
      401,
      'UNAUTHENTICATED',
    );
    await error(
      await request('/assets/upload-token', actors.M1, 'POST', {}, { 'X-Requested-With': '' }),
      403,
      'FORBIDDEN',
    );
    await error(await tokenEvent(`assets/${randomUUID()}/report.pdf`, actors.G1), 403, 'FORBIDDEN');
    await error(
      await request(`/projects/${projectId}/assets/pathname`, actors.G1, 'POST', {
        name: 'report.pdf',
      }),
      403,
      'FORBIDDEN',
    );
    expect(await db.select().from(assets)).toEqual([]);
  });
  it('completion is uploader-only, rechecks write, type and size; rejected completions stay pending', async () => {
    const upload = await pending(actors.M2);
    await error(
      await request(`/assets/${upload.id}/complete`, actors.M1, 'POST', { projectId }),
      404,
      'NOT_FOUND',
    );
    expect(fileStore.head).not.toHaveBeenCalled();
    await revokeProjectAccess(projectId, actors.M2.id);
    await setExtraAccess([{ ...actors.M2, level: 'read' }]);
    await error(
      await request(`/assets/${upload.id}/complete`, actors.M2, 'POST', { projectId }),
      403,
      'FORBIDDEN',
    );
    await setExtraAccess([{ ...actors.M2, level: 'write' }]);
    for (const metadata of [
      { size: 2, contentType: 'text/html' },
      { size: 104857601, contentType: 'application/pdf' },
    ]) {
      vi.mocked(fileStore.head).mockResolvedValue({ pathname: upload.pathname, ...metadata });
      await error(
        await request(`/assets/${upload.id}/complete`, actors.M2, 'POST', { projectId }),
        400,
        'VALIDATION_ERROR',
      );
    }
    expect((await db.select().from(assets).where(eq(assets.id, upload.id)))[0]?.status).toBe(
      'pending',
    );
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.assetId, upload.id)),
    ).toEqual([]);
  });
  it('updated settings constrain token and completion; empty types disable token generation', async () => {
    const upload = await pending();
    await request('/settings/upload', actors.A, 'PUT', {
      maxBytes: 10,
      allowedTypes: ['image/png'],
    });
    const response = await tokenEvent(upload.pathname);
    const { clientToken } = (await response.json()) as { clientToken: string };
    expect(getPayloadFromClientToken(clientToken)).toMatchObject({
      allowedContentTypes: ['image/png'],
      maximumSizeInBytes: 10,
    });
    await error(
      await request(`/assets/${upload.id}/complete`, actors.M1, 'POST', { projectId }),
      400,
      'VALIDATION_ERROR',
    );
    await request('/settings/upload', actors.A, 'PUT', { maxBytes: 10, allowedTypes: [] });
    await error(await tokenEvent(upload.pathname), 400, 'VALIDATION_ERROR');
  });
  it.each(['application/pdf', 'image/png', 'text/markdown', 'application/zip', 'video/mp4'])(
    'completes %s with real store metadata, links atomically, and audits upload/link',
    async (type) => {
      const row = await readyFile(1234, type);
      expect(row.asset).toMatchObject({ contentType: type, sizeBytes: 1234, status: 'ready' });
      expect(row).not.toHaveProperty('visibility');
      expect((await db.select().from(auditLog)).map((event) => event.action).sort()).toEqual([
        'asset.link',
        'asset.upload',
      ]);
      await error(
        await request(`/assets/${row.asset.id}/complete`, actors.M1, 'POST', { projectId }),
        404,
        'NOT_FOUND',
      );
      await error(await tokenEvent(row.asset.blobPathname!), 409, 'CONFLICT');
    },
  );
  it('authorizes before store reads, proxies <=4 MB without Range/ETag and signs >4 MB for 300 seconds', async () => {
    const row = await readyFile(4 * 1024 * 1024);
    await error(await request(`/assets/${row.asset.id}/download`, actors.M3), 404, 'NOT_FOUND');
    expect(fileStore.get).not.toHaveBeenCalled();
    expect(fileStore.signGet).not.toHaveBeenCalled();
    const response = await request(
      `/assets/${row.asset.id}/download`,
      actors.M2,
      'GET',
      undefined,
      { Range: 'bytes=0-1', 'If-None-Match': 'test' },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/pdf');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Disposition')).toContain('inline;');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('ETag')).toBeNull();
    expect(await response.text()).toBe('file contents');
    expect(fileStore.get).toHaveBeenCalledWith(row.asset.blobPathname, { access: 'private' });
    await db
      .update(assets)
      .set({ sizeBytes: 4 * 1024 * 1024 + 1 })
      .where(eq(assets.id, row.asset.id));
    const large = await request(`/assets/${row.asset.id}/download`, actors.M2);
    expect(large.status).toBe(302);
    expect(large.headers.get('Cache-Control')).toBe('no-store');
    expect(large.headers.get('Location')).toBe('https://blob.example.invalid/file?signed=test');
    expect(fileStore.signGet).toHaveBeenCalledWith(row.asset.blobPathname, 300);
    expect(fileStore.get).toHaveBeenCalledTimes(1);
  });
  it('caches only inline images privately and briefly, and keeps signed or other downloads uncached', async () => {
    const image = await readyFile(1234, 'image/png', 'photo.png');
    const response = await request(`/assets/${image.asset.id}/download`, actors.M1);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, max-age=60');
    // Authorized-scope checks do not move into the cache layer.
    await error(await request(`/assets/${image.asset.id}/download`, actors.M3), 404, 'NOT_FOUND');
    await error(await request(`/assets/${image.asset.id}/download`), 401, 'UNAUTHENTICATED');
    expect(fileStore.get).toHaveBeenCalledTimes(1);
    // Above the proxy limit the image is signed like any other file: no cache, short-lived URL.
    await db
      .update(assets)
      .set({ sizeBytes: 4 * 1024 * 1024 + 1 })
      .where(eq(assets.id, image.asset.id));
    const large = await request(`/assets/${image.asset.id}/download`, actors.M1);
    expect(large.status).toBe(302);
    expect(large.headers.get('Cache-Control')).toBe('no-store');
  });
  it('stores the type lowercased and never serves a mixed-case SVG inline', async () => {
    const row = await readyFile(100, 'Image/SVG+XML', 'diagram.svg');
    expect(row.asset.contentType).toBe('image/svg+xml');
    const [stored] = await db.select().from(assets).where(eq(assets.id, row.asset.id));
    expect(stored?.contentType).toBe('image/svg+xml');
    // A row written before the fix may still hold the raw mixed-case value.
    const legacy = await readyFile(100, 'application/pdf', 'old.svg');
    await db
      .update(assets)
      .set({ contentType: 'Image/Svg+Xml; charset=UTF-8' })
      .where(eq(assets.id, legacy.asset.id));
    for (const id of [row.asset.id, legacy.asset.id]) {
      await error(await request(`/assets/${id}/download`, actors.M3), 404, 'NOT_FOUND');
      await error(await request(`/assets/${id}/download`), 401, 'UNAUTHENTICATED');
      const response = await request(`/assets/${id}/download`, actors.M1);
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Disposition')).toMatch(/^attachment;/);
      expect(response.headers.get('Content-Security-Policy')).toContain('sandbox');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    }
    expect(contentDisposition('a.svg', 'IMAGE/SVG+XML')).toMatch(/^attachment;/);
    expect(contentDisposition('a.pdf', 'Application/PDF')).toMatch(/^inline;/);
    const pdf = await readyFile(100, 'Application/PDF');
    expect(pdf.asset.contentType).toBe('application/pdf');
    const inline = await request(`/assets/${pdf.asset.id}/download`, actors.M1);
    expect(inline.headers.get('Content-Disposition')).toContain('inline;');
    expect(inline.headers.get('Content-Security-Policy')).toBeNull();
  });
  it('uses attachment for SVG and strips path/control characters from names and headers', async () => {
    const row = await readyFile(100, 'image/svg+xml', '../diagram\\x\r\n.svg');
    const response = await request(`/assets/${row.asset.id}/download`, actors.M1);
    expect(response.headers.get('Content-Disposition')).toMatch(/^attachment;/);
    expect(response.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect(response.headers.get('Content-Disposition')).not.toMatch(/[\r\n]/);
    expect(sanitizeFilename('../a\\b\r\n\u0000.pdf')).toBe('..ab.pdf');
    expect(sanitizeFilename('/\\\n')).toBe('file');
    expect(sanitizeFilename('a'.repeat(300))).toHaveLength(200);
    expect(contentDisposition('"a".pdf', 'application/pdf')).toContain('filename="_a_.pdf"');
  });
});

describe('upload settings', () => {
  it('is seeded, readable by any authenticated role, writable only by admin and audited', async () => {
    for (const who of [actors.A, actors.M1, actors.G1]) {
      const response = await request('/settings/upload', who);
      expect(uploadSettingsSchema.parse(await response.json())).toEqual(DEFAULT_UPLOAD_SETTINGS);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
    }
    for (const who of [actors.M1, actors.G1])
      await error(
        await request('/settings/upload', who, 'PUT', DEFAULT_UPLOAD_SETTINGS),
        403,
        'FORBIDDEN',
      );
    const next = { maxBytes: 5368709120, allowedTypes: ['application/pdf'] };
    expect(await (await request('/settings/upload', actors.A, 'PUT', next)).json()).toEqual(next);
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'settings.update'));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.meta).toEqual({ fields: ['maxBytes', 'allowedTypes'] });
  });
  it.each([
    { maxBytes: 0, allowedTypes: [] },
    { maxBytes: 1.5, allowedTypes: [] },
    { maxBytes: 5368709121, allowedTypes: [] },
    { maxBytes: 1, allowedTypes: ['text/html'] },
    { maxBytes: 1, allowedTypes: ['image/png', 'image/png'] },
    { maxBytes: 1, allowedTypes: [], extra: true },
  ])('rejects invalid settings %j', async (input) => {
    await error(await request('/settings/upload', actors.A, 'PUT', input), 400, 'VALIDATION_ERROR');
    expect(await (await request('/settings/upload', actors.A)).json()).toEqual(
      DEFAULT_UPLOAD_SETTINGS,
    );
  });
});
