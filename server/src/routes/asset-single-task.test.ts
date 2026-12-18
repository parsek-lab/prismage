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

// Maintainer-confirmed policy (F4): an asset has one owning project and at most one task. A legacy
// asset linked to several tasks blocks a task/subtree move and a project deletion or reassignment,
// preview and confirmation alike, even when all its tasks would move or be deleted together. The
// refusal is the existing association conflict; nothing is chosen, unlinked, cloned or deleted.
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
const CONFLICT = (headers: Record<string, string>) =>
  headers === CONTRACT ? 'ASSET_ASSOCIATION_CONFLICT' : 'CONFLICT';
const HEADERS = [CONTRACT, {}];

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
  const root = await insertTask(source.id, writer.id);
  const child = await insertTask(source.id, writer.id, { parentId: root.id });
  const sibling = await insertTask(source.id, writer.id, { parentId: root.id });
  return { admin, writer, source, destination, root, child, sibling };
}
type World = Awaited<ReturnType<typeof world>>;
type Owner = 'null' | 'recorded';
type Kind = 'file' | 'link';
const OWNERS = [
  ['null owner', 'null'],
  ['recorded owner', 'recorded'],
] as const;

/** A legacy asset linked to every given task (one link each), with a null or recorded owner. */
async function multi(w: World, owner: Owner, kind: Kind, taskIds: string[], name = 'multi') {
  const row = await insertAsset(w.writer.id, {
    projectId: owner === 'recorded' ? w.source.id : null,
    kind,
    name: `${name} ${owner} ${kind}`,
  });
  for (const taskId of taskIds)
    await insertLink({ taskId, assetId: row.id, createdBy: w.writer.id });
  return row;
}
/** A normal single-association asset: project-only, or linked to one task. */
async function plain(w: World, name: string, taskId?: string) {
  const row = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file', name });
  await insertLink(
    taskId
      ? { taskId, assetId: row.id, createdBy: w.writer.id }
      : { projectId: w.source.id, assetId: row.id, createdBy: w.writer.id },
  );
  return row;
}
const blobCalls = () =>
  vi.mocked(fileStore.del).mock.calls.length + vi.mocked(fileStore.put).mock.calls.length;
const ownerOf = async (id: string) =>
  (await db.select().from(assets).where(eq(assets.id, id)))[0]?.projectId;
const linkCount = async (assetId: string) =>
  (await db.select().from(projectAssets).where(eq(projectAssets.assetId, assetId))).length;
/** Makes one asset unreadable to the writer: another uploader and a link with an own override. */
async function hide(w: World, assetId: string) {
  const owner = await createActor();
  await seedProjectAccess(w.source.id, [owner]);
  await db.update(assets).set({ uploadedBy: owner.id }).where(eq(assets.id, assetId));
  await db
    .update(projectAssets)
    .set({ teamOverride: true, createdBy: owner.id })
    .where(eq(projectAssets.assetId, assetId));
}

describe('task move', () => {
  const previewOf = (
    w: World,
    taskId: string,
    headers: Record<string, string> = CONTRACT,
    who: Actor = w.writer,
    projectId = w.destination.id,
  ) => call(`/tasks/${taskId}/move-preview?projectId=${projectId}`, who, 'GET', undefined, headers);
  const move = (
    w: World,
    taskId: string,
    body: unknown,
    headers: Record<string, string> = CONTRACT,
    who: Actor = w.writer,
  ) => call(`/tasks/${taskId}/move`, who, 'POST', body, headers);
  /** The refusal changed nothing: no row, owner, link, audit entry or blob; the task stays put. */
  async function expectNothingWritten(before: string, w: World) {
    expect(await snapshot()).toBe(before);
    expect(blobCalls()).toBe(0);
    for (const task of [w.root, w.child, w.sibling])
      expect((await db.select().from(tasks).where(eq(tasks.id, task.id)))[0]?.projectId).toBe(
        w.source.id,
      );
  }

  describe.each(OWNERS)('multi-task asset, %s', (_label, owner) => {
    describe.each(['file', 'link'] as const)('%s asset', (kind) => {
      // The assets are linked to tasks that all move together: the former same-moving-set success.
      it.each([
        ['the root and its subtask', (w: World) => [w.root.id, w.child.id]],
        ['two subtasks of the moving root', (w: World) => [w.child.id, w.sibling.id]],
        ['the root and two subtasks', (w: World) => [w.root.id, w.child.id, w.sibling.id]],
      ])('refuses %s, preview and confirmation, and writes nothing', async (_name, pick) => {
        const w = await world();
        const row = await multi(w, owner, kind, pick(w));
        await plain(w, 'single', w.root.id);
        const before = await snapshot();
        for (const headers of HEADERS) {
          await expectError(await previewOf(w, w.root.id, headers), 409, CONFLICT(headers));
          for (const body of [
            { projectId: w.destination.id },
            { projectId: w.destination.id, fingerprint: STALE },
          ])
            await expectError(await move(w, w.root.id, body, headers), 409, CONFLICT(headers));
        }
        expect(await linkCount(row.id)).toBe(pick(w).length);
        await expectNothingWritten(before, w);
      });

      it('refuses when the move starts from a subtask that carries all the tasks', async () => {
        const w = await world();
        const grandchild = await insertTask(w.source.id, w.writer.id, { parentId: w.child.id });
        await multi(w, owner, kind, [w.child.id, grandchild.id]);
        const before = await snapshot();
        for (const headers of HEADERS) {
          await expectError(await previewOf(w, w.child.id, headers), 409, CONFLICT(headers));
          await expectError(
            await move(w, w.child.id, { projectId: w.destination.id, fingerprint: STALE }, headers),
            409,
            CONFLICT(headers),
          );
        }
        expect(await snapshot()).toBe(before);
        expect(blobCalls()).toBe(0);
      });

      it('still refuses a partial set: one task moves, the other stays behind', async () => {
        const w = await world();
        await multi(w, owner, kind, [w.child.id, w.sibling.id]);
        const before = await snapshot();
        for (const headers of HEADERS) {
          await expectError(await previewOf(w, w.child.id, headers), 409, CONFLICT(headers));
          await expectError(
            await move(w, w.child.id, { projectId: w.destination.id, fingerprint: STALE }, headers),
            409,
            CONFLICT(headers),
          );
        }
        expect(await snapshot()).toBe(before);
      });
    });
  });

  describe('precedence around the single-task guard', () => {
    it('an unreadable inventory asset keeps the generic 403 and discloses nothing', async () => {
      const w = await world();
      await multi(w, 'null', 'file', [w.root.id, w.child.id]);
      const hidden = await plain(w, 'secret name', w.sibling.id);
      await hide(w, hidden.id);
      const before = await snapshot();
      for (const response of [
        await previewOf(w, w.root.id),
        await move(w, w.root.id, { projectId: w.destination.id }),
        await move(w, w.root.id, { projectId: w.destination.id, fingerprint: STALE }),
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

    it('the existing task, destination and validation refusals come first', async () => {
      const w = await world();
      await multi(w, 'recorded', 'file', [w.root.id, w.child.id]);
      const reader = await createActor();
      await seedProjectAccess(w.source.id, [{ ...reader, level: 'read' }]);
      const readOnly = await insertProject();
      await seedProjectAccess(readOnly.id, [{ ...w.writer, level: 'read' }]);
      const before = await snapshot();
      await expectError(await previewOf(w, w.root.id, CONTRACT, reader), 403, 'FORBIDDEN');
      await expectError(
        await move(w, w.root.id, { projectId: w.destination.id }, CONTRACT, reader),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await previewOf(w, w.root.id, CONTRACT, w.writer, w.source.id),
        400,
        'INVALID_REFERENCE',
      );
      await expectError(
        await move(w, w.root.id, { projectId: w.source.id }),
        400,
        'INVALID_REFERENCE',
      );
      await expectError(
        await previewOf(w, w.root.id, CONTRACT, w.writer, readOnly.id),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await move(w, w.root.id, { projectId: readOnly.id, fingerprint: STALE }),
        403,
        'FORBIDDEN',
      );
      await expectError(
        await move(w, w.root.id, { projectId: w.destination.id, extra: true }),
        400,
        'VALIDATION_ERROR',
      );
      await db.update(tasks).set({ status: 'archived' }).where(eq(tasks.id, w.root.id));
      const archived = await snapshot();
      await expectError(await previewOf(w, w.root.id), 409, 'TASK_ARCHIVED');
      await expectError(
        await move(w, w.root.id, { projectId: w.destination.id }),
        409,
        'TASK_ARCHIVED',
      );
      expect(await snapshot()).toBe(archived);
      expect(archived).not.toBe(before);
    });

    it('a multi-task asset elsewhere in the project does not block a move that does not carry it', async () => {
      const w = await world();
      const other = await insertTask(w.source.id, w.writer.id);
      const another = await insertTask(w.source.id, w.writer.id);
      const row = await multi(w, 'recorded', 'file', [other.id, another.id]);
      const bare = await insertTask(w.source.id, w.writer.id);
      expect((await move(w, bare.id, { projectId: w.destination.id })).status).toBe(200);
      expect(await ownerOf(row.id)).toBe(w.source.id);
    });
  });

  describe('single-task and project-only behavior is unchanged', () => {
    it('previews and moves one single-task asset per task of the subtree, with owners', async () => {
      const w = await world();
      const own = await plain(w, 'own', w.root.id);
      const inner = await plain(w, 'inner', w.child.id);
      const free = await plain(w, 'free project asset');
      const preview = await previewOf(w, w.root.id);
      expect(preview.status).toBe(200);
      const { fingerprint, assets: listed } = (await preview.json()) as {
        fingerprint: string;
        assets: { name: string }[];
      };
      expect(listed.map((item) => item.name)).toEqual(['inner', 'own']);
      // No fingerprint, and a stale one, keep their existing answers.
      await expectError(
        await move(w, w.root.id, { projectId: w.destination.id }),
        409,
        'ASSETS_CONFIRMATION_REQUIRED',
      );
      await expectError(
        await move(w, w.root.id, { projectId: w.destination.id, fingerprint: STALE }),
        409,
        'LIFECYCLE_STALE',
      );
      expect((await move(w, w.root.id, { projectId: w.destination.id, fingerprint })).status).toBe(
        200,
      );
      for (const row of [own, inner]) expect(await ownerOf(row.id)).toBe(w.destination.id);
      expect(await ownerOf(free.id)).toBe(w.source.id);
      for (const task of [w.root, w.child, w.sibling])
        expect((await db.select().from(tasks).where(eq(tasks.id, task.id)))[0]?.projectId).toBe(
          w.destination.id,
        );
    });

    it('moves an asset-free task and, without the contract header, a single-task one', async () => {
      const w = await world();
      const bare = await insertTask(w.source.id, w.writer.id);
      expect((await move(w, bare.id, { projectId: w.destination.id }, {})).status).toBe(200);
      const own = await plain(w, 'own', w.root.id);
      const { fingerprint } = (await (await previewOf(w, w.root.id)).json()) as {
        fingerprint: string;
      };
      expect(
        (await move(w, w.root.id, { projectId: w.destination.id, fingerprint }, {})).status,
      ).toBe(200);
      expect(await ownerOf(own.id)).toBe(w.destination.id);
    });
  });
});

describe('project deletion and reassignment', () => {
  const previewOf = (w: World, headers: Record<string, string> = CONTRACT) =>
    call(`/projects/${w.source.id}/deletion-preview`, w.admin, 'GET', undefined, headers);
  const remove = (
    w: World,
    body?: unknown,
    headers: Record<string, string> = CONTRACT,
    who: Actor = w.admin,
  ) => call(`/projects/${w.source.id}`, who, 'DELETE', body, headers);
  async function expectNothingWritten(before: string, w: World) {
    expect(await snapshot()).toBe(before);
    expect(blobCalls()).toBe(0);
    expect(await db.select().from(projects).where(eq(projects.id, w.source.id))).toHaveLength(1);
    for (const task of [w.root, w.child, w.sibling])
      expect(await db.select().from(tasks).where(eq(tasks.id, task.id))).toHaveLength(1);
  }

  describe.each(OWNERS)('multi-task asset, %s', (_label, owner) => {
    describe.each(['file', 'link'] as const)('%s asset', (kind) => {
      it('refuses the preview with the association conflict and writes nothing', async () => {
        const w = await world();
        await multi(w, owner, kind, [w.child.id, w.sibling.id]);
        await plain(w, 'free');
        await plain(w, 'linked', w.root.id);
        const before = await snapshot();
        for (const headers of HEADERS)
          await expectError(await previewOf(w, headers), 409, CONFLICT(headers));
        await expectNothingWritten(before, w);
      });

      it('refuses every confirmation, whatever the choice or transfer selection', async () => {
        const w = await world();
        const row = await multi(w, owner, kind, [w.child.id, w.sibling.id]);
        const free = await plain(w, 'free');
        const linked = await plain(w, 'linked', w.root.id);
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
        for (const headers of HEADERS)
          for (const body of bodies)
            await expectError(await remove(w, body, headers), 409, CONFLICT(headers));
        // A missing or malformed fingerprint is still the existing validation error, not a way past.
        for (const body of [{ assets: 'delete' }, { assets: 'delete', fingerprint: 'nope' }])
          await expectError(await remove(w, body), 400, 'VALIDATION_ERROR');
        expect(await linkCount(row.id)).toBe(2);
        await expectNothingWritten(before, w);
      });

      it('refuses a multi-task asset linked to the root and a subtask', async () => {
        const w = await world();
        await multi(w, owner, kind, [w.root.id, w.child.id]);
        const before = await snapshot();
        await expectError(await previewOf(w), 409, 'ASSET_ASSOCIATION_CONFLICT');
        await expectError(
          await remove(w, { assets: 'delete', fingerprint: STALE }),
          409,
          'ASSET_ASSOCIATION_CONFLICT',
        );
        await expectNothingWritten(before, w);
      });
    });
  });

  describe('precedence around the single-task guard', () => {
    it('an unreadable inventory asset keeps the generic 403 and discloses nothing', async () => {
      const w = await world();
      await multi(w, 'null', 'file', [w.child.id, w.sibling.id]);
      const hidden = await plain(w, 'secret name');
      await hide(w, hidden.id);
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
      await multi(w, 'recorded', 'file', [w.child.id, w.sibling.id]);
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

    it('an invalid or unauthorized destination and the access checks come first', async () => {
      const w = await world();
      const row = await multi(w, 'null', 'file', [w.child.id, w.sibling.id]);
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
      await expectNothingWritten(before, w);
    });

    it('a multi-task asset of another project does not block this project', async () => {
      const w = await world();
      const elsewhere = await insertProject();
      const a = await insertTask(elsewhere.id, w.writer.id);
      const b = await insertTask(elsewhere.id, w.writer.id);
      const row = await insertAsset(w.writer.id, { projectId: elsewhere.id, kind: 'file' });
      for (const task of [a, b])
        await insertLink({ taskId: task.id, assetId: row.id, createdBy: w.writer.id });
      expect((await remove(w)).status).toBe(204);
      expect(await db.select().from(assets).where(eq(assets.id, row.id))).toHaveLength(1);
      expect(await linkCount(row.id)).toBe(2);
    });
  });

  describe('single-task and project-only behavior is unchanged', () => {
    it('previews, deletes and reassigns single-task and project-only inventories', async () => {
      const w = await world();
      const free = await plain(w, 'free');
      const linked = await plain(w, 'linked', w.root.id);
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
      for (const id of [free.id, linked.id]) expect(await ownerOf(id)).toBe(w.destination.id);
      expect(await db.select().from(assets).where(eq(assets.id, doomed.id))).toEqual([]);
      expect(vi.mocked(fileStore.del).mock.calls.map(([path]) => path)).toEqual([
        doomed.blobPathname,
      ]);
      expect(await db.select().from(projects).where(eq(projects.id, w.source.id))).toEqual([]);
    });

    it('deletes everything, with and without the contract header', async () => {
      const w = await world();
      await plain(w, 'free');
      await plain(w, 'linked', w.root.id);
      const { fingerprint } = (await (await previewOf(w)).json()) as { fingerprint: string };
      expect((await remove(w, { assets: 'delete', fingerprint })).status).toBe(204);
      expect(await db.select().from(assets)).toEqual([]);
      const second = await world();
      expect((await remove(second, undefined, {})).status).toBe(204);
    });
  });
});
