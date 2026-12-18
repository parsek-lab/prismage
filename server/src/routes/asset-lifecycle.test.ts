import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/files', async (original) => ({
  ...(await original<typeof import('../lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), put: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { assets, auditLog, itemTeams, projectAssets, projects, tasks } from '../db/schema';
import * as auditModule from '../lib/audit';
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
import { seedProjectAccess, seedTeam } from '../test/project-access';

const db = getDb();
const app = createApp();
type Actor = Awaited<ReturnType<typeof createActor>>;
const call = (path: string, who: Actor, method = 'GET', data?: unknown, headers = {}) =>
  apiRequest(app, path, { method, token: who.token, data, headers });
const json = async <T>(response: Response) => (await response.json()) as T;
type Preview = { fingerprint: string; assets: { id: string; name: string; kind: string }[] };
type ProjectPreview = {
  fingerprint: string;
  freeAssets: Preview['assets'];
  taskLinkedAssets: Preview['assets'];
};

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
  const reader = await createActor();
  const source = await insertProject();
  const destination = await insertProject();
  for (const project of [source, destination])
    await seedProjectAccess(project.id, [admin, writer, { ...reader, level: 'read' }]);
  return { admin, writer, reader, source, destination };
}
type World = Awaited<ReturnType<typeof world>>;

/** A file asset owned by `projectId`, task-linked when a task is given. */
async function asset(
  w: World,
  projectId: string,
  name: string,
  task?: { id: string },
  fields: Partial<typeof assets.$inferInsert> = {},
) {
  const row = await insertAsset(w.writer.id, { projectId, kind: 'file', name, ...fields });
  const link = await insertLink(
    task
      ? { taskId: task.id, assetId: row.id, createdBy: w.writer.id, tags: ['t'] }
      : { projectId, assetId: row.id, createdBy: w.writer.id, tags: ['t'] },
  );
  return { row, link };
}
const blobsOf = (rows: { blobPathname: string | null }[]) =>
  rows.map((row) => row.blobPathname).sort();
const storageTouched = () =>
  vi.mocked(fileStore.del).mock.calls.length + vi.mocked(fileStore.put).mock.calls.length;

describe('task deletion with assets', () => {
  const preview = async (taskId: string, who: Actor) =>
    json<Preview>(await call(`/tasks/${taskId}/deletion-preview`, who, 'GET', undefined, CONTRACT));
  const remove = (
    taskId: string,
    who: Actor,
    body?: unknown,
    headers: Record<string, string> = CONTRACT,
  ) => call(`/tasks/${taskId}`, who, 'DELETE', body, headers);

  it('lists every own asset by its full name, uncapped, and writes nothing', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    const subtask = await insertTask(w.source.id, w.writer.id, { parentId: task.id });
    await asset(w, w.source.id, 'subtask asset', subtask);
    const names: string[] = [];
    for (let index = 0; index < 205; index++) {
      const name = `${String(index).padStart(3, '0')}-${'long'.repeat(60)}`.slice(0, 255);
      names.push(name);
      await asset(w, w.source.id, name, task);
    }
    const before = await snapshot();
    const result = await preview(task.id, w.writer);
    expect(result.fingerprint).toMatch(/^v1:[0-9a-f]{64}$/);
    expect(result.assets.map((item) => item.name)).toEqual(names);
    expect(await snapshot()).toBe(before);
    expect(storageTouched()).toBe(0);
  });

  it('allows a read-scope token to preview but not to confirm', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    await asset(w, w.source.id, 'one', task);
    const { token } = await json<{ token: string }>(
      await call('/tokens', w.writer, 'POST', { name: 'read', scope: 'read' }),
    );
    const bearer = { Authorization: `Bearer ${token}` };
    expect(
      (await apiRequest(app, `/tasks/${task.id}/deletion-preview`, { headers: bearer })).status,
    ).toBe(200);
    const before = await snapshot();
    await expectError(
      await apiRequest(app, `/tasks/${task.id}`, { method: 'DELETE', headers: bearer }),
      403,
      'INSUFFICIENT_SCOPE',
    );
    expect(await snapshot()).toBe(before);
    await expectError(
      await apiRequest(app, `/tasks/${task.id}/deletion-preview`),
      401,
      'UNAUTHENTICATED',
    );
  });

  it('keeps an asset-free task deletable without a body, with or without the empty fingerprint', async () => {
    const w = await world();
    const bare = await insertTask(w.source.id, w.writer.id);
    expect((await remove(bare.id, w.writer, undefined, {})).status).toBe(204);
    const other = await insertTask(w.source.id, w.writer.id);
    const { fingerprint } = await preview(other.id, w.writer);
    expect((await remove(other.id, w.writer, { assets: 'delete', fingerprint })).status).toBe(204);
    const third = await insertTask(w.source.id, w.writer.id);
    await expectError(
      await remove(third.id, w.writer, { assets: 'leave', fingerprint }),
      409,
      'LIFECYCLE_STALE',
    );
    expect(await db.select().from(tasks).where(eq(tasks.id, third.id))).toHaveLength(1);
  });

  it('refuses a body-less request when assets exist, in both code spaces, with no writes', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    await asset(w, w.source.id, 'doc', task);
    const before = await snapshot();
    await expectError(await remove(task.id, w.writer), 409, 'ASSETS_CONFIRMATION_REQUIRED');
    await expectError(await remove(task.id, w.writer, undefined, {}), 409, 'CONFLICT');
    expect(await snapshot()).toBe(before);
    expect(storageTouched()).toBe(0);
  });

  it('"delete" removes the task, its assets, links and teams; blobs only after the commit', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    const subtask = await insertTask(w.source.id, w.writer.id, { parentId: task.id });
    const kept = await asset(w, w.source.id, 'survives', subtask);
    const a = await asset(w, w.source.id, 'a.pdf', task);
    const b = await asset(w, w.source.id, 'b.pdf', task);
    await db.insert(itemTeams).values({
      resourceType: 'asset_link',
      resourceId: a.link.id,
      teamId: await seedTeam([w.writer]),
      level: 'read',
    });
    const { fingerprint } = await preview(task.id, w.writer);
    // A failed commit keeps rows and blobs.
    vi.spyOn(auditModule, 'audit').mockRejectedValueOnce(new Error('audit unavailable'));
    expect((await remove(task.id, w.writer, { assets: 'delete', fingerprint })).status).toBe(500);
    expect(fileStore.del).not.toHaveBeenCalled();
    expect(
      await db
        .select()
        .from(assets)
        .where(inArray(assets.id, [a.row.id, b.row.id])),
    ).toHaveLength(2);
    expect((await remove(task.id, w.writer, { assets: 'delete', fingerprint })).status).toBe(204);
    expect(await db.select().from(tasks).where(eq(tasks.id, task.id))).toEqual([]);
    expect(
      await db
        .select()
        .from(assets)
        .where(inArray(assets.id, [a.row.id, b.row.id])),
    ).toEqual([]);
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, a.link.id))).toEqual(
      [],
    );
    expect(
      vi
        .mocked(fileStore.del)
        .mock.calls.map(([path]) => path)
        .sort(),
    ).toEqual(blobsOf([a.row, b.row]));
    // The subtask survives with its asset.
    expect((await db.select().from(tasks).where(eq(tasks.id, subtask.id)))[0]?.parentId).toBeNull();
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.id, kept.link.id)),
    ).toHaveLength(1);
    expect(
      await db.select().from(auditLog).where(eq(auditLog.action, 'asset.delete')),
    ).toHaveLength(2);
  });

  it('"leave" detaches every asset into the owning project and deletes only the task', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.admin.id);
    const first = await asset(w, w.source.id, 'one', task, { projectId: null });
    const second = await asset(w, w.source.id, 'two', task);
    const { fingerprint } = await preview(task.id, w.writer);
    expect((await remove(task.id, w.writer, { assets: 'leave', fingerprint })).status).toBe(204);
    expect(storageTouched()).toBe(0);
    expect(await db.select().from(tasks).where(eq(tasks.id, task.id))).toEqual([]);
    for (const { row, link } of [first, second]) {
      expect((await db.select().from(assets).where(eq(assets.id, row.id)))[0]?.projectId).toBe(
        w.source.id,
      );
      expect(
        (await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)))[0],
      ).toMatchObject({
        projectId: w.source.id,
        taskId: null,
        tags: ['t'],
        inheritedCreatorId: w.admin.id,
      });
    }
    expect(
      await db.select().from(auditLog).where(eq(auditLog.action, 'asset.unlink')),
    ).toHaveLength(2);
  });

  it('fails the whole operation, writing nothing, for every refusal', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    const mine = await asset(w, w.source.id, 'visible', task);
    const { fingerprint } = await preview(task.id, w.writer);
    const before = await snapshot();
    // No task write, unknown task, malformed bodies.
    await expectError(
      await remove(task.id, w.reader, { assets: 'delete', fingerprint }),
      403,
      'FORBIDDEN',
    );
    await expectError(
      await remove(randomUUID(), w.writer, { assets: 'delete', fingerprint }),
      404,
      'NOT_FOUND',
    );
    await expectError(
      await remove(task.id, w.writer, { assets: 'maybe', fingerprint }),
      400,
      'VALIDATION_ERROR',
    );
    await expectError(
      await remove(task.id, w.writer, { assets: 'delete', fingerprint: 'x' }),
      400,
      'VALIDATION_ERROR',
    );
    await expectError(
      await remove(task.id, w.writer, { assets: 'delete' }),
      400,
      'VALIDATION_ERROR',
    );
    expect(await snapshot()).toBe(before);
    // An asset added after the preview makes the confirmation stale.
    await asset(w, w.source.id, 'late', task);
    const stale = await snapshot();
    await expectError(
      await remove(task.id, w.writer, { assets: 'delete', fingerprint }),
      409,
      'LIFECYCLE_STALE',
    );
    expect(await snapshot()).toBe(stale);
    // Another association of an inventory asset blocks the whole operation.
    await insertLink({ projectId: w.source.id, assetId: mine.row.id, createdBy: w.admin.id });
    const shared = await snapshot();
    await expectError(
      await remove(task.id, w.writer, { assets: 'leave', fingerprint }),
      409,
      'ASSET_ASSOCIATION_CONFLICT',
    );
    await expectError(
      await preview(task.id, w.writer).then(() => remove(task.id, w.writer)),
      409,
      'ASSET_ASSOCIATION_CONFLICT',
    );
    expect(await snapshot()).toBe(shared);
    expect(storageTouched()).toBe(0);
  });

  it('refuses an archived task and an unreadable inventory asset without disclosing anything', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    const hidden = await asset(w, w.source.id, 'secret name', task);
    const owner = await createActor();
    await seedProjectAccess(w.source.id, [owner]);
    await db.update(assets).set({ uploadedBy: owner.id }).where(eq(assets.id, hidden.row.id));
    await db
      .update(projectAssets)
      .set({ teamOverride: true, createdBy: owner.id })
      .where(eq(projectAssets.id, hidden.link.id));
    const before = await snapshot();
    for (const response of [
      await call(`/tasks/${task.id}/deletion-preview`, w.writer, 'GET', undefined, CONTRACT),
      await remove(task.id, w.writer),
      await remove(task.id, w.writer, { assets: 'delete', fingerprint: `v1:${'0'.repeat(64)}` }),
    ]) {
      const body = await expectError<{ error: Record<string, unknown> }>(
        response,
        403,
        'FORBIDDEN',
      );
      expect(JSON.stringify(body)).not.toContain('secret');
      expect(Object.keys(body.error)).toEqual(['code']);
    }
    expect(await snapshot()).toBe(before);
    await db.update(tasks).set({ status: 'archived' }).where(eq(tasks.id, task.id));
    await expectError(
      await call(`/tasks/${task.id}/deletion-preview`, w.writer, 'GET', undefined, CONTRACT),
      409,
      'TASK_ARCHIVED',
    );
  });

  it('applies the transitional owner rule and fails closed on legacy classes', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    const elsewhere = await insertProject();
    const cases: Record<string, (row: { id: string }) => Promise<unknown>> = {
      'cross-project': (row) =>
        insertLink({ projectId: elsewhere.id, assetId: row.id, createdBy: w.admin.id }),
      'multi-task': async (row) =>
        insertLink({
          taskId: (await insertTask(w.source.id, w.admin.id)).id,
          assetId: row.id,
          createdBy: w.admin.id,
        }),
      dual: (row) => insertLink({ projectId: w.source.id, assetId: row.id, createdBy: w.admin.id }),
      'owner mismatch': (row) =>
        db.update(assets).set({ projectId: elsewhere.id }).where(eq(assets.id, row.id)),
    };
    for (const [name, make] of Object.entries(cases)) {
      const legacy = await asset(w, w.source.id, name, task, { projectId: null });
      await make(legacy.row);
      const before = await snapshot();
      await expectError(
        await preview(task.id, w.writer).then(() => remove(task.id, w.writer)),
        409,
        'ASSET_ASSOCIATION_CONFLICT',
      );
      expect(await snapshot(), name).toBe(before);
      await db.delete(assets).where(eq(assets.id, legacy.row.id));
    }
    // Zero-link ready and pending rows are in no inventory and stay untouched.
    const zero = await insertAsset(w.writer.id, { projectId: null, kind: 'file' });
    const pending = await insertAsset(w.writer.id, {
      projectId: null,
      kind: 'file',
      status: 'pending',
    });
    expect((await remove(task.id, w.writer)).status).toBe(204);
    expect(
      await db
        .select()
        .from(assets)
        .where(inArray(assets.id, [zero.id, pending.id])),
    ).toHaveLength(2);
  });
});

describe('task move with assets', () => {
  const preview = async (taskId: string, projectId: string, who: Actor) =>
    json<Preview>(
      await call(
        `/tasks/${taskId}/move-preview?projectId=${projectId}`,
        who,
        'GET',
        undefined,
        CONTRACT,
      ),
    );
  const move = (
    taskId: string,
    who: Actor,
    body: unknown,
    headers: Record<string, string> = CONTRACT,
  ) => call(`/tasks/${taskId}/move`, who, 'POST', body, headers);

  async function tree(w: World) {
    const root = await insertTask(w.source.id, w.writer.id, { teamOverride: true });
    const child = await insertTask(w.source.id, w.writer.id, { parentId: root.id });
    const settled = await insertTask(w.destination.id, w.writer.id, { parentId: root.id });
    return {
      root,
      child,
      settled,
      rootAsset: await asset(w, w.source.id, 'root asset', root, { projectId: null }),
      childAsset: await asset(w, w.source.id, 'child asset', child),
      settledAsset: await asset(w, w.destination.id, 'settled asset', settled),
    };
  }

  it('previews exactly the moving subtree, then moves tasks, owners and links together', async () => {
    const w = await world();
    const t = await tree(w);
    await db
      .update(projectAssets)
      .set({ teamOverride: true })
      .where(eq(projectAssets.id, t.childAsset.link.id));
    await db.insert(itemTeams).values({
      resourceType: 'asset_link',
      resourceId: t.childAsset.link.id,
      teamId: await seedTeam([w.writer]),
      level: 'read',
    });
    const other = await insertProject();
    await seedProjectAccess(other.id, [w.writer]);
    const before = await snapshot();
    const result = await preview(t.root.id, w.destination.id, w.writer);
    expect(result.assets.map((item) => item.name)).toEqual(['child asset', 'root asset']);
    expect(await snapshot()).toBe(before);
    // Wrong destination, or no confirmation at all.
    await expectError(
      await move(t.root.id, w.writer, { projectId: w.destination.id }),
      409,
      'ASSETS_CONFIRMATION_REQUIRED',
    );
    await expectError(
      await move(t.root.id, w.writer, { projectId: w.destination.id }, {}),
      409,
      'CONFLICT',
    );
    await expectError(
      await move(t.root.id, w.writer, { projectId: other.id, fingerprint: result.fingerprint }),
      409,
      'LIFECYCLE_STALE',
    );
    expect(await snapshot()).toBe(before);

    const response = await move(t.root.id, w.writer, {
      projectId: w.destination.id,
      fingerprint: result.fingerprint,
    });
    expect(response.status).toBe(200);
    for (const task of [t.root, t.child])
      expect((await db.select().from(tasks).where(eq(tasks.id, task.id)))[0]?.projectId).toBe(
        w.destination.id,
      );
    for (const { row } of [t.rootAsset, t.childAsset])
      expect(await db.select().from(assets).where(eq(assets.id, row.id))).toMatchObject([
        { projectId: w.destination.id },
      ]);
    // Links stay with their tasks and inherit the destination's permissions.
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.id, t.childAsset.link.id)),
    ).toMatchObject([{ taskId: t.child.id, projectId: null, teamOverride: false }]);
    expect(
      await db.select().from(itemTeams).where(eq(itemTeams.resourceId, t.childAsset.link.id)),
    ).toEqual([]);
    expect(
      (await db.select().from(assets).where(eq(assets.id, t.settledAsset.row.id)))[0]?.projectId,
    ).toBe(w.destination.id);
    const events = await db.select().from(auditLog).where(eq(auditLog.action, 'asset.move'));
    expect(events.map((event) => event.resourceId).sort()).toEqual(
      [t.rootAsset.row.id, t.childAsset.row.id].sort(),
    );
    expect(events[0]?.meta).toEqual({ ids: [w.source.id, w.destination.id] });
  });

  it('carries descendants of any project, with their assets and owners', async () => {
    const w = await world();
    const third = await insertProject();
    await seedProjectAccess(third.id, [w.admin, w.writer]);
    const root = await insertTask(w.source.id, w.writer.id);
    const far = await insertTask(third.id, w.writer.id, { parentId: root.id });
    const farAsset = await asset(w, third.id, 'far asset', far);
    const near = await asset(w, w.source.id, 'near asset', root);
    const { fingerprint, assets: listed } = await preview(root.id, w.destination.id, w.writer);
    expect(listed.map((item) => item.name)).toEqual(['far asset', 'near asset']);
    expect(
      (await move(root.id, w.writer, { projectId: w.destination.id, fingerprint })).status,
    ).toBe(200);
    for (const { row } of [farAsset, near])
      expect((await db.select().from(assets).where(eq(assets.id, row.id)))[0]?.projectId).toBe(
        w.destination.id,
      );
    const events = await db.select().from(auditLog).where(eq(auditLog.action, 'asset.move'));
    const byAsset = new Map(events.map((event) => [event.resourceId, event.meta]));
    expect(byAsset.get(farAsset.row.id)).toEqual({ ids: [third.id, w.destination.id] });
    expect(byAsset.get(near.row.id)).toEqual({ ids: [w.source.id, w.destination.id] });
  });

  it('is stale when the moving subtree gained an asset after the preview', async () => {
    const w = await world();
    const t = await tree(w);
    const { fingerprint } = await preview(t.root.id, w.destination.id, w.writer);
    await asset(w, w.source.id, 'late', t.child);
    const before = await snapshot();
    await expectError(
      await move(t.root.id, w.writer, { projectId: w.destination.id, fingerprint }),
      409,
      'LIFECYCLE_STALE',
    );
    expect(await snapshot()).toBe(before);
  });

  it('keeps asset-free moves working and refuses hidden or externally associated assets', async () => {
    const w = await world();
    const bare = await insertTask(w.source.id, w.writer.id);
    expect((await move(bare.id, w.writer, { projectId: w.destination.id }, {})).status).toBe(200);
    const t = await tree(w);
    const hiddenOwner = await createActor();
    await seedProjectAccess(w.source.id, [hiddenOwner]);
    await db
      .update(assets)
      .set({ uploadedBy: hiddenOwner.id })
      .where(eq(assets.id, t.childAsset.row.id));
    await db
      .update(projectAssets)
      .set({ teamOverride: true, createdBy: hiddenOwner.id })
      .where(eq(projectAssets.id, t.childAsset.link.id));
    const before = await snapshot();
    for (const response of [
      await call(
        `/tasks/${t.root.id}/move-preview?projectId=${w.destination.id}`,
        w.writer,
        'GET',
        undefined,
        CONTRACT,
      ),
      await move(t.root.id, w.writer, {
        projectId: w.destination.id,
        fingerprint: `v1:${'1'.repeat(64)}`,
      }),
    ]) {
      const body = await expectError<{ error: Record<string, unknown> }>(
        response,
        403,
        'FORBIDDEN',
      );
      expect(Object.keys(body.error)).toEqual(['code']);
    }
    expect(await snapshot()).toBe(before);
    await db
      .update(projectAssets)
      .set({ teamOverride: false, createdBy: w.writer.id })
      .where(eq(projectAssets.id, t.childAsset.link.id));
    await db
      .update(assets)
      .set({ uploadedBy: w.writer.id })
      .where(eq(assets.id, t.childAsset.row.id));
    for (const make of [
      (id: string) => insertLink({ projectId: w.source.id, assetId: id, createdBy: w.admin.id }),
      async (id: string) =>
        insertLink({
          taskId: (await insertTask(w.source.id, w.admin.id)).id,
          assetId: id,
          createdBy: w.admin.id,
        }),
    ]) {
      const extra = await make(t.rootAsset.row.id);
      const shared = await snapshot();
      await expectError(
        await call(
          `/tasks/${t.root.id}/move-preview?projectId=${w.destination.id}`,
          w.writer,
          'GET',
          undefined,
          CONTRACT,
        ),
        409,
        'ASSET_ASSOCIATION_CONFLICT',
      );
      await expectError(
        await move(t.root.id, w.writer, {
          projectId: w.destination.id,
          fingerprint: `v1:${'1'.repeat(64)}`,
        }),
        409,
        'ASSET_ASSOCIATION_CONFLICT',
      );
      expect(await snapshot()).toBe(shared);
      await db.delete(projectAssets).where(eq(projectAssets.id, extra.id));
    }
  });

  it('keeps the existing task-move refusals ahead of the asset ones', async () => {
    const w = await world();
    const t = await tree(w);
    const before = await snapshot();
    await expectError(
      await move(t.child.id, w.reader, { projectId: w.destination.id }),
      403,
      'FORBIDDEN',
    );
    await expectError(
      await move(t.root.id, w.writer, { projectId: w.source.id }),
      400,
      'INVALID_REFERENCE',
    );
    await expectError(
      await call(
        `/tasks/${t.root.id}/move-preview?projectId=${w.source.id}`,
        w.writer,
        'GET',
        undefined,
        CONTRACT,
      ),
      400,
      'INVALID_REFERENCE',
    );
    await expectError(
      await call(`/tasks/${t.root.id}/move-preview`, w.writer, 'GET', undefined, CONTRACT),
      400,
      'VALIDATION_ERROR',
    );
    expect(await snapshot()).toBe(before);
  });
});

describe('project deletion with assets', () => {
  const preview = async (projectId: string, who: Actor) =>
    json<ProjectPreview>(
      await call(`/projects/${projectId}/deletion-preview`, who, 'GET', undefined, CONTRACT),
    );
  const remove = (
    projectId: string,
    who: Actor,
    body?: unknown,
    headers: Record<string, string> = CONTRACT,
  ) => call(`/projects/${projectId}`, who, 'DELETE', body, headers);

  async function populated(w: World) {
    const task = await insertTask(w.source.id, w.writer.id);
    return {
      task,
      free: [
        await asset(w, w.source.id, 'free one'),
        await asset(w, w.source.id, 'free two', undefined, { projectId: null }),
      ],
      linked: [
        await asset(w, w.source.id, 'linked one', task),
        await asset(w, w.source.id, 'linked two', task),
      ],
    };
  }

  it('previews the two groups by full name without writing', async () => {
    const w = await world();
    await populated(w);
    const before = await snapshot();
    const result = await preview(w.source.id, w.admin);
    expect(result.freeAssets.map((item) => item.name)).toEqual(['free one', 'free two']);
    expect(result.taskLinkedAssets.map((item) => item.name)).toEqual(['linked one', 'linked two']);
    expect(await snapshot()).toBe(before);
    await expectError(
      await call(`/projects/${w.source.id}/deletion-preview`, w.writer, 'GET', undefined, CONTRACT),
      403,
      'FORBIDDEN',
    );
    await expectError(
      await call(`/projects/${randomUUID()}/deletion-preview`, w.admin, 'GET', undefined, CONTRACT),
      404,
      'NOT_FOUND',
    );
  });

  it('"delete" removes assets and project, blobs only after the commit; child projects survive', async () => {
    const w = await world();
    const set = await populated(w);
    const child = await insertProject();
    await db.update(projects).set({ parentId: w.source.id }).where(eq(projects.id, child.id));
    const { fingerprint } = await preview(w.source.id, w.admin);
    vi.spyOn(auditModule, 'audit').mockRejectedValueOnce(new Error('audit unavailable'));
    expect((await remove(w.source.id, w.admin, { assets: 'delete', fingerprint })).status).toBe(
      500,
    );
    expect(fileStore.del).not.toHaveBeenCalled();
    expect(await db.select().from(projects).where(eq(projects.id, w.source.id))).toHaveLength(1);
    expect((await remove(w.source.id, w.admin, { assets: 'delete', fingerprint })).status).toBe(
      204,
    );
    expect(await db.select().from(projects).where(eq(projects.id, w.source.id))).toEqual([]);
    expect(await db.select().from(assets)).toEqual([]);
    expect(
      vi
        .mocked(fileStore.del)
        .mock.calls.map(([path]) => path)
        .sort(),
    ).toEqual(blobsOf([...set.free, ...set.linked].map((entry) => entry.row)));
    expect(
      (await db.select().from(projects).where(eq(projects.id, child.id)))[0]?.parentId,
    ).toBeNull();
  });

  it('"reassign" transfers only the selection and deletes the rest', async () => {
    const w = await world();
    const set = await populated(w);
    // The admin stays in the override teams: every inventory asset must remain readable.
    const overrideTeam = await seedTeam([w.writer, w.admin]);
    for (const entry of [set.free[0]!, set.linked[0]!]) {
      await db
        .update(projectAssets)
        .set({ teamOverride: true })
        .where(eq(projectAssets.id, entry.link.id));
      await db.insert(itemTeams).values({
        resourceType: 'asset_link',
        resourceId: entry.link.id,
        teamId: overrideTeam,
        level: 'read',
      });
    }
    const { fingerprint } = await preview(w.source.id, w.admin);
    const transfer = [set.free[0]!, set.free[1]!, set.linked[0]!];
    const response = await remove(w.source.id, w.admin, {
      assets: 'reassign',
      fingerprint,
      projectId: w.destination.id,
      transferAssetIds: transfer.map((entry) => entry.row.id),
    });
    expect(response.status).toBe(204);
    for (const { row, link } of transfer) {
      expect((await db.select().from(assets).where(eq(assets.id, row.id)))[0]?.projectId).toBe(
        w.destination.id,
      );
      expect(
        (await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)))[0],
      ).toMatchObject({
        id: link.id,
        projectId: w.destination.id,
        taskId: null,
        tags: ['t'],
        createdBy: link.createdBy,
        teamOverride: false,
        inheritedCreatorId: null,
      });
      expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, link.id))).toEqual(
        [],
      );
    }
    expect(await db.select().from(assets).where(eq(assets.id, set.linked[1]!.row.id))).toEqual([]);
    expect(vi.mocked(fileStore.del).mock.calls.map(([path]) => path)).toEqual([
      set.linked[1]!.row.blobPathname,
    ]);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'asset.move'))).toHaveLength(
      3,
    );
  });

  it('refuses without a confirmed choice and leaves everything unchanged', async () => {
    const w = await world();
    const set = await populated(w);
    const { fingerprint } = await preview(w.source.id, w.admin);
    const unknown = await insertProject();
    const readOnly = await insertProject();
    await seedProjectAccess(readOnly.id, [{ ...w.admin, level: 'read' }]);
    const before = await snapshot();
    const ids = set.free.map((entry) => entry.row.id);
    const reassign = {
      assets: 'reassign',
      fingerprint,
      projectId: w.destination.id,
      transferAssetIds: ids,
    };
    await expectError(await remove(w.source.id, w.admin), 409, 'ASSETS_CONFIRMATION_REQUIRED');
    await expectError(await remove(w.source.id, w.admin, undefined, {}), 409, 'CONFLICT');
    await expectError(await remove(w.source.id, w.writer, reassign), 403, 'FORBIDDEN');
    await expectError(
      await remove(w.source.id, w.admin, { ...reassign, projectId: w.source.id }),
      400,
      'INVALID_REFERENCE',
    );
    await expectError(
      await remove(w.source.id, w.admin, { ...reassign, projectId: unknown.id }),
      404,
      'NOT_FOUND',
    );
    await expectError(
      await remove(w.source.id, w.admin, { ...reassign, transferAssetIds: [ids[0], ids[0]] }),
      400,
      'VALIDATION_ERROR',
    );
    await expectError(
      await remove(w.source.id, w.admin, { ...reassign, transferAssetIds: [randomUUID()] }),
      409,
      'LIFECYCLE_STALE',
    );
    await expectError(
      await remove(w.source.id, w.admin, { ...reassign, fingerprint: `v1:${'2'.repeat(64)}` }),
      409,
      'LIFECYCLE_STALE',
    );
    await expectError(
      await remove(w.source.id, w.admin, { assets: 'delete', fingerprint, extra: true }),
      400,
      'VALIDATION_ERROR',
    );
    // A destination without write access.
    await expectError(
      await remove(w.source.id, w.admin, { ...reassign, projectId: readOnly.id }),
      403,
      'FORBIDDEN',
    );
    expect(await snapshot()).toBe(before);
    expect(storageTouched()).toBe(0);
  });

  it('refuses a project+task dual asset on the preview and on every confirmation, never merging it', async () => {
    const w = await world();
    const task = await insertTask(w.source.id, w.writer.id);
    const dual = await asset(w, w.source.id, 'dual', task);
    await insertLink({ projectId: w.source.id, assetId: dual.row.id, createdBy: w.admin.id });
    const before = await snapshot();
    // Maintainer decision (F5): section 2.2 governs, whatever the choice; nothing is written.
    await expectError(
      await call(`/projects/${w.source.id}/deletion-preview`, w.admin, 'GET', undefined, CONTRACT),
      409,
      'ASSET_ASSOCIATION_CONFLICT',
    );
    const fingerprint = `v1:${'2'.repeat(64)}`;
    for (const body of [
      { assets: 'delete', fingerprint },
      {
        assets: 'reassign',
        fingerprint,
        projectId: w.destination.id,
        transferAssetIds: [dual.row.id],
      },
    ])
      await expectError(
        await remove(w.source.id, w.admin, body),
        409,
        'ASSET_ASSOCIATION_CONFLICT',
      );
    expect(await snapshot()).toBe(before);
    expect(storageTouched()).toBe(0);
  });

  it('blocks on any pending upload owned by the project, even after the preview', async () => {
    const w = await world();
    // Empty ready inventory and a body-less legacy call are blocked as well.
    const empty = await insertProject();
    await seedProjectAccess(empty.id, [w.admin]);
    const pending = await insertAsset(w.writer.id, {
      projectId: empty.id,
      kind: 'file',
      status: 'pending',
    });
    const before = await snapshot();
    await expectError(await remove(empty.id, w.admin), 409, 'CONFLICT');
    await expectError(await remove(empty.id, w.admin, undefined, {}), 409, 'CONFLICT');
    await expectError(
      await call(`/projects/${empty.id}/deletion-preview`, w.admin, 'GET', undefined, CONTRACT),
      409,
      'CONFLICT',
    );
    expect(await snapshot()).toBe(before);
    await db.delete(assets).where(eq(assets.id, pending.id));
    // A pending upload registered after the preview blocks the confirmation.
    await populated(w);
    const { fingerprint } = await preview(w.source.id, w.admin);
    const late = await insertAsset(w.writer.id, {
      projectId: w.source.id,
      kind: 'file',
      status: 'pending',
    });
    const afterLate = await snapshot();
    await expectError(
      await remove(w.source.id, w.admin, { assets: 'delete', fingerprint }),
      409,
      'CONFLICT',
    );
    expect(await snapshot()).toBe(afterLate);
    expect(await db.select().from(assets).where(eq(assets.id, late.id))).toHaveLength(1);
    expect(storageTouched()).toBe(0);
  });

  it('applies the transitional owner rule and fails closed on legacy classes', async () => {
    const w = await world();
    const elsewhere = await insertProject();
    const cases: Record<string, (id: string) => Promise<unknown>> = {
      'cross-project': (id) =>
        insertLink({ projectId: elsewhere.id, assetId: id, createdBy: w.admin.id }),
      'owner mismatch': (id) =>
        db.update(assets).set({ projectId: elsewhere.id }).where(eq(assets.id, id)),
    };
    for (const [name, make] of Object.entries(cases)) {
      const legacy = await asset(w, w.source.id, name, undefined, { projectId: null });
      await make(legacy.row.id);
      const before = await snapshot();
      await expectError(
        await remove(w.source.id, w.admin, undefined),
        409,
        'ASSET_ASSOCIATION_CONFLICT',
      );
      await expectError(
        await call(
          `/projects/${w.source.id}/deletion-preview`,
          w.admin,
          'GET',
          undefined,
          CONTRACT,
        ),
        409,
        'ASSET_ASSOCIATION_CONFLICT',
      );
      expect(await snapshot(), name).toBe(before);
      await db.delete(assets).where(eq(assets.id, legacy.row.id));
    }
    // A zero-link ownerless asset is in no inventory: the project deletes without touching it.
    const zero = await insertAsset(w.writer.id, { projectId: null, kind: 'file' });
    // A legacy ownerless pending upload is attributable to no project: it neither blocks nor is touched.
    const legacyPending = await insertAsset(w.writer.id, {
      projectId: null,
      kind: 'file',
      status: 'pending',
    });
    const ownerless = await asset(w, w.source.id, 'agrees', undefined, { projectId: null });
    const { fingerprint } = await preview(w.source.id, w.admin);
    expect(
      (
        await remove(w.source.id, w.admin, {
          assets: 'reassign',
          fingerprint,
          projectId: w.destination.id,
          transferAssetIds: [ownerless.row.id],
        })
      ).status,
    ).toBe(204);
    expect(
      (await db.select().from(assets).where(eq(assets.id, ownerless.row.id)))[0]?.projectId,
    ).toBe(w.destination.id);
    expect(await db.select().from(assets).where(eq(assets.id, zero.id))).toHaveLength(1);
    expect(await db.select().from(assets).where(eq(assets.id, legacyPending.id))).toHaveLength(1);
  });

  it('lists every asset of a large project by its full name', async () => {
    const w = await world();
    const names = Array.from(
      { length: 205 },
      (_, index) => `${String(index).padStart(3, '0')}-${'x'.repeat(250)}`,
    );
    // The same rows `asset()` writes (insertAsset file defaults plus a tagged project link), in two
    // statements instead of 410 round trips, which made the fixture alone approach the test timeout.
    const ids = names.map(() => randomUUID());
    await db.insert(assets).values(
      names.map((name, index) => ({
        id: ids[index]!,
        kind: 'file' as const,
        status: 'ready' as const,
        name,
        uploadedBy: w.writer.id,
        blobPathname: `assets/${ids[index]}/${ids[index]}.pdf`,
        contentType: 'application/pdf',
        sizeBytes: 10,
        projectId: w.source.id,
      })),
    );
    await db.insert(projectAssets).values(
      ids.map((assetId) => ({
        projectId: w.source.id,
        assetId,
        createdBy: w.writer.id,
        tags: ['t'],
      })),
    );
    const result = await preview(w.source.id, w.admin);
    expect(result.freeAssets.map((item) => item.name)).toEqual(names);
    expect(result.taskLinkedAssets).toEqual([]);
  });
});
