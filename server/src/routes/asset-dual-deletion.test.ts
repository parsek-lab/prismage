import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/files', async (original) => ({
  ...(await original<typeof import('../lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), put: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { assets, projectAssets, projects, tasks } from '../db/schema';
import { fileStore } from '../lib/files';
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
import { seedProjectAccess } from '../test/project-access';

// Maintainer-confirmed policy (F5): a legacy asset linked both directly to a project and to a task
// of that project blocks the whole project deletion, preview and confirmation alike, whatever the
// choice. Section 2.2 governs; the transferred-only wording of 5.9 is not an exception. Only the
// project + task pair is covered: other multi-association shapes are a separate, undecided question.
const db = getDb();
const app = createApp();
type Actor = Awaited<ReturnType<typeof createActor>>;
const call = (
  path: string,
  who: Actor,
  method = 'GET',
  data?: unknown,
  headers: Record<string, string> = CONTRACT,
) => apiRequest(app, path, { method, token: who.token, data, headers });
const STALE = `v1:${'2'.repeat(64)}`;

beforeAll(async () => {
  await assertEmptyDb();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

async function world() {
  const admin = await createActor({ isAdmin: true });
  const writer = await createActor();
  const source = await insertProject();
  const destination = await insertProject();
  for (const project of [source, destination]) await seedProjectAccess(project.id, [admin, writer]);
  const task = await insertTask(source.id, writer.id);
  return { admin, writer, source, destination, task };
}
type World = Awaited<ReturnType<typeof world>>;
type Owner = 'null' | 'recorded';
type Kind = 'file' | 'link';

/** A legacy asset with a project link and a task link in the same project. */
async function dual(w: World, owner: Owner, kind: Kind = 'file') {
  const row = await insertAsset(w.writer.id, {
    projectId: owner === 'recorded' ? w.source.id : null,
    kind,
    name: `dual ${owner} ${kind}`,
  });
  await insertLink({ projectId: w.source.id, assetId: row.id, createdBy: w.writer.id });
  await insertLink({ taskId: w.task.id, assetId: row.id, createdBy: w.writer.id });
  return row;
}
/** A normal one-association asset, free or task-linked, next to the dual one. */
async function plain(w: World, name: string, linked = false) {
  const row = await insertAsset(w.writer.id, {
    projectId: w.source.id,
    kind: 'file',
    name,
  });
  await insertLink(
    linked
      ? { taskId: w.task.id, assetId: row.id, createdBy: w.writer.id }
      : { projectId: w.source.id, assetId: row.id, createdBy: w.writer.id },
  );
  return row;
}
const previewOf = (w: World, headers: Record<string, string> = CONTRACT) =>
  call(`/projects/${w.source.id}/deletion-preview`, w.admin, 'GET', undefined, headers);
const remove = (
  w: World,
  body?: unknown,
  headers: Record<string, string> = CONTRACT,
  who: Actor = w.admin,
) => call(`/projects/${w.source.id}`, who, 'DELETE', body, headers);
const untouched = () =>
  vi.mocked(fileStore.del).mock.calls.length + vi.mocked(fileStore.put).mock.calls.length;

/** The refusal changed nothing: no row, owner, audit entry or blob. */
async function expectNothingWritten(before: string, w: World) {
  expect(await snapshot()).toBe(before);
  expect(untouched()).toBe(0);
  expect(await db.select().from(projects).where(eq(projects.id, w.source.id))).toHaveLength(1);
  expect(await db.select().from(tasks).where(eq(tasks.id, w.task.id))).toHaveLength(1);
}

describe.each([
  ['null owner', 'null'],
  ['recorded owner', 'recorded'],
] as const)('project deletion of a project+task dual asset (%s)', (_label, owner) => {
  describe.each(['file', 'link'] as const)('%s asset', (kind) => {
    it('refuses the preview with the association conflict and writes nothing', async () => {
      const w = await world();
      await dual(w, owner, kind);
      await plain(w, 'free');
      const before = await snapshot();
      await expectError(await previewOf(w), 409, 'ASSET_ASSOCIATION_CONFLICT');
      await expectError(await previewOf(w, {}), 409, 'CONFLICT');
      await expectNothingWritten(before, w);
    });

    it('refuses every confirmation, whatever the choice or fingerprint, and writes nothing', async () => {
      const w = await world();
      const row = await dual(w, owner, kind);
      const free = await plain(w, 'free');
      const linked = await plain(w, 'linked', true);
      const before = await snapshot();
      const reassign = { assets: 'reassign' as const, projectId: w.destination.id };
      const bodies: unknown[] = [
        { assets: 'delete', fingerprint: STALE },
        { ...reassign, fingerprint: STALE, transferAssetIds: [] },
        { ...reassign, fingerprint: STALE, transferAssetIds: [free.id] },
        { ...reassign, fingerprint: STALE, transferAssetIds: [linked.id] },
        { ...reassign, fingerprint: STALE, transferAssetIds: [row.id] },
        { ...reassign, fingerprint: STALE, transferAssetIds: [row.id, free.id, linked.id] },
        undefined,
      ];
      for (const body of bodies) {
        await expectError(await remove(w, body), 409, 'ASSET_ASSOCIATION_CONFLICT');
        await expectError(await remove(w, body, {}), 409, 'CONFLICT');
      }
      // A missing or malformed fingerprint is still the existing validation error, not a way past.
      for (const body of [{ assets: 'delete' }, { assets: 'delete', fingerprint: 'nope' }])
        await expectError(await remove(w, body), 400, 'VALIDATION_ERROR');
      await expectNothingWritten(before, w);
    });
  });
});

describe('precedence around the dual-association guard', () => {
  it('an unreadable inventory asset keeps the generic 403 and discloses nothing', async () => {
    const w = await world();
    await dual(w, 'null');
    const hidden = await plain(w, 'secret name');
    const owner = await createActor();
    await seedProjectAccess(w.source.id, [owner]);
    await db.update(assets).set({ uploadedBy: owner.id }).where(eq(assets.id, hidden.id));
    await db
      .update(projectAssets)
      .set({ teamOverride: true, createdBy: owner.id })
      .where(eq(projectAssets.assetId, hidden.id));
    const before = await snapshot();
    for (const response of [
      await previewOf(w),
      await remove(w),
      await remove(w, { assets: 'delete', fingerprint: STALE }),
    ]) {
      const body = await expectError<{ error: Record<string, unknown> }>(
        response,
        403,
        'FORBIDDEN',
      );
      expect(JSON.stringify(body)).not.toContain('secret');
      expect(Object.keys(body.error)).toEqual(['code']);
    }
    await expectNothingWritten(before, w);
  });

  it('a pending upload of the project is reported before the conflict', async () => {
    const w = await world();
    await dual(w, 'recorded');
    await insertAsset(w.writer.id, {
      projectId: w.source.id,
      kind: 'file',
      status: 'pending',
      name: 'pending.pdf',
    });
    const before = await snapshot();
    await expectError(await previewOf(w), 409, 'CONFLICT');
    await expectError(await remove(w, { assets: 'delete', fingerprint: STALE }), 409, 'CONFLICT');
    await expectNothingWritten(before, w);
  });

  it('an invalid or unauthorized destination is reported before the conflict', async () => {
    const w = await world();
    const row = await dual(w, 'null');
    const readOnly = await insertProject();
    await seedProjectAccess(readOnly.id, [{ ...w.admin, level: 'read' }]);
    const before = await snapshot();
    await expectError(
      await remove(w, {
        assets: 'reassign',
        fingerprint: STALE,
        projectId: readOnly.id,
        transferAssetIds: [row.id],
      }),
      403,
      'FORBIDDEN',
    );
    await expectError(
      await remove(w, {
        assets: 'reassign',
        fingerprint: STALE,
        projectId: w.source.id,
        transferAssetIds: [],
      }),
      400,
      'INVALID_REFERENCE',
    );
    await expectError(
      await remove(w, { assets: 'delete', fingerprint: STALE, extra: true }),
      400,
      'VALIDATION_ERROR',
    );
    await expectNothingWritten(before, w);
  });

  it('the read, admin and existence checks of the deletion are unchanged', async () => {
    const w = await world();
    await dual(w, 'null');
    await expectError(await previewOf({ ...w, admin: w.writer }), 403, 'FORBIDDEN');
    await expectError(
      await remove(w, { assets: 'delete', fingerprint: STALE }, CONTRACT, w.writer),
      403,
      'FORBIDDEN',
    );
    const stranger = await createActor();
    await expectError(
      await remove(w, { assets: 'delete', fingerprint: STALE }, CONTRACT, stranger),
      404,
      'NOT_FOUND',
    );
  });
});

describe('unambiguous project deletion stays approved', () => {
  it('previews, deletes and reassigns when no asset has both a project and a task link', async () => {
    const w = await world();
    const free = await plain(w, 'free');
    const linked = await plain(w, 'linked', true);
    const doomed = await plain(w, 'doomed');
    const preview = await previewOf(w);
    expect(preview.status).toBe(200);
    const { fingerprint } = (await preview.json()) as { fingerprint: string };
    const response = await remove(w, {
      assets: 'reassign',
      fingerprint,
      projectId: w.destination.id,
      transferAssetIds: [free.id, linked.id],
    });
    expect(response.status).toBe(204);
    for (const id of [free.id, linked.id])
      expect((await db.select().from(assets).where(eq(assets.id, id)))[0]?.projectId).toBe(
        w.destination.id,
      );
    expect(await db.select().from(assets).where(eq(assets.id, doomed.id))).toEqual([]);
    expect(vi.mocked(fileStore.del).mock.calls.map(([path]) => path)).toEqual([
      doomed.blobPathname,
    ]);
    expect(await db.select().from(projects).where(eq(projects.id, w.source.id))).toEqual([]);
  });

  it('deletes everything when no asset has both a project and a task link', async () => {
    const w = await world();
    await plain(w, 'free');
    await plain(w, 'linked', true);
    const { fingerprint } = (await (await previewOf(w)).json()) as { fingerprint: string };
    expect((await remove(w, { assets: 'delete', fingerprint })).status).toBe(204);
    expect(await db.select().from(assets)).toEqual([]);
  });
});
