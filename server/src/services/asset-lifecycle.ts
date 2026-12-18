import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { LifecycleAsset, Me } from 'shared';
import { deleteItemTeamsFor, readableAssetsFilter } from '../authz';
import { assets, itemTeams, projectAssets, projects, tasks } from '../db/schema';
import { audit, type Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { topologyTransaction } from './task-topology';

/**
 * Ownership and lifecycle mechanics shared by every asset writer. Callers hold the topology lock
 * (`topologyTransaction`) and acquire row locks in one order: projects, tasks, assets, links.
 */
type AssetRow = typeof assets.$inferSelect;
type LinkRow = typeof projectAssets.$inferSelect;

const sorted = (ids: readonly string[]) => [...new Set(ids)].sort();

/** A read-only preview still takes the topology lock, so it never sees a half-applied writer. */
export function previewTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return topologyTransaction(async (tx) => {
    await tx.execute(sql`set transaction read only`);
    return fn(tx);
  });
}

export async function lockProjects(tx: Tx, ids: readonly string[]) {
  if (!ids.length) return;
  await tx
    .select({ id: projects.id })
    .from(projects)
    .where(inArray(projects.id, sorted(ids)))
    .orderBy(asc(projects.id))
    .for('update');
}
export async function lockTasks(
  tx: Tx,
  ids: readonly string[],
  mode: 'share' | 'no key update' | 'update',
) {
  if (!ids.length) return;
  await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(inArray(tasks.id, sorted(ids)))
    .orderBy(asc(tasks.id))
    .for(mode);
}
/** Locks the assets, then every link of them, each in id order. */
export async function lockAssetsAndLinks(tx: Tx, assetIds: readonly string[]) {
  if (!assetIds.length) return;
  await tx
    .select({ id: assets.id })
    .from(assets)
    .where(inArray(assets.id, sorted(assetIds)))
    .orderBy(asc(assets.id))
    .for('update');
  await tx
    .select({ id: projectAssets.id })
    .from(projectAssets)
    .where(inArray(projectAssets.assetId, sorted(assetIds)))
    .orderBy(asc(projectAssets.id))
    .for('update');
}
/**
 * Enumeration is not locking: the scan only decides which rows to lock, so it runs again after the
 * locks and the second result is the one decisions use. Stops when the scan finds nothing unlocked.
 */
async function lockAndRescan<T extends { asset: { id: string } }>(
  tx: Tx,
  scan: () => Promise<T[]>,
): Promise<T[]> {
  const locked = new Set<string>();
  for (let attempt = 0; attempt < 4; attempt++) {
    const rows = await scan();
    const fresh = sorted(rows.map((row) => row.asset.id)).filter((id) => !locked.has(id));
    if (!fresh.length) return rows;
    await lockAssetsAndLinks(tx, fresh);
    for (const id of fresh) locked.add(id);
  }
  throw new ApiError(409, 'CONFLICT');
}

export type AssetState = {
  asset: AssetRow;
  /** `projectId` is the association's effective project: the task's for a task-owned link. */
  links: { link: LinkRow; projectId: string }[];
};
/** Every association of the assets, hidden ones included. */
export async function loadStates(tx: Tx, assetIds: readonly string[]) {
  const states = new Map<string, AssetState>();
  if (!assetIds.length) return states;
  const ids = sorted(assetIds);
  for (const asset of await tx.select().from(assets).where(inArray(assets.id, ids)))
    states.set(asset.id, { asset, links: [] });
  const rows = await tx
    .select({ link: projectAssets, taskProjectId: tasks.projectId })
    .from(projectAssets)
    .leftJoin(tasks, eq(tasks.id, projectAssets.taskId))
    .where(inArray(projectAssets.assetId, ids))
    .orderBy(asc(projectAssets.id));
  for (const { link, taskProjectId } of rows)
    states
      .get(link.assetId)
      ?.links.push({ link, projectId: link.projectId ?? taskProjectId ?? '' });
  return states;
}

export type Owner =
  { kind: 'owned' | 'agreed'; projectId: string } | { kind: 'none' } | { kind: 'conflict' };
/**
 * The owner under the transitional rule (before enforcement a recorded owner can be absent): a
 * recorded owner must agree with every association; an absent one is established only by
 * associations that all have the same project. Disagreement is never resolved here.
 */
export function resolveOwner({ asset, links }: AssetState): Owner {
  if (asset.projectId)
    return links.every((entry) => entry.projectId === asset.projectId)
      ? { kind: 'owned', projectId: asset.projectId }
      : { kind: 'conflict' };
  if (!links.length) return { kind: 'none' };
  const projectIds = new Set(links.map((entry) => entry.projectId));
  const [only] = [...projectIds];
  return projectIds.size === 1 && only ? { kind: 'agreed', projectId: only } : { kind: 'conflict' };
}

/** The whole operation is refused when any asset of the inventory is unreadable (generic 403). */
export async function requireReadableAll(tx: Tx, actor: Me, assetIds: readonly string[]) {
  const ids = sorted(assetIds);
  if (!ids.length) return;
  const rows = await tx
    .select({ id: assets.id })
    .from(assets)
    .where(and(inArray(assets.id, ids), readableAssetsFilter(actor)));
  if (rows.length < ids.length) throw new ApiError(403, 'FORBIDDEN');
}

/**
 * Confirmed policy (invariant I2): an asset has at most one task. A legacy asset with several is
 * refused by the task move and the project deletion, even when all its tasks would move or be
 * deleted together; it is never repaired here.
 */
const hasSeveralTasks = ({ links }: AssetState) =>
  new Set(links.flatMap((entry) => entry.link.taskId ?? [])).size > 1;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export function lifecycleAssets(rows: readonly AssetRow[]): LifecycleAsset[] {
  return rows
    .map(({ id, name, kind }) => ({ id, name, kind }))
    .sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
}
/** Arrays are sorted by their first element, so the result never depends on query order. */
export const byFirst = <T extends readonly [string, ...unknown[]]>(rows: T[]) =>
  [...rows].sort((a, b) => compare(a[0], b[0]));
export const lifecycleFingerprint = (parts: unknown) =>
  `v1:${createHash('sha256').update(JSON.stringify(parts)).digest('hex')}`;

/** No confirmation is needed for an empty inventory; a supplied fingerprint must always match. */
export function checkConfirmation(inventorySize: number, fingerprint: string, supplied?: string) {
  if (supplied === undefined) {
    if (inventorySize) throw new ApiError(409, 'ASSETS_CONFIRMATION_REQUIRED');
    return;
  }
  if (supplied !== fingerprint) throw new ApiError(409, 'LIFECYCLE_STALE');
}

export const associationConflict = () => new ApiError(409, 'ASSET_ASSOCIATION_CONFLICT');

export type TaskDeletionInventory = {
  rows: { link: LinkRow; asset: AssetRow }[];
  items: LifecycleAsset[];
  fingerprint: string;
};
/** Links of this task only: subtasks survive with their own assets. */
export async function taskDeletionInventory(
  tx: Tx,
  actor: Me,
  taskId: string,
  lock: boolean,
): Promise<TaskDeletionInventory> {
  const scan = () =>
    tx
      .select({ link: projectAssets, asset: assets })
      .from(projectAssets)
      .innerJoin(assets, eq(assets.id, projectAssets.assetId))
      .where(eq(projectAssets.taskId, taskId))
      .orderBy(asc(projectAssets.id));
  const rows = lock ? await lockAndRescan(tx, scan) : await scan();
  const assetIds = rows.map((row) => row.asset.id);
  await requireReadableAll(tx, actor, assetIds);
  const states = await loadStates(tx, assetIds);
  for (const state of states.values())
    if (state.links.length !== 1 || resolveOwner(state).kind === 'conflict')
      throw associationConflict();
  return {
    rows,
    items: lifecycleAssets(rows.map((row) => row.asset)),
    fingerprint: lifecycleFingerprint([
      'task-delete',
      taskId,
      byFirst(rows.map((row) => [row.link.id, row.asset.id] as const)),
    ]),
  };
}

export type TaskMoveInventory = {
  rows: { link: LinkRow; asset: AssetRow }[];
  items: LifecycleAsset[];
  fingerprint: string;
};
/** Every link of a moving task; an asset with an association outside that set, or several tasks, cannot move. */
export async function taskMoveInventory(
  tx: Tx,
  actor: Me,
  taskId: string,
  destinationId: string,
  movingIds: readonly string[],
  lock: boolean,
): Promise<TaskMoveInventory> {
  const scan = () =>
    movingIds.length
      ? tx
          .select({ link: projectAssets, asset: assets })
          .from(projectAssets)
          .innerJoin(assets, eq(assets.id, projectAssets.assetId))
          .where(inArray(projectAssets.taskId, sorted(movingIds)))
          .orderBy(asc(projectAssets.id))
      : Promise.resolve([]);
  const rows = lock ? await lockAndRescan(tx, scan) : await scan();
  const assetIds = rows.map((row) => row.asset.id);
  await requireReadableAll(tx, actor, assetIds);
  const inside = new Set(rows.map((row) => row.link.id));
  for (const state of (await loadStates(tx, assetIds)).values())
    if (
      state.links.some((entry) => !inside.has(entry.link.id)) ||
      hasSeveralTasks(state) ||
      resolveOwner(state).kind === 'conflict'
    )
      throw associationConflict();
  const uniqueAssets = [...new Map(rows.map((row) => [row.asset.id, row.asset])).values()];
  return {
    rows,
    items: lifecycleAssets(uniqueAssets),
    fingerprint: lifecycleFingerprint([
      'task-move',
      taskId,
      destinationId,
      sorted(movingIds),
      byFirst(rows.map((row) => [row.link.id, row.asset.id, row.link.taskId!] as const)),
    ]),
  };
}

export type ProjectInventoryEntry = { state: AssetState; taskLinked: boolean };
export type ProjectDeletionInventory = {
  entries: ProjectInventoryEntry[];
  free: LifecycleAsset[];
  taskLinked: LifecycleAsset[];
  fingerprint: string;
};
/**
 * A pending upload owned by the project blocks its deletion (approved A4): nothing is deleted or
 * completed for it, the upload must be resolved first. An ownerless legacy row is not attributable.
 */
export async function requireNoPendingUploads(tx: Tx, projectId: string) {
  const [pending] = await tx
    .select({ id: assets.id })
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.status, 'pending')))
    .limit(1);
  if (pending) throw new ApiError(409, 'CONFLICT');
}

/**
 * Ready assets owned by the project, plus (before enforcement) ownerless ones whose associations
 * all belong to it. A pending upload owned by the project blocks the deletion (approved A4), and
 * any other asset still associated with the project or its tasks refuses it, as does a ready asset
 * with both a project and a task association or any asset with several tasks. Preview and
 * confirmation share this check.
 */
export async function projectDeletionInventory(
  tx: Tx,
  actor: Me,
  projectId: string,
  lock: boolean,
): Promise<ProjectDeletionInventory> {
  const scan = async () => {
    const linked = await tx
      .selectDistinct({ id: projectAssets.assetId })
      .from(projectAssets)
      .where(
        or(
          eq(projectAssets.projectId, projectId),
          inArray(
            projectAssets.taskId,
            tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.projectId, projectId)),
          ),
        ),
      );
    const linkedIds = linked.map((row) => row.id);
    const rows = await tx
      .select()
      .from(assets)
      .where(
        or(
          and(eq(assets.projectId, projectId), eq(assets.status, 'ready')),
          linkedIds.length ? inArray(assets.id, linkedIds) : sql`false`,
        ),
      )
      .orderBy(asc(assets.id));
    return rows.map((asset) => ({ asset }));
  };
  const rows = lock ? await lockAndRescan(tx, scan) : await scan();
  const ids = rows.map((row) => row.asset.id);
  // Unreadable first: a conflict must never reveal anything about an asset the actor cannot read.
  await requireReadableAll(tx, actor, ids);
  const states = await loadStates(tx, ids);
  const entries: ProjectInventoryEntry[] = [];
  for (const state of states.values()) {
    const owner = resolveOwner(state);
    if (owner.kind === 'conflict' || owner.kind === 'none' || owner.projectId !== projectId)
      throw associationConflict();
    const taskLinked = state.links.some((entry) => entry.link.taskId !== null);
    // Confirmed policy (contract 2.2): a ready asset linked both directly to the project and to one
    // of its tasks is a legacy dual association. It blocks the whole deletion, preview and
    // confirmation, whatever the choice; nothing is resolved here, only refused.
    if (
      state.asset.status === 'ready' &&
      taskLinked &&
      state.links.some((entry) => entry.link.projectId !== null)
    )
      throw associationConflict();
    // Same for an asset with several tasks (invariant I2), whatever the delete or transfer choice.
    if (hasSeveralTasks(state)) throw associationConflict();
    entries.push({ state, taskLinked });
  }
  entries.sort((a, b) => compare(a.state.asset.id, b.state.asset.id));
  const named = (taskLinked: boolean) =>
    lifecycleAssets(
      entries.filter((entry) => entry.taskLinked === taskLinked).map((entry) => entry.state.asset),
    );
  return {
    entries,
    free: named(false),
    taskLinked: named(true),
    fingerprint: lifecycleFingerprint([
      'project-delete',
      projectId,
      entries.map(({ state }) => [
        state.asset.id,
        state.links.map((entry) => [entry.link.id, entry.link.taskId]),
      ]),
    ]),
  };
}

/** Records the owner of an ownerless asset, or of an asset that changes project together with its links. */
export async function setOwner(tx: Tx, assetIds: readonly string[], projectId: string) {
  if (assetIds.length)
    await tx
      .update(assets)
      .set({ projectId })
      .where(inArray(assets.id, sorted(assetIds)));
}

type DetachTask = { id: string; projectId: string; createdBy: string; teamOverride: boolean };
/**
 * Turns a task link into a project link of the owning project, in place. It keeps the link
 * identity, tags and creator, and the exact effective access at this moment: the task creator
 * becomes `inheritedCreatorId`, and a task override's teams are copied onto the link.
 */
export async function detachTaskLink(tx: Tx, actor: Me, link: LinkRow, task: DetachTask) {
  const patch: Partial<typeof projectAssets.$inferInsert> = {
    projectId: task.projectId,
    taskId: null,
  };
  if (!link.teamOverride) {
    patch.inheritedCreatorId = task.createdBy;
    if (task.teamOverride) {
      patch.teamOverride = true;
      const grants = await tx
        .select()
        .from(itemTeams)
        .where(and(eq(itemTeams.resourceType, 'task'), eq(itemTeams.resourceId, task.id)));
      await deleteItemTeamsFor(tx, 'asset_link', [link.id]);
      if (grants.length)
        await tx.insert(itemTeams).values(
          grants.map((grant) => ({
            resourceType: 'asset_link' as const,
            resourceId: link.id,
            teamId: grant.teamId,
            level: grant.level,
          })),
        );
    }
  }
  await tx.update(projectAssets).set(patch).where(eq(projectAssets.id, link.id));
  await audit(tx, {
    actorId: actor.id,
    action: 'asset.unlink',
    resourceType: 'asset_link',
    resourceId: link.id,
    meta: { ids: [task.id, task.projectId] },
  });
}

/** Deletes the assets with their links; the caller removes the returned blobs after the commit. */
export async function deleteAssetRows(tx: Tx, actor: Me, rows: readonly AssetRow[]) {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const links = await tx
    .select({ id: projectAssets.id })
    .from(projectAssets)
    .where(inArray(projectAssets.assetId, ids));
  await deleteItemTeamsFor(
    tx,
    'asset_link',
    links.map((link) => link.id),
  );
  await tx.delete(assets).where(inArray(assets.id, ids));
  for (const row of rows)
    await audit(tx, {
      actorId: actor.id,
      action: 'asset.delete',
      resourceType: 'asset',
      resourceId: row.id,
      meta: {},
    });
  return rows.flatMap((row) => row.blobPathname ?? []);
}

/** Destination permissions replace the source's: no override, no teams, no inherited creator. */
export async function inheritDestination(tx: Tx, linkIds: readonly string[]) {
  if (!linkIds.length) return;
  await deleteItemTeamsFor(tx, 'asset_link', [...linkIds]);
  await tx
    .update(projectAssets)
    .set({ teamOverride: false, inheritedCreatorId: null })
    .where(inArray(projectAssets.id, [...linkIds]));
}

export async function auditAssetMove(
  tx: Tx,
  actor: Me,
  moves: readonly { id: string; source: string }[],
  destinationId: string,
) {
  for (const { id, source } of moves)
    await audit(tx, {
      actorId: actor.id,
      action: 'asset.move',
      resourceType: 'asset',
      resourceId: id,
      meta: { ids: [source, destinationId] },
    });
}
