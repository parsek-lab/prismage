import { asc, eq, inArray } from 'drizzle-orm';
import { PgDatabase } from 'drizzle-orm/pg-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/files', async (original) => ({
  ...(await original<typeof import('../lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), put: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { assets, auditLog, itemTeams, projectAssets, projects, tasks } from '../db/schema';
import { fileStore } from '../lib/files';
import { isRetryableDbError } from '../services/task-topology';
import { assertEmptyDb, resetDb } from '../test/db';
import { CONTRACT, insertAsset, insertLink, insertProject, insertTask } from '../test/assets';
import { apiRequest, createActor } from '../test/http';
import { holdTransaction, waitForBlocked, waitForWaiters } from '../test/locks';
import { seedProjectAccess } from '../test/project-access';

// E1: the task-access `updateTask` path locks the task row before the project (L1, L2) without the
// topology lock, while asset writers lock the project before the task. Both protocols are kept; a
// crossing must end as one serial order (deadlock detection plus the bounded retries), never as a
// partial write. Each race is compared with its two serial controls on fresh, identical worlds.
const db = getDb();
const app = createApp();
type Actor = Awaited<ReturnType<typeof createActor>>;
const call = (path: string, who: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data, headers: CONTRACT });
const outcome = async (response: Response) =>
  response.status < 400
    ? response.status
    : `${response.status} ${((await response.json()) as { error: { code: string } }).error.code}`;

/** Every retryable error an attempt raised: proof that the race really crossed. */
const retried: unknown[] = [];
const transaction = PgDatabase.prototype.transaction;
beforeAll(async () => {
  await assertEmptyDb();
  vi.spyOn(PgDatabase.prototype, 'transaction').mockImplementation(async function (
    this: PgDatabase<never, never, never>,
    ...args: Parameters<typeof transaction>
  ) {
    try {
      return await transaction.apply(this, args);
    } catch (error) {
      if (isRetryableDbError(error)) retried.push(error);
      throw error;
    }
  } as typeof transaction);
});
afterEach(async () => {
  vi.mocked(fileStore.del).mockClear();
  retried.length = 0;
  await resetDb();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await getSql().end();
});

/** A writer who creates, self-assigns and detaches; the project admin deletes the project. */
async function world() {
  const writer = await createActor();
  const admin = await createActor({ isAdmin: true });
  const project = await insertProject();
  await seedProjectAccess(project.id, [writer, admin]);
  const task = await insertTask(project.id, writer.id);
  const asset = await insertAsset(writer.id, { kind: 'file', projectId: project.id });
  const link = await insertLink({ taskId: task.id, assetId: asset.id, createdBy: writer.id });
  return { writer, admin, project, task, asset, link };
}
type World = Awaited<ReturnType<typeof world>>;

/** The committed rows and audits the operations touch, with ids replaced by their roles. */
async function observe(w: World) {
  const roles = new Map<string, string>([
    [w.writer.id, 'writer'],
    [w.admin.id, 'admin'],
    [w.project.id, 'project'],
    [w.task.id, 'task'],
    [w.asset.id, 'asset'],
    [w.link.id, 'link'],
  ]);
  const role = (id: string | null) => (id === null ? null : (roles.get(id) ?? 'other'));
  const [task] = await db.select().from(tasks).where(eq(tasks.id, w.task.id));
  const [project] = await db.select().from(projects).where(eq(projects.id, w.project.id));
  const [asset] = await db.select().from(assets).where(eq(assets.id, w.asset.id));
  const links = await db
    .select()
    .from(projectAssets)
    .where(eq(projectAssets.assetId, w.asset.id))
    .orderBy(asc(projectAssets.id));
  const grants = await db
    .select()
    .from(itemTeams)
    .where(inArray(itemTeams.resourceId, [w.task.id, w.link.id]));
  const audits = await db
    .select({ action: auditLog.action, resourceId: auditLog.resourceId })
    .from(auditLog)
    .where(inArray(auditLog.resourceId, [w.task.id, w.link.id, w.asset.id, w.project.id]));
  return {
    task: task && {
      assignee: role(task.assigneeId),
      project: role(task.projectId),
      teamOverride: task.teamOverride,
    },
    project: Boolean(project),
    asset: asset && { owner: role(asset.projectId), renamed: asset.name !== w.asset.name },
    links: links.map((link) => ({
      id: role(link.id),
      project: role(link.projectId),
      task: role(link.taskId),
      teamOverride: link.teamOverride,
      inheritedCreator: role(link.inheritedCreatorId),
    })),
    grants: grants.length,
    audits: audits.map((row) => `${row.action}:${role(row.resourceId)}`).sort(),
    blobs: vi
      .mocked(fileStore.del)
      .mock.calls.map(([pathname]) => pathname === w.asset.blobPathname),
  };
}

type Operation = {
  name: string;
  run: (w: World) => Response | Promise<Response>;
  prepare?: (w: World) => Promise<string>;
};
const assign: Operation = {
  name: 'assign',
  run: (w) => call(`/tasks/${w.task.id}`, w.writer, 'PATCH', { assigneeId: w.writer.id }),
};
const lifecycle: Operation[] = [
  {
    name: 'detach',
    run: (w) => call(`/project-assets/${w.link.id}`, w.writer, 'DELETE'),
  },
  {
    name: 'task delete leave',
    prepare: async (w) =>
      (
        (await (await call(`/tasks/${w.task.id}/deletion-preview`, w.writer)).json()) as {
          fingerprint: string;
        }
      ).fingerprint,
    run: async (w) =>
      call(`/tasks/${w.task.id}`, w.writer, 'DELETE', {
        assets: 'leave',
        fingerprint: prepared.get(w)!,
      }),
  },
  {
    name: 'project delete',
    prepare: async (w) =>
      (
        (await (await call(`/projects/${w.project.id}/deletion-preview`, w.admin)).json()) as {
          fingerprint: string;
        }
      ).fingerprint,
    run: async (w) =>
      call(`/projects/${w.project.id}`, w.admin, 'DELETE', {
        assets: 'delete',
        fingerprint: prepared.get(w)!,
      }),
  },
];
const prepared = new Map<World, string>();

/** Runs `first` then `second` on a fresh world, each to completion. */
async function serial(first: Operation, second: Operation) {
  const w = await world();
  for (const op of [first, second]) if (op.prepare) prepared.set(w, await op.prepare(w));
  const responses = { [first.name]: await outcome(await first.run(w)) };
  responses[second.name] = await outcome(await second.run(w));
  const state = await observe(w);
  await resetDb();
  vi.mocked(fileStore.del).mockClear();
  return { responses, state };
}

describe('E1: task-access update against asset writers, crossing on task and project locks', () => {
  for (const op of lifecycle)
    it(`assign vs ${op.name} ends as one serial order`, async () => {
      const controls = [await serial(assign, op), await serial(op, assign)];
      expect(retried).toEqual([]);

      const w = await world();
      if (op.prepare) prepared.set(w, await op.prepare(w));
      // `item_teams` is read by the update's write check between its task lock (L1) and its
      // project lock (L2), and by none of the asset writers before they lock the project.
      const gate = await holdTransaction(
        (sql) => sql`lock table item_teams in access exclusive mode`,
      );
      let update: Response | Promise<Response>;
      let other: Response | Promise<Response>;
      try {
        update = assign.run(w);
        await waitForWaiters(1, 'row', gate); // update holds the task row, waits for the gate
        other = op.run(w);
        await waitForBlocked(2); // the asset writer holds the project row, waits behind the update
      } finally {
        await gate.release();
      }
      const responses = {
        [assign.name]: await outcome(await update!),
        [op.name]: await outcome(await other!),
      };
      const state = await observe(w);

      // The crossing really deadlocked and was retried, ending in a permitted serial outcome.
      expect(retried.length).toBeGreaterThan(0);
      expect(controls).toContainEqual({ responses, state });
      const order = controls.findIndex(
        (control) => JSON.stringify(control) === JSON.stringify({ responses, state }),
      );
      console.info(
        `E1 ${op.name}: ${retried.length} retryable error(s), serial order ${order === 0 ? 'assign first' : `${op.name} first`}`,
      );
      // Two serial controls, the race and PostgreSQL's 1 s deadlock_timeout before the retry.
    }, 20_000);

  it('serial controls: 404 for the update only after a committed deletion', async () => {
    for (const op of lifecycle.slice(1)) {
      const { responses, state } = await serial(op, assign);
      expect(responses).toEqual({ [op.name]: 204, assign: '404 NOT_FOUND' });
      expect(state.task).toBeUndefined();
    }
  });
});
