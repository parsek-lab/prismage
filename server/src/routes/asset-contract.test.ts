import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_ERROR_CODES,
  ASSET_CONTRACT_ERROR_CODES,
  apiErrorSchema,
  assetDetailSchema,
  assetDetailV2Schema,
  assetsSchema,
  assetsV2Schema,
  projectAssetsSchema,
  projectAssetsV2Schema,
  storedFilename,
} from 'shared';

vi.mock('../lib/files', async (original) => ({
  ...(await original<typeof import('../lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), put: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { assets, auditLog, itemTeams, projectAssets, projects, tasks } from '../db/schema';
import * as auditModule from '../lib/audit';
import { fileStore, type FileStore } from '../lib/files';
import { ApiError } from '../lib/errors';
import { conflict } from '../lib/validation';
import { completeUpload, registerPendingUpload, useLinkAsCover } from '../services/assets';
import { assertEmptyDb, resetDb } from '../test/db';
import {
  CONTRACT,
  insertAsset,
  insertLink,
  insertProject,
  insertTask,
  snapshot,
} from '../test/assets';
import { apiRequest, createActor, expectError } from '../test/http';
import { seedProjectAccess, seedTeam } from '../test/project-access';

const db = getDb();
const app = createApp();
type Actor = Awaited<ReturnType<typeof createActor>>;
const call = async (
  path: string,
  who: Actor | undefined,
  method = 'GET',
  data?: unknown,
  headers: Record<string, string> = {},
) => apiRequest(app, path, { method, token: who?.token, data, headers });
const json = async <T>(response: Response) => (await response.json()) as T;

beforeAll(async () => {
  await assertEmptyDb();
});
beforeEach(() => {
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'vercel_blob_rw_teststore_localtestsecret');
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

async function world() {
  const writer = await createActor();
  const reader = await createActor();
  const admin = await createActor({ isAdmin: true });
  const project = await insertProject();
  const other = await insertProject();
  await seedProjectAccess(project.id, [writer, admin, { ...reader, level: 'read' }]);
  await seedProjectAccess(other.id, [writer, admin]);
  return { writer, reader, admin, project, other };
}
type World = Awaited<ReturnType<typeof world>>;

describe('opt-in header: payload shapes', () => {
  async function fixtures(w: World) {
    const task = await insertTask(w.project.id, w.writer.id);
    const projectAsset = await insertAsset(w.writer.id, { projectId: w.project.id, name: 'p' });
    const projectLink = await insertLink({
      projectId: w.project.id,
      assetId: projectAsset.id,
      createdBy: w.writer.id,
    });
    const taskAsset = await insertAsset(w.writer.id, { projectId: w.project.id, name: 't' });
    const taskLink = await insertLink({
      taskId: task.id,
      assetId: taskAsset.id,
      createdBy: w.writer.id,
    });
    return { task, projectAsset, projectLink, taskAsset, taskLink };
  }

  it('keeps the strict old shapes without the header and adds capabilities with it', async () => {
    const w = await world();
    const f = await fixtures(w);
    for (const path of [`/projects/${w.project.id}/assets`, `/tasks/${f.task.id}/assets`]) {
      const old = projectAssetsSchema.parse(await json(await call(path, w.writer)));
      expect(JSON.stringify(old)).not.toMatch(/canRename|canDetach|canMove/);
      const next = projectAssetsV2Schema.parse(
        await json(await call(path, w.writer, 'GET', undefined, CONTRACT)),
      );
      expect(next.items.length).toBe(old.items.length);
      for (const item of next.items) {
        expect(typeof item.asset.canRename).toBe('boolean');
        expect(typeof item.canDetach).toBe('boolean');
        expect(typeof item.canMove).toBe('boolean');
      }
    }
    for (const path of ['/assets']) {
      assetsSchema.parse(await json(await call(path, w.writer)));
      assetsV2Schema.parse(await json(await call(path, w.writer, 'GET', undefined, CONTRACT)));
    }
    const detail = await json<Record<string, unknown>>(
      await call(`/assets/${f.projectAsset.id}`, w.writer),
    );
    expect(assetDetailSchema.parse(detail)).not.toHaveProperty('canRename');
    expect(
      assetDetailV2Schema.parse(
        await json(
          await call(`/assets/${f.projectAsset.id}`, w.writer, 'GET', undefined, CONTRACT),
        ),
      ),
    ).toHaveProperty('canRename', true);
  });

  it('computes each capability from its definition', async () => {
    const w = await world();
    const f = await fixtures(w);
    const byId = async (who: Actor, path = `/projects/${w.project.id}/assets`) =>
      new Map(
        projectAssetsV2Schema
          .parse(await json(await call(path, who, 'GET', undefined, CONTRACT)))
          .items.map((item) => [item.id, item]),
      );
    const writes = await byId(w.writer);
    // A project link: movable, not detachable, and "Remove from project" is gone for every client.
    expect(writes.get(f.projectLink.id)).toMatchObject({
      canMove: true,
      canDetach: false,
      canRemove: false,
    });
    expect(writes.get(f.taskLink.id)).toMatchObject({
      canMove: false,
      canDetach: true,
      canRemove: true,
    });
    const reads = await byId(w.reader);
    expect(reads.get(f.projectLink.id)).toMatchObject({ canMove: false, canDetach: false });
    expect(reads.get(f.projectLink.id)?.asset.canRename).toBe(false);
    // Another association (hidden or not) blocks the move capability.
    await insertLink({ taskId: f.task.id, assetId: f.projectAsset.id, createdBy: w.admin.id });
    expect((await byId(w.writer)).get(f.projectLink.id)?.canMove).toBe(false);
    // An archived task blocks rename and detach.
    await db.update(tasks).set({ status: 'archived' }).where(eq(tasks.id, f.task.id));
    const archived = await byId(w.writer);
    expect(archived.get(f.taskLink.id)).toMatchObject({ canDetach: false, canRemove: false });
    expect(archived.get(f.taskLink.id)?.asset.canRename).toBe(false);
    // The old shape still reports the old flags.
    const old = projectAssetsSchema.parse(
      await json(await call(`/projects/${w.project.id}/assets`, w.writer)),
    );
    expect(old.items.find((item) => item.id === f.projectLink.id)?.canRemove).toBe(false);
  });
});

describe('opt-in header: error codes', () => {
  it('sends the specific code only to opted-in clients, the same status as CONFLICT to others', async () => {
    const w = await world();
    const task = await insertTask(w.project.id, w.writer.id);
    const taskAsset = await insertAsset(w.writer.id, { projectId: w.project.id });
    const taskLink = await insertLink({
      taskId: task.id,
      assetId: taskAsset.id,
      createdBy: w.writer.id,
    });
    const projectAsset = await insertAsset(w.writer.id, { projectId: w.project.id });
    const projectLink = await insertLink({
      projectId: w.project.id,
      assetId: projectAsset.id,
      createdBy: w.writer.id,
    });
    const requests: [string, (headers: Record<string, string>) => Promise<Response>][] = [
      [
        'ASSET_TASK_LINKED',
        (h) =>
          call(
            `/project-assets/${taskLink.id}/move`,
            w.writer,
            'POST',
            { projectId: w.other.id },
            h,
          ),
      ],
      [
        'ASSET_PROJECT_CONFLICT',
        (h) =>
          call(
            `/projects/${w.other.id}/assets`,
            w.writer,
            'POST',
            { kind: 'existing', assetId: projectAsset.id },
            h,
          ),
      ],
      [
        'ASSET_ASSOCIATION_CONFLICT',
        (h) =>
          call(
            `/projects/${w.project.id}/assets`,
            w.writer,
            'POST',
            { kind: 'existing', assetId: projectAsset.id },
            h,
          ),
      ],
      [
        'ASSET_UNLINK_RETIRED',
        (h) => call(`/project-assets/${projectLink.id}`, w.writer, 'DELETE', undefined, h),
      ],
      [
        'ASSETS_CONFIRMATION_REQUIRED',
        (h) => call(`/tasks/${task.id}`, w.writer, 'DELETE', undefined, h),
      ],
      [
        'LIFECYCLE_STALE',
        (h) =>
          call(
            `/tasks/${task.id}`,
            w.writer,
            'DELETE',
            { assets: 'leave', fingerprint: `v1:${'0'.repeat(64)}` },
            h,
          ),
      ],
    ];
    expect([...ASSET_CONTRACT_ERROR_CODES].sort()).toEqual(requests.map(([code]) => code).sort());
    // What a client built before these codes would parse.
    const oldCodes = API_ERROR_CODES.filter(
      (code) => !(ASSET_CONTRACT_ERROR_CODES as readonly string[]).includes(code),
    );
    for (const [code, send] of requests) {
      const modern = await send(CONTRACT);
      expect(modern.status).toBe(409);
      expect(await json(modern)).toEqual({ error: { code } });
      const legacy = await send({});
      expect(legacy.status).toBe(409);
      const body = await json<{ error: { code: string } }>(legacy);
      expect(body).toEqual({ error: { code: 'CONFLICT' } });
      expect(oldCodes).toContain(body.error.code);
      expect(apiErrorSchema.safeParse(body).success).toBe(true);
    }
  });

  it('maps only the listed database errors, leaving others alone', async () => {
    const wrapped = (code: string, constraint?: string) =>
      Object.assign(new Error('Failed query'), { cause: { code, constraint_name: constraint } });
    for (const [code, name] of [
      ['23505', undefined],
      ['23514', 'asset_owner_consistency'],
      ['23514', 'asset_association_required'],
      ['23514', 'assets_owner_required'],
      ['23503', 'assets_project_id_projects_id_fk'],
      ['23001', 'assets_project_id_projects_id_fk'],
    ] as const)
      await expect(conflict(() => Promise.reject(wrapped(code, name)))).rejects.toMatchObject({
        status: 409,
        code: 'CONFLICT',
      });
    for (const [code, name] of [
      ['23514', 'assets_name_length'],
      ['23514', undefined],
      ['23503', 'project_assets_asset_id_assets_id_fk'],
      ['23503', undefined],
      ['23001', 'project_assets_asset_id_assets_id_fk'],
      ['23001', 'project_assets_inherited_creator_id_users_id_fk'],
      ['23001', 'assets_owner_required'],
      ['23001', undefined],
      ['40001', undefined],
    ] as const) {
      const error = wrapped(code, name);
      await expect(conflict(() => Promise.reject(error))).rejects.toBe(error);
    }
    const api = new ApiError(409, 'ASSET_TASK_LINKED');
    await expect(conflict(() => Promise.reject(api))).rejects.toBe(api);
  });

  it.each(['23503', '23001'])('maps a direct owner-FK error with SQLSTATE %s', async (code) => {
    const error = Object.assign(new Error('Owner foreign key violation'), {
      code,
      constraint_name: 'assets_project_id_projects_id_fk',
    });
    await expect(conflict(() => Promise.reject(error))).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
    });
  });

  it('the real driver exposes the owner key name: a project delete under an owned asset is a generic conflict', async () => {
    const w = await world();
    const owned = await insertAsset(w.writer.id, { projectId: w.other.id, kind: 'file' });
    const before = await snapshot();
    await expect(
      conflict(() =>
        db.transaction(async (tx) => {
          await tx
            .insert(auditLog)
            .values({ action: 'project.delete', resourceType: 'project', meta: {} });
          await tx.delete(projects).where(eq(projects.id, w.other.id));
        }),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(await snapshot()).toBe(before);
    expect(await db.select().from(assets).where(eq(assets.id, owned.id))).toHaveLength(1);
    expect(fileStore.del).not.toHaveBeenCalled();
  });
});

describe('rename', () => {
  const rename = (
    id: string,
    who: Actor | undefined,
    body: unknown,
    headers: Record<string, string> = CONTRACT,
  ) => call(`/assets/${id}`, who, 'PATCH', body, headers);

  it('changes only the display name, for anyone with write on every association', async () => {
    const w = await world();
    const task = await insertTask(w.project.id, w.writer.id);
    const asset = await insertAsset(w.writer.id, {
      projectId: w.project.id,
      kind: 'file',
      name: 'old.pdf',
    });
    await insertLink({ taskId: task.id, assetId: asset.id, createdBy: w.writer.id, tags: ['x'] });
    const before = await db.select().from(assets).where(eq(assets.id, asset.id));
    const links = await db.select().from(projectAssets).where(eq(projectAssets.assetId, asset.id));
    // Admin status alone grants nothing: without a project grant the asset is not even readable.
    const stranger = await createActor({ isAdmin: true });
    await expectError(await rename(asset.id, stranger, { name: 'New name' }), 404, 'NOT_FOUND');
    const ok = await rename(asset.id, w.writer, { name: '  New name  ' });
    expect(ok.status).toBe(200);
    expect(assetDetailV2Schema.parse(await ok.json())).toMatchObject({
      name: 'New name',
      canRename: true,
    });
    const after = await db.select().from(assets).where(eq(assets.id, asset.id));
    expect(after[0]).toEqual({ ...before[0], name: 'New name' });
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.assetId, asset.id)),
    ).toEqual(links);
    expect(
      await db.select().from(auditLog).where(eq(auditLog.action, 'asset.update')),
    ).toMatchObject([{ resourceType: 'asset', resourceId: asset.id, meta: { fields: ['name'] } }]);
    expect(fileStore.del).not.toHaveBeenCalled();
    expect(fileStore.put).not.toHaveBeenCalled();
    // Duplicates are allowed; the old (header-less) client sees the old detail shape.
    const twin = await insertAsset(w.writer.id, { projectId: w.project.id, name: 'x' });
    await insertLink({ projectId: w.project.id, assetId: twin.id, createdBy: w.writer.id });
    const legacy = await rename(twin.id, w.writer, { name: 'New name' }, {});
    expect(assetDetailSchema.parse(await legacy.json())).toMatchObject({ name: 'New name' });
  });

  it('needs write on every association, hidden ones included, and nothing else counts', async () => {
    const w = await world();
    const asset = await insertAsset(w.reader.id, { projectId: w.project.id, name: 'shared' });
    await insertLink({ projectId: w.project.id, assetId: asset.id, createdBy: w.writer.id });
    // The uploader reads the asset but has only read on its link: no shortcut for uploaders.
    const before = await snapshot();
    await expectError(await rename(asset.id, w.reader, { name: 'x' }), 403, 'FORBIDDEN');
    expect(await snapshot()).toBe(before);
    // A second, hidden association the writer cannot write blocks the rename.
    const hiddenOwner = await createActor();
    await seedProjectAccess(w.project.id, [hiddenOwner]);
    const hiddenTask = await insertTask(w.project.id, hiddenOwner.id, { teamOverride: true });
    await insertLink({ taskId: hiddenTask.id, assetId: asset.id, createdBy: hiddenOwner.id });
    await expectError(await rename(asset.id, w.writer, { name: 'x' }), 403, 'FORBIDDEN');
    await db.update(tasks).set({ teamOverride: false }).where(eq(tasks.id, hiddenTask.id));
    expect((await rename(asset.id, w.writer, { name: 'x' })).status).toBe(200);
    // A link whose ACL denies write to a project writer.
    const own = await insertAsset(w.writer.id, { projectId: w.project.id });
    const ownLink = await insertLink({
      projectId: w.project.id,
      assetId: own.id,
      createdBy: hiddenOwner.id,
      teamOverride: true,
    });
    await db.insert(itemTeams).values({
      resourceType: 'asset_link',
      resourceId: ownLink.id,
      teamId: await seedTeam([w.writer]),
      level: 'read',
    });
    await expectError(await rename(own.id, w.writer, { name: 'y' }), 403, 'FORBIDDEN');
  });

  it('refuses archived associations without disclosing them, and validates and authenticates', async () => {
    const w = await world();
    const hiddenOwner = await createActor();
    await seedProjectAccess(w.project.id, [hiddenOwner]);
    const asset = await insertAsset(w.writer.id, { projectId: w.project.id });
    await insertLink({ projectId: w.project.id, assetId: asset.id, createdBy: w.writer.id });
    const hidden = await insertTask(w.project.id, hiddenOwner.id, {
      teamOverride: true,
      status: 'archived',
    });
    await insertLink({ taskId: hidden.id, assetId: asset.id, createdBy: w.writer.id });
    const pending = await insertAsset(w.writer.id, {
      projectId: w.project.id,
      kind: 'file',
      status: 'pending',
    });
    const before = await snapshot();
    await expectError(await rename(asset.id, w.writer, { name: 'x' }), 409, 'TASK_ARCHIVED');
    for (const body of [
      {},
      { name: '' },
      { name: ' ' },
      { name: 'x'.repeat(256) },
      { name: 'x', extra: 1 },
      'x',
    ])
      await expectError(await rename(asset.id, w.writer, body), 400, 'VALIDATION_ERROR');
    await expectError(await rename(randomUUID(), w.writer, { name: 'x' }), 404, 'NOT_FOUND');
    await expectError(await rename(asset.id, undefined, { name: 'x' }), 401, 'UNAUTHENTICATED');
    await expectError(await rename(randomUUID(), undefined, { name: 'x' }), 401, 'UNAUTHENTICATED');
    await expectError(await rename(pending.id, w.writer, { name: 'x' }), 404, 'NOT_FOUND');
    expect(await snapshot()).toBe(before);
  });

  it('refuses a read-scope token and a missing CSRF header, and a zero-association asset', async () => {
    const w = await world();
    const asset = await insertAsset(w.writer.id, { projectId: w.project.id });
    const link = await insertLink({
      projectId: w.project.id,
      assetId: asset.id,
      createdBy: w.writer.id,
    });
    const { token } = await json<{ token: string }>(
      await call('/tokens', w.writer, 'POST', { name: 'r', scope: 'read' }),
    );
    await expectError(
      await apiRequest(app, `/assets/${asset.id}`, {
        method: 'PATCH',
        data: { name: 'x' },
        headers: { Authorization: `Bearer ${token}` },
      }),
      403,
      'INSUFFICIENT_SCOPE',
    );
    expect(
      (
        await apiRequest(app, `/assets/${asset.id}`, {
          method: 'PATCH',
          data: { name: 'x' },
          token: w.writer.token,
          csrf: false,
        })
      ).status,
    ).toBe(403);
    await db.delete(projectAssets).where(eq(projectAssets.id, link.id));
    await expectError(await rename(asset.id, w.writer, { name: 'x' }), 403, 'FORBIDDEN');
  });
});

describe('downloads keep the stored file name', () => {
  it('uses the stored name below and above 4 MiB, whatever the display name', async () => {
    const w = await world();
    const id = randomUUID();
    const small = await insertAsset(w.writer.id, {
      id,
      projectId: w.project.id,
      kind: 'file',
      name: 'Display.pdf',
      blobPathname: `assets/${id}/Réport "v1" ü.pdf`,
      sizeBytes: 100,
    });
    const bigId = randomUUID();
    const big = await insertAsset(w.writer.id, {
      id: bigId,
      projectId: w.project.id,
      kind: 'file',
      name: 'Display.pdf',
      blobPathname: `assets/${bigId}/huge.pdf`,
      sizeBytes: 5 * 1024 * 1024,
    });
    for (const asset of [small, big])
      await insertLink({ projectId: w.project.id, assetId: asset.id, createdBy: w.writer.id });
    vi.mocked(fileStore.get).mockImplementation(
      async () =>
        new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('x')), c.close()) }),
    );
    vi.mocked(fileStore.signGet).mockImplementation(
      async (pathname) => `https://blob.invalid/${pathname}?signed=1`,
    );
    for (const asset of [small, big])
      expect(
        (await call(`/assets/${asset.id}`, w.writer, 'PATCH', { name: 'Totally different' }))
          .status,
      ).toBe(200);
    const proxied = await call(`/assets/${small.id}/download`, w.writer);
    expect(proxied.headers.get('Content-Disposition')).toBe(
      `inline; filename="R_port _v1_ _.pdf"; filename*=UTF-8''R%C3%A9port%20%22v1%22%20%C3%BC.pdf`,
    );
    expect(proxied.headers.get('Content-Disposition')).not.toContain('Totally');
    const redirect = await call(`/assets/${big.id}/download`, w.writer);
    expect(redirect.status).toBe(302);
    expect(vi.mocked(fileStore.signGet).mock.calls[0]?.[0]).toBe(big.blobPathname);
    expect(redirect.headers.get('Location')).toContain('huge.pdf');
    expect(redirect.headers.get('Location')).not.toContain('Totally');
    expect(storedFilename(big.blobPathname!)).toBe('huge.pdf');
  });

  it('derives the file name from the last segment and refuses an empty one', () => {
    expect(storedFilename('assets/a/b.pdf')).toBe('b.pdf');
    expect(storedFilename('plain.txt')).toBe('plain.txt');
    expect(() => storedFilename('assets/a/')).toThrow();
    expect(() => storedFilename('')).toThrow();
  });
});

describe('uploads record and honour the owner', () => {
  const store = (pathname: string) =>
    ({
      head: async () => ({ pathname, size: 10, contentType: 'application/pdf' }),
    }) as unknown as FileStore;
  async function register(w: World, projectId = w.project.id, taskId?: string) {
    const id = randomUUID();
    const pathname = `assets/${id}/report.pdf`;
    await registerPendingUpload(w.writer.me, pathname, {
      projectId,
      name: 'report.pdf',
      ...(taskId ? { taskId } : {}),
    });
    return { id, pathname };
  }

  it('registers the owner, re-registers idempotently only for the same project', async () => {
    const w = await world();
    const { id, pathname } = await register(w);
    expect((await db.select().from(assets).where(eq(assets.id, id)))[0]).toMatchObject({
      projectId: w.project.id,
      status: 'pending',
    });
    await registerPendingUpload(w.writer.me, pathname, {
      projectId: w.project.id,
      name: 'report.pdf',
    });
    await expect(
      registerPendingUpload(w.writer.me, pathname, { projectId: w.other.id, name: 'report.pdf' }),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
  });

  it('completes into the owner project and refuses another project or a task elsewhere', async () => {
    const w = await world();
    const { id, pathname } = await register(w);
    const foreignTask = await insertTask(w.other.id, w.writer.id);
    const before = await snapshot();
    await expect(
      completeUpload(w.writer.me, id, w.other.id, undefined, store(pathname)),
    ).rejects.toMatchObject({
      status: 409,
      code: 'ASSET_PROJECT_CONFLICT',
    });
    await expect(
      completeUpload(w.writer.me, id, w.other.id, foreignTask.id, store(pathname)),
    ).rejects.toMatchObject({ code: 'ASSET_PROJECT_CONFLICT' });
    await expect(
      completeUpload(w.writer.me, id, w.project.id, foreignTask.id, store(pathname)),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_REFERENCE' });
    expect(await snapshot()).toBe(before);
    const task = await insertTask(w.project.id, w.writer.id);
    const done = await completeUpload(w.writer.me, id, w.project.id, task.id, store(pathname));
    expect(done).toMatchObject({ taskOwned: true, projectId: w.project.id });
    expect((await db.select().from(assets).where(eq(assets.id, id)))[0]).toMatchObject({
      projectId: w.project.id,
      status: 'ready',
    });
  });

  it('refuses a legacy ownerless pending row without adopting the request project', async () => {
    const w = await world();
    const id = randomUUID();
    await insertAsset(w.writer.id, {
      id,
      kind: 'file',
      status: 'pending',
      projectId: null,
      blobPathname: `assets/${id}/report.pdf`,
      contentType: null,
      sizeBytes: null,
    });
    const before = await snapshot();
    const head = vi.fn();
    await expect(
      completeUpload(w.writer.me, id, w.project.id, undefined, { head } as unknown as FileStore),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(head).not.toHaveBeenCalled();
    expect(await snapshot()).toBe(before);
    expect((await db.select().from(assets).where(eq(assets.id, id)))[0]).toMatchObject({
      projectId: null,
      status: 'pending',
    });
    expect(await db.select().from(projectAssets).where(eq(projectAssets.assetId, id))).toEqual([]);
  });

  it('records the owner of the file stored for a cover', async () => {
    const w = await world();
    const source = await insertAsset(w.writer.id, {
      projectId: w.project.id,
      name: 'logo',
      url: 'https://example.com/logo.png',
    });
    const link = await insertLink({
      projectId: w.project.id,
      assetId: source.id,
      createdBy: w.writer.id,
    });
    const put = vi.fn().mockResolvedValue(undefined);
    await useLinkAsCover(w.writer.me, link.id, {
      store: { put, del: vi.fn() } as unknown as FileStore,
      fetchImage: async () => ({ contentType: 'image/png', bytes: Buffer.from('png') }) as never,
    });
    const stored = (await db.select().from(assets).where(eq(assets.name, 'logo.png')))[0];
    expect(stored).toMatchObject({ kind: 'file', projectId: w.project.id });
    expect(put).toHaveBeenCalledOnce();
  });

  it('creates new link assets and existing re-links only inside the owner project', async () => {
    const w = await world();
    const created = await json<{ asset: { id: string } }>(
      await call(
        `/projects/${w.project.id}/assets`,
        w.writer,
        'POST',
        { kind: 'link', name: 'n', url: 'https://example.com' },
        CONTRACT,
      ),
    );
    expect(
      (await db.select().from(assets).where(eq(assets.id, created.asset.id)))[0]?.projectId,
    ).toBe(w.project.id);
    const loose = await insertAsset(w.writer.id, { projectId: w.project.id });
    const ownerless = await insertAsset(w.writer.id, { projectId: null });
    const before = await snapshot();
    const link = (project: string, assetId: string, who = w.writer) =>
      call(`/projects/${project}/assets`, who, 'POST', { kind: 'existing', assetId }, CONTRACT);
    await expectError(await link(w.other.id, loose.id), 409, 'ASSET_PROJECT_CONFLICT');
    await expectError(
      await link(w.project.id, created.asset.id),
      409,
      'ASSET_ASSOCIATION_CONFLICT',
    );
    await expectError(await link(randomUUID(), loose.id), 404, 'NOT_FOUND');
    await expectError(await link(w.project.id, loose.id, w.reader), 403, 'FORBIDDEN');
    await expectError(await link(w.project.id, ownerless.id), 409, 'ASSET_PROJECT_CONFLICT');
    expect(await snapshot()).toBe(before);
    expect((await link(w.project.id, loose.id)).status).toBe(201);
  });
});

describe('new routes', () => {
  it('answer an unauthenticated caller identically whether or not the target exists', async () => {
    const w = await world();
    const real = await insertTask(w.project.id, w.writer.id);
    for (const id of [real.id, randomUUID()])
      for (const [method, path] of [
        ['GET', `/tasks/${id}/deletion-preview`],
        ['GET', `/tasks/${id}/move-preview?projectId=${w.other.id}`],
        ['GET', `/projects/${id}/deletion-preview`],
        ['PATCH', `/assets/${id}`],
        ['DELETE', `/tasks/${id}`],
        ['DELETE', `/projects/${id}`],
      ] as const)
        await expectError(
          await call(path, undefined, method, method === 'PATCH' ? { name: 'x' } : undefined),
          401,
          'UNAUTHENTICATED',
        );
  });

  it('refuse read-scope tokens and missing CSRF on every mutation', async () => {
    const w = await world();
    const task = await insertTask(w.project.id, w.writer.id);
    const { token } = await json<{ token: string }>(
      await call('/tokens', w.admin, 'POST', { name: 'r', scope: 'read' }),
    );
    const before = await snapshot();
    for (const [method, path, data] of [
      ['DELETE', `/projects/${w.project.id}`, undefined],
      ['DELETE', `/tasks/${task.id}`, undefined],
      ['POST', `/tasks/${task.id}/move`, { projectId: w.other.id }],
      ['PATCH', `/assets/${randomUUID()}`, { name: 'x' }],
    ] as const) {
      await expectError(
        await apiRequest(app, path, {
          method,
          data,
          headers: { Authorization: `Bearer ${token}` },
        }),
        403,
        'INSUFFICIENT_SCOPE',
      );
      expect(
        (await apiRequest(app, path, { method, data, token: w.admin.token, csrf: false })).status,
      ).toBe(403);
    }
    expect(await snapshot()).toBe(before);
    for (const path of [
      `/projects/${w.project.id}/deletion-preview`,
      `/tasks/${task.id}/deletion-preview`,
      `/tasks/${task.id}/move-preview?projectId=${w.other.id}`,
    ])
      expect(
        (await apiRequest(app, path, { headers: { Authorization: `Bearer ${token}` } })).status,
      ).toBe(200);
  });

  it('keeps the audit trail intact when a preview runs', async () => {
    const w = await world();
    const task = await insertTask(w.project.id, w.writer.id);
    const before = (await db.select().from(auditLog)).length;
    await call(`/tasks/${task.id}/deletion-preview`, w.writer, 'GET', undefined, CONTRACT);
    expect((await db.select().from(auditLog)).length).toBe(before);
    vi.spyOn(auditModule, 'audit');
    expect(auditModule.audit).not.toHaveBeenCalled();
  });
});
