import { eq } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assetDetailSchema,
  assetDetailV2Schema,
  assetsSchema,
  projectAssetSchema,
  projectAssetsSchema,
  projectAssetsV2Schema,
} from 'shared';

vi.mock('../lib/files', async (original) => ({
  ...(await original<typeof import('../lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), put: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
// The capability helpers are spied (not replaced) to prove the builders always compute them.
vi.mock('../authz', async (original) => {
  const module = await original<typeof import('../authz')>();
  return {
    ...module,
    renamableAssetIds: vi.fn(module.renamableAssetIds),
    taskLinkedAssetIds: vi.fn(module.taskLinkedAssetIds),
    otherAssociationLinkIds: vi.fn(module.otherAssociationLinkIds),
  };
});
import { createApp } from '../app';
import { otherAssociationLinkIds, renamableAssetIds, taskLinkedAssetIds } from '../authz';
import { getDb, getSql } from '../db/client';
import { assets, itemTeams, projectAssets, projects, tasks } from '../db/schema';
import * as auditModule from '../lib/audit';
import * as topology from '../services/task-topology';
import { fileStore, type FileStore } from '../lib/files';
import { useLinkAsCover } from '../services/assets';
import { updateProject } from '../services/projects';
import { updateTask } from '../services/tasks';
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
import { holdTransaction, waitForWaiters } from '../test/locks';
import { seedProjectAccess, seedTeam } from '../test/project-access';

// First correction cycle: clear omissions found by the independent review (disagreeing rename,
// cover authority after the fetch, project-first global delete, wrappers, capability computation).
// The three contract contradictions the review also found are deliberately not asserted here.
const db = getDb();
const app = createApp();
type Actor = Awaited<ReturnType<typeof createActor>>;
const call = (
  path: string,
  who: Actor | undefined,
  method = 'GET',
  data?: unknown,
  headers: Record<string, string> = CONTRACT,
) => apiRequest(app, path, { method, token: who?.token, data, headers });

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
  const admin = await createActor({ isAdmin: true });
  const source = await insertProject();
  const dest = await insertProject();
  for (const project of [source, dest]) await seedProjectAccess(project.id, [writer, admin]);
  return { writer, admin, source, dest };
}
const stored = async (id: string) => (await db.select().from(assets).where(eq(assets.id, id)))[0]!;

describe('F1: rename refuses ownership conflicts before any write', () => {
  const disagreeing = async (w: Awaited<ReturnType<typeof world>>, owner: string | null) => {
    const asset = await insertAsset(w.writer.id, {
      projectId: owner,
      kind: 'file',
      name: 'before.pdf',
    });
    for (const project of [w.source, w.dest])
      await insertLink({ projectId: project.id, assetId: asset.id, createdBy: w.writer.id });
    return asset;
  };

  it('a null-owner asset with associations in two projects: 409, nothing written or audited', async () => {
    const w = await world();
    const asset = await disagreeing(w, null);
    const before = await snapshot();
    const response = await call(`/assets/${asset.id}`, w.writer, 'PATCH', { name: 'after' });
    await expectError(response, 409, 'ASSET_ASSOCIATION_CONFLICT');
    expect(await snapshot()).toBe(before);
    expect((await stored(asset.id)).name).toBe('before.pdf');
  });

  it('a client that did not opt in gets the generic conflict with the same status', async () => {
    const w = await world();
    const asset = await disagreeing(w, null);
    const before = await snapshot();
    await expectError(
      await call(`/assets/${asset.id}`, w.writer, 'PATCH', { name: 'after' }, {}),
      409,
      'CONFLICT',
    );
    expect(await snapshot()).toBe(before);
  });

  it('a recorded owner that an association contradicts is refused as well', async () => {
    const w = await world();
    const asset = await disagreeing(w, w.source.id);
    const before = await snapshot();
    await expectError(
      await call(`/assets/${asset.id}`, w.writer, 'PATCH', { name: 'after' }),
      409,
      'ASSET_ASSOCIATION_CONFLICT',
    );
    expect(await snapshot()).toBe(before);
  });

  it('a task link of another project than the recorded owner is refused', async () => {
    const w = await world();
    const task = await insertTask(w.dest.id, w.writer.id);
    const asset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
    await insertLink({ taskId: task.id, assetId: asset.id, createdBy: w.writer.id });
    const before = await snapshot();
    await expectError(
      await call(`/assets/${asset.id}`, w.writer, 'PATCH', { name: 'after' }),
      409,
      'ASSET_ASSOCIATION_CONFLICT',
    );
    expect(await snapshot()).toBe(before);
  });

  it('the earlier refusals keep their precedence: unreadable, read-only, archived', async () => {
    const w = await world();
    const asset = await disagreeing(w, null);
    const outsider = await createActor();
    const reader = await createActor();
    // Reads the first project only, so write fails on its own association before ownership counts.
    await seedProjectAccess(w.source.id, [{ ...reader, level: 'read' }]);
    await seedProjectAccess(w.dest.id, [{ ...reader, level: 'read' }]);
    const before = await snapshot();
    await expectError(
      await call(`/assets/${asset.id}`, outsider, 'PATCH', { name: 'after' }),
      404,
      'NOT_FOUND',
    );
    await expectError(
      await call(`/assets/${asset.id}`, reader, 'PATCH', { name: 'after' }),
      403,
      'FORBIDDEN',
    );
    const task = await insertTask(w.source.id, w.writer.id, { status: 'archived' });
    await insertLink({ taskId: task.id, assetId: asset.id, createdBy: w.writer.id });
    const archived = await snapshot();
    await expectError(
      await call(`/assets/${asset.id}`, w.writer, 'PATCH', { name: 'after' }),
      409,
      'TASK_ARCHIVED',
    );
    expect(await snapshot()).toBe(archived);
    expect(before).not.toBe(archived);
  });

  it('a consistent recorded owner still renames: name only, bytes, pathname and links kept', async () => {
    const w = await world();
    const asset = await insertAsset(w.writer.id, {
      projectId: w.source.id,
      kind: 'file',
      name: 'before.pdf',
    });
    const link = await insertLink({
      projectId: w.source.id,
      assetId: asset.id,
      createdBy: w.writer.id,
      tags: ['t'],
    });
    const response = await call(`/assets/${asset.id}`, w.writer, 'PATCH', { name: 'after.pdf' });
    expect(response.status).toBe(200);
    const row = await stored(asset.id);
    expect(row).toEqual({ ...asset, name: 'after.pdf' });
    const [after] = await db.select().from(projectAssets).where(eq(projectAssets.id, link.id));
    expect(after).toEqual(link);
  });
});

describe('F2: cover creation re-checks the source link after the fetch', () => {
  /** The fetch runs between the pre-check and the transaction; `change` commits during it. */
  async function cover(
    w: Awaited<ReturnType<typeof world>>,
    linkId: string,
    change: () => Promise<void>,
  ) {
    const put = vi.fn().mockResolvedValue(undefined);
    const del = vi.fn().mockResolvedValue(undefined);
    let failure: { status: number; code: string } | undefined;
    try {
      await useLinkAsCover(w.writer.me, linkId, {
        store: { put, del } as unknown as FileStore,
        fetchImage: async () => {
          await change();
          return { contentType: 'image/png' as const, bytes: Buffer.from('png') };
        },
      });
    } catch (error) {
      const { status, code } = error as { status: number; code: string };
      failure = { status, code };
    }
    return { put, del, failure };
  }
  const fixture = async () => {
    const w = await world();
    const asset = await insertAsset(w.admin.id, { projectId: w.source.id, name: 'logo' });
    const link = await insertLink({
      projectId: w.source.id,
      assetId: asset.id,
      createdBy: w.admin.id,
    });
    return { w, asset, link };
  };
  const uploadedPathname = (put: ReturnType<typeof vi.fn>) => put.mock.calls[0]![0] as string;

  it('read lost during the fetch: generic 404, no asset, link, cover or audit, file cleaned once', async () => {
    const { w, link } = await fixture();
    const before = await snapshot();
    const { put, del, failure } = await cover(w, link.id, async () => {
      await db
        .update(projectAssets)
        .set({ teamOverride: true })
        .where(eq(projectAssets.id, link.id));
    });
    expect(failure).toEqual({ status: 404, code: 'NOT_FOUND' });
    // The revocation itself is the only committed change.
    const after = JSON.parse(await snapshot()) as { assets: unknown[]; audit: number };
    expect(after.assets).toHaveLength((JSON.parse(before) as { assets: unknown[] }).assets.length);
    expect(after.audit).toBe((JSON.parse(before) as { audit: number }).audit);
    expect(
      (await db.select().from(projects).where(eq(projects.id, w.source.id)))[0]!.coverLinkId,
    ).toBeNull();
    expect(
      await db
        .select()
        .from(assets)
        .where(eq(assets.blobPathname, uploadedPathname(put))),
    ).toEqual([]);
    expect(put).toHaveBeenCalledOnce();
    expect(del).toHaveBeenCalledOnce();
    expect(del).toHaveBeenCalledWith(uploadedPathname(put));
  });

  it('write lost but read kept: 403, the same cleanup, nothing created', async () => {
    const { w, link } = await fixture();
    const { put, del, failure } = await cover(w, link.id, async () => {
      const team = await seedTeam([w.writer]);
      await db.insert(itemTeams).values({
        resourceType: 'asset_link',
        resourceId: link.id,
        teamId: team,
        level: 'read',
      });
      await db
        .update(projectAssets)
        .set({ teamOverride: true })
        .where(eq(projectAssets.id, link.id));
    });
    expect(failure).toEqual({ status: 403, code: 'FORBIDDEN' });
    expect(
      (await db.select().from(projects).where(eq(projects.id, w.source.id)))[0]!.coverLinkId,
    ).toBeNull();
    expect(
      await db
        .select()
        .from(assets)
        .where(eq(assets.blobPathname, uploadedPathname(put))),
    ).toEqual([]);
    expect(del).toHaveBeenCalledOnce();
    expect(del).toHaveBeenCalledWith(uploadedPathname(put));
  });

  it('authorization unchanged: the cover is created, the link stays, nothing is cleaned', async () => {
    const { w, link } = await fixture();
    const { put, del, failure } = await cover(w, link.id, async () => undefined);
    expect(failure).toBeUndefined();
    const [project] = await db.select().from(projects).where(eq(projects.id, w.source.id));
    expect(project!.coverLinkId).not.toBeNull();
    const [created] = await db
      .select()
      .from(assets)
      .where(eq(assets.blobPathname, uploadedPathname(put)));
    expect(created).toMatchObject({ projectId: w.source.id, uploadedBy: w.writer.id });
    expect(await db.select().from(projectAssets).where(eq(projectAssets.id, link.id))).toHaveLength(
      1,
    );
    expect(del).not.toHaveBeenCalled();
  });

  it('a source moved during the fetch still reports the generic conflict and cleans up once', async () => {
    const { w, link } = await fixture();
    const { del, failure } = await cover(w, link.id, async () => {
      await db
        .update(projectAssets)
        .set({ projectId: w.dest.id })
        .where(eq(projectAssets.id, link.id));
    });
    expect(failure).toEqual({ status: 409, code: 'CONFLICT' });
    expect(del).toHaveBeenCalledOnce();
  });
});

// The wait helper gives up after 5 s, so the test timeout is longer: a failure never leaks a held lock.
describe(
  'F3: global delete takes the project rows before the task, asset and link rows',
  { timeout: 20_000 },
  () => {
    /**
     * Holds `projectId`, starts the delete and, while it waits, probes the rows that the order puts
     * after projects: none may be locked yet. Releasing the holder lets the delete commit.
     */
    async function deleteBehindProject(
      projectId: string,
      who: Actor,
      assetId: string,
      laterRows: { table: 'assets' | 'tasks' | 'project_assets'; id: string }[],
    ) {
      const held = await holdTransaction(
        (sql) => sql`select id from projects where id = ${projectId} for update`,
      );
      const deleting = call(`/assets/${assetId}`, who, 'DELETE');
      const probe = postgres(process.env.DATABASE_URL_TEST!, { max: 1 });
      const locked: string[] = [];
      try {
        await waitForWaiters(1, 'row', held);
        for (const { table, id } of laterRows)
          try {
            await probe.begin(
              (sql) => sql`select id from ${sql(table)} where id = ${id} for update nowait`,
            );
          } catch (error) {
            if ((error as { code?: string }).code !== '55P03') throw error;
            locked.push(`${table}:${id}`);
          }
      } finally {
        await probe.end();
        await held.release();
      }
      return { locked, response: await deleting };
    }

    it('a project-linked cover waits on its project; the asset and link are free meanwhile', async () => {
      const w = await world();
      const asset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
      const link = await insertLink({
        projectId: w.source.id,
        assetId: asset.id,
        createdBy: w.writer.id,
      });
      await db.update(projects).set({ coverLinkId: link.id }).where(eq(projects.id, w.source.id));
      const { locked, response } = await deleteBehindProject(w.source.id, w.writer, asset.id, [
        { table: 'assets', id: asset.id },
        { table: 'project_assets', id: link.id },
      ]);
      expect(locked).toEqual([]);
      expect(response.status).toBe(204);
      expect(await db.select().from(assets).where(eq(assets.id, asset.id))).toEqual([]);
      expect(await db.select().from(projectAssets).where(eq(projectAssets.id, link.id))).toEqual(
        [],
      );
      expect(
        (await db.select().from(projects).where(eq(projects.id, w.source.id)))[0]!.coverLinkId,
      ).toBeNull();
      expect(fileStore.del).toHaveBeenCalledOnce();
    });

    it('a task-linked asset waits on the task project before the task, asset and link rows', async () => {
      const w = await world();
      const task = await insertTask(w.source.id, w.writer.id);
      const asset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
      const link = await insertLink({ taskId: task.id, assetId: asset.id, createdBy: w.writer.id });
      const { locked, response } = await deleteBehindProject(w.source.id, w.writer, asset.id, [
        { table: 'tasks', id: task.id },
        { table: 'assets', id: asset.id },
        { table: 'project_assets', id: link.id },
      ]);
      expect(locked).toEqual([]);
      expect(response.status).toBe(204);
      expect(await db.select().from(assets).where(eq(assets.id, asset.id))).toEqual([]);
      expect((await db.select().from(tasks).where(eq(tasks.id, task.id)))[0]).toBeDefined();
      expect(fileStore.del).toHaveBeenCalledOnce();
    });

    it('the recorded owner project is locked first even when no link belongs to it any more', async () => {
      const w = await world();
      const asset = await insertAsset(w.writer.id, { projectId: w.dest.id, kind: 'file' });
      const link = await insertLink({
        projectId: w.source.id,
        assetId: asset.id,
        createdBy: w.writer.id,
      });
      const { locked, response } = await deleteBehindProject(w.dest.id, w.writer, asset.id, [
        { table: 'assets', id: asset.id },
        { table: 'project_assets', id: link.id },
      ]);
      expect(locked).toEqual([]);
      expect(response.status).toBe(204);
    });

    it('the blob is deleted only after the deletion is committed and visible to another connection', async () => {
      const w = await world();
      const asset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
      await insertLink({ projectId: w.source.id, assetId: asset.id, createdBy: w.writer.id });
      const probe = postgres(process.env.DATABASE_URL_TEST!, { max: 1 });
      let committedBeforeBlob = false;
      vi.mocked(fileStore.del).mockImplementation(async () => {
        const [row] = await probe`select count(*)::int as n from assets where id = ${asset.id}`;
        committedBeforeBlob = row!.n === 0;
      });
      try {
        expect((await call(`/assets/${asset.id}`, w.writer, 'DELETE')).status).toBe(204);
      } finally {
        await probe.end();
      }
      expect(committedBeforeBlob).toBe(true);
    });

    it('refusals keep their codes and write nothing: hidden, not the uploader, archived', async () => {
      const w = await world();
      const outsider = await createActor();
      const task = await insertTask(w.source.id, w.writer.id, { status: 'archived' });
      const asset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
      await insertLink({ taskId: task.id, assetId: asset.id, createdBy: w.writer.id });
      const before = await snapshot();
      await expectError(await call(`/assets/${asset.id}`, outsider, 'DELETE'), 404, 'NOT_FOUND');
      await expectError(
        await call(`/assets/${asset.id}`, w.writer, 'DELETE'),
        409,
        'TASK_ARCHIVED',
      );
      const peer = await createActor();
      await seedProjectAccess(w.source.id, [peer]);
      const second = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
      await insertLink({ projectId: w.source.id, assetId: second.id, createdBy: w.writer.id });
      const afterSecond = await snapshot();
      await expectError(await call(`/assets/${second.id}`, peer, 'DELETE'), 403, 'FORBIDDEN');
      expect(await snapshot()).toBe(afterSecond);
      expect(before).not.toBe(afterSecond);
      expect(fileStore.del).not.toHaveBeenCalled();
    });

    it('a project writer of a different project is not blocked by a held unrelated project', async () => {
      const w = await world();
      const unrelated = await insertProject();
      const asset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
      await insertLink({ projectId: w.source.id, assetId: asset.id, createdBy: w.writer.id });
      const held = await holdTransaction(
        (sql) => sql`select id from projects where id = ${unrelated.id} for update`,
      );
      try {
        expect((await call(`/assets/${asset.id}`, w.writer, 'DELETE')).status).toBe(204);
      } finally {
        await held.release();
      }
    });
  },
);

describe('wrappers: participating writers map the constrained database errors', () => {
  /** A driver-shaped error: error-mapping coverage only, not a live enforcement trigger. */
  const constrained = (constraint: string) =>
    Object.assign(new Error('Failed query'), {
      cause: { code: '23514', constraint_name: constraint },
    });

  it('a cover update fails with the generic conflict and writes nothing', async () => {
    const w = await world();
    const asset = await insertAsset(w.writer.id, {
      projectId: w.source.id,
      kind: 'file',
      contentType: 'image/png',
    });
    const link = await insertLink({
      projectId: w.source.id,
      assetId: asset.id,
      createdBy: w.writer.id,
    });
    const before = await snapshot();
    vi.spyOn(auditModule, 'audit').mockRejectedValue(constrained('asset_owner_consistency'));
    await expect(
      updateProject(w.writer.me, w.source.id, { coverLinkId: link.id }),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    vi.restoreAllMocks();
    expect(await snapshot()).toBe(before);
  });

  it('parent and status updates fail with the generic conflict and write nothing', async () => {
    const w = await world();
    const parent = await insertTask(w.source.id, w.writer.id);
    const task = await insertTask(w.source.id, w.writer.id);
    const before = await snapshot();
    // Both reads run inside the topology transaction, before the task is written.
    const walk = vi.spyOn(topology, 'ancestorIds');
    walk.mockRejectedValue(constrained('asset_owner_consistency'));
    await expect(updateTask(w.writer.me, task.id, { parentId: parent.id })).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
    });
    walk.mockRestore();
    const descendants = vi.spyOn(topology, 'descendantIds');
    descendants.mockRejectedValue(constrained('assets_owner_required'));
    await expect(updateTask(w.writer.me, task.id, { status: 'done' })).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
    });
    descendants.mockRestore();
    expect(await snapshot()).toBe(before);
  });

  it('unrelated task and project edits stay plain: the same error is not remapped', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    const error = constrained('asset_owner_consistency');
    const before = await snapshot();
    vi.spyOn(auditModule, 'audit').mockRejectedValue(error);
    await expect(updateProject(w.writer.me, w.source.id, { name: 'renamed' })).rejects.toBe(error);
    vi.restoreAllMocks();
    expect(await snapshot()).toBe(before);
    expect(task.id).toBeTruthy();
  });
});

describe('capabilities are always computed and sent only to opted-in clients', () => {
  async function listing() {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    const projectAsset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
    await insertLink({ projectId: w.source.id, assetId: projectAsset.id, createdBy: w.writer.id });
    const taskAsset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
    await insertLink({ taskId: task.id, assetId: taskAsset.id, createdBy: w.writer.id });
    return { w, task, projectAsset, taskAsset };
  }

  it('without the header the helpers still run and the old strict shapes are returned', async () => {
    const { w, task, projectAsset } = await listing();
    vi.mocked(renamableAssetIds).mockClear();
    vi.mocked(taskLinkedAssetIds).mockClear();
    vi.mocked(otherAssociationLinkIds).mockClear();
    const projectList = await call(
      `/projects/${w.source.id}/assets`,
      w.writer,
      'GET',
      undefined,
      {},
    );
    const parsed = projectAssetsSchema.parse(await projectList.json());
    for (const item of parsed.items) {
      expect(item).not.toHaveProperty('canDetach');
      expect(item).not.toHaveProperty('canMove');
      expect(item.asset).not.toHaveProperty('canRename');
    }
    expect(renamableAssetIds).toHaveBeenCalled();
    expect(taskLinkedAssetIds).toHaveBeenCalled();
    expect(otherAssociationLinkIds).toHaveBeenCalled();
    const taskList = await call(`/tasks/${task.id}/assets`, w.writer, 'GET', undefined, {});
    for (const item of projectAssetsSchema.parse(await taskList.json()).items)
      expect(item).not.toHaveProperty('canDetach');
    const detail = await call(`/assets/${projectAsset.id}`, w.writer, 'GET', undefined, {});
    expect(assetDetailSchema.parse(await detail.json())).not.toHaveProperty('canRename');
    const picker = await call('/assets', w.writer, 'GET', undefined, {});
    for (const item of assetsSchema.parse(await picker.json()).items)
      expect(item).not.toHaveProperty('canRename');
  });

  it('with the header the same values are emitted, concurrently with old clients', async () => {
    const { w, projectAsset, taskAsset } = await listing();
    const [modern, old] = await Promise.all([
      call(`/projects/${w.source.id}/assets`, w.writer),
      call(`/projects/${w.source.id}/assets`, w.writer, 'GET', undefined, {}),
    ]);
    const items = projectAssetsV2Schema.parse(await modern.json()).items;
    expect(items.every((item) => item.asset.canRename)).toBe(true);
    expect(items.find((item) => item.asset.id === projectAsset.id)!.canMove).toBe(true);
    expect(items.find((item) => item.asset.id === taskAsset.id)!.canDetach).toBe(true);
    for (const item of projectAssetsSchema.parse(await old.json()).items)
      expect(projectAssetSchema.safeParse(item).success).toBe(true);
    const detail = await call(`/assets/${projectAsset.id}`, w.writer);
    expect(assetDetailV2Schema.parse(await detail.json()).canRename).toBe(true);
  });
});
