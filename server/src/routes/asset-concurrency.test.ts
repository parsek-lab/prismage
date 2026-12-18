import { randomUUID } from 'node:crypto';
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
import { registerPendingUpload } from '../services/assets';
import { assertEmptyDb, resetDb } from '../test/db';
import { insertAsset, insertLink, insertProject, insertTask } from '../test/assets';
import { apiRequest, createActor } from '../test/http';
import { holdRowLock, holdTopologyLock, waitForWaiters } from '../test/locks';
import { seedProjectAccess } from '../test/project-access';

// Separate connections and barriers on the topology lock: the operations really queue inside
// PostgreSQL, and the assertions read committed rows, not mocks. `race` starts the operations in
// the given order, each already blocked behind the held lock, then releases them together.
const db = getDb();
const app = createApp();
type Actor = Awaited<ReturnType<typeof createActor>>;
const CONTRACT = { 'X-Prismage-Asset-Contract': '1' };
const call = async (path: string, who: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data, headers: CONTRACT });

beforeAll(async () => {
  await assertEmptyDb();
});
afterEach(async () => {
  vi.clearAllMocks();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

async function race<T>(operations: (() => Promise<T>)[]): Promise<T[]> {
  const held = await holdTopologyLock();
  const running: Promise<T>[] = [];
  try {
    for (const [index, operation] of operations.entries()) {
      running.push(operation());
      await waitForWaiters(index + 1, 'topology');
    }
  } finally {
    await held.release();
  }
  return Promise.all(running);
}
const codeOf = async (response: Response) =>
  response.status < 400
    ? response.status
    : ((await response.json()) as { error: { code: string } }).error.code;

async function world() {
  const writer = await createActor();
  const admin = await createActor({ isAdmin: true });
  const source = await insertProject();
  const destination = await insertProject();
  for (const project of [source, destination]) await seedProjectAccess(project.id, [writer, admin]);
  return { writer, admin, source, destination };
}
type World = Awaited<ReturnType<typeof world>>;

/** A pending upload registered for `projectId`, ready to be completed by its uploader. */
async function pendingUpload(w: World, projectId: string, taskId?: string) {
  const id = randomUUID();
  const pathname = `assets/${id}/late.pdf`;
  await registerPendingUpload(w.writer.me, pathname, {
    projectId,
    name: 'late.pdf',
    ...(taskId ? { taskId } : {}),
  });
  vi.mocked(fileStore.head).mockResolvedValue({
    pathname,
    size: 5,
    contentType: 'application/pdf',
  });
  return id;
}
const complete = (w: World, id: string, projectId: string, taskId?: string) =>
  call(`/assets/${id}/complete`, w.writer, 'POST', { projectId, ...(taskId ? { taskId } : {}) });

/** Every association of an owned asset belongs to the owner project. */
async function expectConsistent() {
  const rows = await db
    .select({ link: projectAssets, asset: assets, taskProject: tasks.projectId })
    .from(projectAssets)
    .innerJoin(assets, eq(assets.id, projectAssets.assetId))
    .leftJoin(tasks, eq(tasks.id, projectAssets.taskId));
  for (const { link, asset, taskProject } of rows)
    if (asset.projectId) expect(link.projectId ?? taskProject).toBe(asset.projectId);
}

describe('completion against lifecycle operations, in both queue orders', () => {
  for (const order of ['completion first', 'lifecycle first'] as const) {
    const run = <T>(complete: () => Promise<T>, other: () => Promise<T>) =>
      race(order === 'completion first' ? [complete, other] : [other, complete]);
    const pick = <T>(results: T[], index: 0 | 1) =>
      order === 'completion first' ? results[index === 0 ? 0 : 1]! : results[index === 0 ? 1 : 0]!;

    it(`vs task move (${order})`, async () => {
      const w = await world();
      const task = await insertTask(w.source.id, w.writer.id);
      const id = await pendingUpload(w, w.source.id, task.id);
      const results = await run(
        () => complete(w, id, w.source.id, task.id),
        () => call(`/tasks/${task.id}/move`, w.writer, 'POST', { projectId: w.destination.id }),
      );
      const [done, moved] = [await codeOf(pick(results, 0)), await codeOf(pick(results, 1))];
      if (order === 'completion first') {
        // The upload committed first: the move now carries an asset and needs its confirmation.
        expect([done, moved]).toEqual([200, 'ASSETS_CONFIRMATION_REQUIRED']);
        expect((await db.select().from(tasks).where(eq(tasks.id, task.id)))[0]?.projectId).toBe(
          w.source.id,
        );
        expect((await db.select().from(assets).where(eq(assets.id, id)))[0]).toMatchObject({
          status: 'ready',
          projectId: w.source.id,
        });
      } else {
        // The task moved first: the upload cannot link into it any more and stays pending.
        expect([done, moved]).toEqual(['INVALID_REFERENCE', 200]);
        expect((await db.select().from(assets).where(eq(assets.id, id)))[0]).toMatchObject({
          status: 'pending',
          projectId: w.source.id,
        });
        expect(await db.select().from(projectAssets).where(eq(projectAssets.assetId, id))).toEqual(
          [],
        );
      }
      await expectConsistent();
    });

    it(`vs task deletion (${order})`, async () => {
      const w = await world();
      const task = await insertTask(w.source.id, w.writer.id);
      const id = await pendingUpload(w, w.source.id, task.id);
      const results = await run(
        () => complete(w, id, w.source.id, task.id),
        () => call(`/tasks/${task.id}`, w.writer, 'DELETE'),
      );
      const [done, deleted] = [await codeOf(pick(results, 0)), await codeOf(pick(results, 1))];
      if (order === 'completion first') {
        expect([done, deleted]).toEqual([200, 'ASSETS_CONFIRMATION_REQUIRED']);
        expect(await db.select().from(tasks).where(eq(tasks.id, task.id))).toHaveLength(1);
        expect(
          await db.select().from(projectAssets).where(eq(projectAssets.assetId, id)),
        ).toHaveLength(1);
      } else {
        expect([done, deleted]).toEqual(['INVALID_REFERENCE', 204]);
        expect((await db.select().from(assets).where(eq(assets.id, id)))[0]?.status).toBe(
          'pending',
        );
      }
      await expectConsistent();
    });

    it(`vs project deletion (${order})`, async () => {
      const w = await world();
      const id = await pendingUpload(w, w.source.id);
      const results = await run(
        () => complete(w, id, w.source.id),
        () => call(`/projects/${w.source.id}`, w.admin, 'DELETE'),
      );
      const [done, deleted] = [await codeOf(pick(results, 0)), await codeOf(pick(results, 1))];
      if (order === 'completion first')
        expect([done, deleted]).toEqual([200, 'ASSETS_CONFIRMATION_REQUIRED']);
      // The pending upload blocks the deletion (approved A4); the completion then succeeds.
      else expect([done, deleted]).toEqual([200, 'CONFLICT']);
      expect(await db.select().from(projects).where(eq(projects.id, w.source.id))).toHaveLength(1);
      expect((await db.select().from(assets).where(eq(assets.id, id)))[0]).toMatchObject({
        status: 'ready',
        projectId: w.source.id,
      });
      await expectConsistent();
    });
  }
});

describe('detach against lifecycle operations', () => {
  it('vs a confirmed task move: one wins, the other is stale or retired, owners stay consistent', async () => {
    for (const order of ['detach first', 'move first'] as const) {
      const w = await world();
      const task = await insertTask(w.source.id, w.writer.id);
      const asset = await insertAsset(w.writer.id, { projectId: w.source.id });
      const link = await insertLink({ taskId: task.id, assetId: asset.id, createdBy: w.writer.id });
      const { fingerprint } = (await (
        await call(`/tasks/${task.id}/move-preview?projectId=${w.destination.id}`, w.writer)
      ).json()) as { fingerprint: string };
      const detach = () => call(`/project-assets/${link.id}`, w.writer, 'DELETE');
      const move = () =>
        call(`/tasks/${task.id}/move`, w.writer, 'POST', {
          projectId: w.destination.id,
          fingerprint,
        });
      const [first, second] = await race(
        order === 'detach first' ? [detach, move] : [move, detach],
      );
      const [detached, moved] = order === 'detach first' ? [first!, second!] : [second!, first!];
      const outcome = [await codeOf(detached), await codeOf(moved)];
      if (order === 'detach first') {
        // The inventory became empty: the confirmation is stale and nothing moved.
        expect(outcome).toEqual([204, 'LIFECYCLE_STALE']);
        expect((await db.select().from(tasks).where(eq(tasks.id, task.id)))[0]?.projectId).toBe(
          w.source.id,
        );
        expect((await db.select().from(assets).where(eq(assets.id, asset.id)))[0]?.projectId).toBe(
          w.source.id,
        );
      } else {
        // Task and asset moved together; the detach then ran against the destination.
        expect(outcome).toEqual([204, 200]);
        expect((await db.select().from(assets).where(eq(assets.id, asset.id)))[0]?.projectId).toBe(
          w.destination.id,
        );
        expect(
          (await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)))[0],
        ).toMatchObject({ projectId: w.destination.id, taskId: null });
      }
      await expectConsistent();
      await resetDb();
    }
  });

  it('vs a confirmed task deletion that leaves the assets', async () => {
    for (const order of ['detach first', 'delete first'] as const) {
      const w = await world();
      const task = await insertTask(w.source.id, w.writer.id);
      const asset = await insertAsset(w.writer.id, { projectId: w.source.id });
      const link = await insertLink({ taskId: task.id, assetId: asset.id, createdBy: w.writer.id });
      const { fingerprint } = (await (
        await call(`/tasks/${task.id}/deletion-preview`, w.writer)
      ).json()) as { fingerprint: string };
      const detach = () => call(`/project-assets/${link.id}`, w.writer, 'DELETE');
      const remove = () =>
        call(`/tasks/${task.id}`, w.writer, 'DELETE', { assets: 'leave', fingerprint });
      const results = await race(order === 'detach first' ? [detach, remove] : [remove, detach]);
      const [detached, removed] = order === 'detach first' ? results : [results[1]!, results[0]!];
      expect([await codeOf(detached!), await codeOf(removed!)]).toEqual(
        order === 'detach first' ? [204, 'LIFECYCLE_STALE'] : ['ASSET_UNLINK_RETIRED', 204],
      );
      // Exactly one project link of the owner remains, whichever operation won.
      expect(
        await db.select().from(projectAssets).where(eq(projectAssets.assetId, asset.id)),
      ).toMatchObject([{ id: link.id, projectId: w.source.id, taskId: null }]);
      await resetDb();
    }
  });

  it('waits for a non-participating writer holding the link row', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    const asset = await insertAsset(w.writer.id, { projectId: w.source.id });
    const link = await insertLink({ taskId: task.id, assetId: asset.id, createdBy: w.writer.id });
    const held = await holdRowLock(link.id, 'update', 'project_assets');
    const detaching = call(`/project-assets/${link.id}`, w.writer, 'DELETE');
    try {
      await waitForWaiters(1, 'row', held);
      expect(
        (await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)))[0]?.taskId,
      ).toBe(task.id);
    } finally {
      await held.release();
    }
    expect((await detaching).status).toBe(204);
  });
});

describe('ordinary move, rename and cover against concurrent writers', () => {
  it('a project-link move and a task upload both commit, with consistent owners', async () => {
    for (const order of ['move first', 'upload first'] as const) {
      const w = await world();
      const task = await insertTask(w.source.id, w.writer.id);
      const asset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
      const link = await insertLink({
        projectId: w.source.id,
        assetId: asset.id,
        createdBy: w.writer.id,
      });
      const id = await pendingUpload(w, w.source.id, task.id);
      const move = () =>
        call(`/project-assets/${link.id}/move`, w.writer, 'POST', { projectId: w.destination.id });
      const upload = () => complete(w, id, w.source.id, task.id);
      const results = await race(order === 'move first' ? [move, upload] : [upload, move]);
      expect(await Promise.all(results.map(codeOf))).toEqual([200, 200]);
      expect((await db.select().from(assets).where(eq(assets.id, asset.id)))[0]?.projectId).toBe(
        w.destination.id,
      );
      expect((await db.select().from(assets).where(eq(assets.id, id)))[0]).toMatchObject({
        projectId: w.source.id,
        status: 'ready',
      });
      await expectConsistent();
      await resetDb();
    }
  });

  it('rename and archive serialize: renamed then archived, or archived and the rename refused', async () => {
    for (const order of ['rename first', 'archive first'] as const) {
      const w = await world();
      const task = await insertTask(w.source.id, w.writer.id);
      const asset = await insertAsset(w.writer.id, { projectId: w.source.id, name: 'before' });
      await insertLink({ taskId: task.id, assetId: asset.id, createdBy: w.writer.id });
      const rename = () => call(`/assets/${asset.id}`, w.writer, 'PATCH', { name: 'after' });
      const archive = () => call(`/tasks/${task.id}`, w.writer, 'PATCH', { status: 'archived' });
      const results = await race(order === 'rename first' ? [rename, archive] : [archive, rename]);
      const [renamed, archived] = order === 'rename first' ? results : [results[1]!, results[0]!];
      const name = (await db.select().from(assets).where(eq(assets.id, asset.id)))[0]?.name;
      expect((await db.select().from(tasks).where(eq(tasks.id, task.id)))[0]?.status).toBe(
        'archived',
      );
      expect(await codeOf(archived!)).toBe(200);
      if (order === 'rename first') {
        expect(await codeOf(renamed!)).toBe(200);
        expect(name).toBe('after');
      } else {
        expect(await codeOf(renamed!)).toBe('TASK_ARCHIVED');
        expect(name).toBe('before');
      }
      await resetDb();
    }
  });

  it('a cover change and a move of the same link never leave a foreign cover', async () => {
    for (const order of ['cover first', 'move first'] as const) {
      const w = await world();
      const asset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
      const link = await insertLink({
        projectId: w.source.id,
        assetId: asset.id,
        createdBy: w.writer.id,
      });
      await db.update(assets).set({ contentType: 'image/png' }).where(eq(assets.id, asset.id));
      const cover = () =>
        call(`/projects/${w.source.id}`, w.writer, 'PATCH', { coverLinkId: link.id });
      const move = () =>
        call(`/project-assets/${link.id}/move`, w.writer, 'POST', { projectId: w.destination.id });
      const results = await race(order === 'cover first' ? [cover, move] : [move, cover]);
      const [covered, moved] = order === 'cover first' ? results : [results[1]!, results[0]!];
      expect(await codeOf(moved!)).toBe(200);
      expect(await codeOf(covered!)).toBe(order === 'cover first' ? 200 : 'INVALID_COVER');
      // Cover set first: the move clears it; move first: the cover change was refused.
      expect(
        (await db.select().from(projects).where(eq(projects.id, w.source.id)))[0]?.coverLinkId,
      ).toBeNull();
      await resetDb();
    }
  });
});

describe('preview then a new upload, against the confirmation', () => {
  it('a pending upload registered after the preview blocks the project deletion', async () => {
    const w = await world();
    const asset = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
    await insertLink({ projectId: w.source.id, assetId: asset.id, createdBy: w.writer.id });
    const { fingerprint } = (await (
      await call(`/projects/${w.source.id}/deletion-preview`, w.admin)
    ).json()) as { fingerprint: string };
    const register = async () => {
      await pendingUpload(w, w.source.id);
      return new Response(null, { status: 200 });
    };
    const remove = () =>
      call(`/projects/${w.source.id}`, w.admin, 'DELETE', { assets: 'delete', fingerprint });
    const [, removed] = await race<Response>([register, remove]);
    expect(await codeOf(removed!)).toBe('CONFLICT');
    expect(await db.select().from(projects).where(eq(projects.id, w.source.id))).toHaveLength(1);
    expect(await db.select().from(assets).where(eq(assets.id, asset.id))).toHaveLength(1);
    expect(fileStore.del).not.toHaveBeenCalled();
  });

  it('an upload completing into the task after the preview makes the confirmation stale', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    const kept = await insertAsset(w.writer.id, { projectId: w.source.id, kind: 'file' });
    await insertLink({ taskId: task.id, assetId: kept.id, createdBy: w.writer.id });
    const id = await pendingUpload(w, w.source.id, task.id);
    const { fingerprint } = (await (
      await call(`/tasks/${task.id}/deletion-preview`, w.writer)
    ).json()) as { fingerprint: string };
    const [done, removed] = await race([
      () => complete(w, id, w.source.id, task.id),
      () => call(`/tasks/${task.id}`, w.writer, 'DELETE', { assets: 'delete', fingerprint }),
    ]);
    expect([await codeOf(done!), await codeOf(removed!)]).toEqual([200, 'LIFECYCLE_STALE']);
    // Nothing was deleted: the new asset was never part of the confirmed inventory.
    expect(await db.select().from(tasks).where(eq(tasks.id, task.id))).toHaveLength(1);
    expect(await db.select().from(assets).where(eq(assets.id, kept.id))).toHaveLength(1);
    expect(await db.select().from(assets).where(eq(assets.id, id))).toHaveLength(1);
    expect(fileStore.del).not.toHaveBeenCalled();
  });
});
