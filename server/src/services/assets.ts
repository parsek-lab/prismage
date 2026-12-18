import { randomUUID } from 'node:crypto';
import { and, asc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import {
  assetDetailSchema,
  assetDetailV2Schema,
  assetSchema,
  assetV2Schema,
  idSchema,
  projectAssetSchema,
  projectAssetV2Schema,
  tagFilterOptionsSchema,
  type AssetKind,
  type CreateProjectAsset,
  type Me,
  type UpdateProjectAsset,
  type TaskStatus,
} from 'shared';
import {
  canDeleteAsset,
  canProject,
  canWriteAsset,
  hasArchivedAssociation,
  itemFilter,
  otherAssociationLinkIds,
  projectScopeFilter,
  readableAssetsFilter,
  renamableAssetIds,
  requireAsset,
  requireItem,
  requireMove,
  requirePendingUpload,
  requireProject,
  taskLinkedAssetIds,
  writableItemIds,
} from '../authz';
import { getDb, one } from '../db/client';
import { assets, projectAssets, projects, tasks, users } from '../db/schema';
import { audit, type Db, type Tx } from '../lib/audit';
import { wantsAssetContract } from '../lib/asset-contract';
import { ApiError } from '../lib/errors';
import { blobToken, fileStore, sanitizeFilename, type FileStore } from '../lib/files';
import { fetchPublicImage } from '../lib/safe-fetch';
import { conflict, likePattern } from '../lib/validation';
import {
  associationConflict,
  deleteAssetRows,
  detachTaskLink,
  inheritDestination,
  loadStates,
  lockAssetsAndLinks,
  lockProjects,
  lockTasks,
  resolveOwner,
  setOwner,
} from './asset-lifecycle';
import { validateTask } from './notes';
import { projectDetail, projectNames } from './projects';
import { checkUpload, uploadSettings } from './settings';
import { lockTaskStatus, rejectArchived } from './task-archive';
import { deleteBlobs } from './task-owned-assets';
import { topologyTransaction } from './task-topology';
import { itemTeamGrants, replaceItemTeams } from './teams';
import { publicUserDto } from './users';

type AssetRow = typeof assets.$inferSelect;
async function assembleAssets(actor: Me, rows: AssetRow[], db: Db | Tx) {
  const uploaders = await db
    .select()
    .from(users)
    .where(inArray(users.id, [...new Set(rows.map((row) => row.uploadedBy))]));
  // Capabilities are always computed; only clients that opted in receive them.
  const v2 = wantsAssetContract();
  const renamable = await renamableAssetIds(
    actor,
    rows.map((row) => row.id),
    db,
  );
  return rows.map((row) => {
    const uploader = uploaders.find((user) => user.id === row.uploadedBy);
    if (!uploader) throw new Error('Asset uploader is missing');
    const { canRename, ...previous } = {
      id: row.id,
      name: row.name,
      kind: row.kind,
      status: row.status,
      blobPathname: row.blobPathname,
      url: row.url,
      contentType: row.contentType,
      sizeBytes: row.sizeBytes,
      uploader: publicUserDto(uploader),
      createdAt: row.createdAt.toISOString(),
      canDelete: canDeleteAsset(actor, row),
      canRename: renamable.has(row.id),
    };
    return v2 ? assetV2Schema.parse({ ...previous, canRename }) : assetSchema.parse(previous);
  });
}
type LinkRow = { link: typeof projectAssets.$inferSelect; asset: AssetRow };
export async function assembleLinks(actor: Me, rows: LinkRow[], db: Db | Tx) {
  if (!rows.length) return [];
  const linkIds = rows.map((row) => row.link.id);
  const assetDtos = await assembleAssets(
    actor,
    rows.map((row) => row.asset),
    db,
  );
  const taskIds = rows.flatMap((row) => row.link.taskId ?? []);
  const owners = taskIds.length
    ? await db
        .select({
          id: tasks.id,
          title: tasks.title,
          projectId: tasks.projectId,
          status: tasks.status,
          readable: sql<boolean>`${itemFilter(actor, 'task', tasks)}`,
        })
        .from(tasks)
        .where(inArray(tasks.id, taskIds))
    : [];
  const names = await projectNames(
    [...rows.flatMap((row) => row.link.projectId ?? []), ...owners.map((task) => task.projectId)],
    db,
  );
  const grants = await itemTeamGrants('asset_link', linkIds, db);
  const writable = await writableItemIds(actor, 'asset_link', linkIds, db);
  const writableTasks = await writableItemIds(actor, 'task', taskIds, db);
  const v2 = wantsAssetContract();
  const taskLinked = await taskLinkedAssetIds(
    rows.map((row) => row.asset.id),
    db,
  );
  const shared = await otherAssociationLinkIds(linkIds, db);
  const writableProjects = new Set<string>();
  for (const id of new Set(rows.flatMap((row) => row.link.projectId ?? [])))
    if (await canProject(actor, id, 'write', db)) writableProjects.add(id);
  return rows.map(({ link, asset }, index) => {
    const owner = owners.find((task) => task.id === link.taskId);
    const projectId = link.projectId ?? owner?.projectId;
    const { canDetach, canMove, ...previous } = {
      id: link.id,
      projectId,
      projectName: names.get(projectId ?? ''),
      asset: assetDtos[index],
      createdBy: link.createdBy,
      createdAt: link.createdAt.toISOString(),
      tags: link.tags,
      teamOverride: link.teamOverride,
      teams: grants.get(link.id) ?? [],
      canUnlink: writable.has(link.id),
      // Removing a task link detaches it (assets of an archived task are read-only until it is
      // restored); a project link can no longer be removed.
      canRemove:
        link.taskId !== null && writableTasks.has(link.taskId) && owner?.status !== 'archived',
      taskOwned: link.taskId !== null,
      task: owner?.readable ? { id: owner.id, title: owner.title } : null,
      canDetach:
        link.taskId !== null && writableTasks.has(link.taskId) && owner?.status !== 'archived',
      canMove:
        link.taskId === null &&
        writable.has(link.id) &&
        writableProjects.has(link.projectId ?? '') &&
        !taskLinked.has(asset.id) &&
        !shared.has(link.id),
    };
    return v2
      ? projectAssetV2Schema.parse({ ...previous, canDetach, canMove })
      : projectAssetSchema.parse(previous);
  });
}
export async function projectAssetDto(
  actor: Me,
  link: typeof projectAssets.$inferSelect,
  asset: AssetRow,
  db: Db | Tx,
) {
  return one(await assembleLinks(actor, [{ link, asset }], db));
}
/** A task-owned link's project is its task's. */
const linkProject = sql<string>`coalesce(${projectAssets.projectId}, (select ${tasks.projectId} from ${tasks} where ${tasks.id} = ${projectAssets.taskId}))`;
async function linkProjectId(link: typeof projectAssets.$inferSelect, db: Db | Tx) {
  if (link.projectId) return link.projectId;
  const [task] = await db
    .select({ projectId: tasks.projectId })
    .from(tasks)
    .where(eq(tasks.id, link.taskId!));
  return task!.projectId;
}
async function lockedProject(actor: Me, id: string, tx: Tx) {
  await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).for('update');
  await requireProject(actor, id, 'write', tx);
}
/** Project links in scope plus task-owned links of tasks in scope. */
function projectAssetScope(db: Db, projectId: string, includeChildren: boolean) {
  return or(
    projectScopeFilter(projectAssets.projectId, projectId, includeChildren),
    inArray(
      projectAssets.taskId,
      db
        .select({ id: tasks.id })
        .from(tasks)
        .where(projectScopeFilter(tasks.projectId, projectId, includeChildren)),
    ),
  );
}
/** The project's own assets plus the assets of its tasks, and of its children when asked. */
export async function listProjectAssets(
  actor: Me,
  projectId: string,
  tag?: string,
  includeChildren = false,
  filter: { q?: string; kind?: AssetKind; hideTaskItems?: boolean } = {},
) {
  await requireProject(actor, projectId, 'read');
  const db = getDb();
  // shortcut: no pagination, add it if any list nears 200
  const rows = await db
    .select({ link: projectAssets, asset: assets })
    .from(projectAssets)
    .innerJoin(assets, eq(assets.id, projectAssets.assetId))
    .where(
      and(
        projectAssetScope(db, projectId, includeChildren),
        eq(assets.status, 'ready'),
        itemFilter(actor, 'asset_link', projectAssets),
        tag === undefined ? undefined : sql`${tag} = any(${projectAssets.tags})`,
        filter.q === undefined
          ? undefined
          : // The id is matched too, so a pasted id finds an asset whose name does not contain it.
            or(
              ilike(assets.name, likePattern(filter.q)),
              ilike(sql`${assets.id}::text`, likePattern(filter.q)),
            ),
        filter.kind === undefined ? undefined : eq(assets.kind, filter.kind),
        // Task ownership comes from the row, not from the possibly unreadable task DTO.
        filter.hideTaskItems ? isNull(projectAssets.taskId) : undefined,
      ),
    )
    .orderBy(asc(assets.name))
    .limit(200);
  return {
    items: await assembleLinks(actor, rows, db),
  };
}
/** Facets ignore the list filters and the list cap; same scope and item authorization. */
export async function listProjectAssetFilterOptions(
  actor: Me,
  projectId: string,
  includeChildren = false,
  hideTaskItems = false,
) {
  await requireProject(actor, projectId, 'read');
  const db = getDb();
  // shortcut: facets are uncapped, add a cap if a project nears thousands of tags/authors
  const rows = await db
    .selectDistinct({ tag: sql<string>`tag` })
    .from(
      sql`(select unnest(${projectAssets.tags}) as tag from ${projectAssets}
        inner join ${assets} on ${assets.id} = ${projectAssets.assetId}
        where ${sql.join(
          [
            sql`${assets.status} = 'ready'`,
            projectAssetScope(db, projectId, includeChildren),
            itemFilter(actor, 'asset_link', projectAssets),
            ...(hideTaskItems ? [isNull(projectAssets.taskId)] : []),
          ],
          sql` and `,
        )}) as tags`,
    )
    .orderBy(sql`tag`);
  return tagFilterOptionsSchema.parse({ tags: rows.map((row) => row.tag) });
}
export async function listAssets(actor: Me, q?: string) {
  const db = getDb();
  // shortcut: picker limited to 50 results, narrow the query when more assets exist
  const rows = await db
    .select()
    .from(assets)
    .where(
      and(
        readableAssetsFilter(actor),
        q === undefined ? undefined : ilike(assets.name, likePattern(q)),
      ),
    )
    .orderBy(asc(assets.name))
    .limit(50);
  return { items: rows.length ? await assembleAssets(actor, rows, db) : [] };
}
export async function assetDetail(actor: Me, id: string, db: Db | Tx = getDb()) {
  const row = await requireAsset(actor, id, 'read', db);
  const links = await db
    .select({ id: linkProject })
    .from(projectAssets)
    .where(and(eq(projectAssets.assetId, id), itemFilter(actor, 'asset_link', projectAssets)))
    .orderBy(asc(linkProject));
  return (wantsAssetContract() ? assetDetailV2Schema : assetDetailSchema).parse({
    ...one(await assembleAssets(actor, [row], db)),
    linkedProjectIds: links.map((link) => link.id),
  });
}
async function insertLink(tx: Tx, actor: Me, projectId: string, assetId: string, taskId?: string) {
  const link = one(
    await tx
      .insert(projectAssets)
      .values({
        projectId: taskId ? null : projectId,
        taskId: taskId ?? null,
        assetId,
        createdBy: actor.id,
      })
      .returning(),
  );
  await audit(tx, {
    actorId: actor.id,
    action: 'asset.link',
    resourceType: 'asset_link',
    resourceId: link.id,
    meta: { ids: [projectId, assetId, ...(taskId ? [taskId] : [])] },
  });
  return link;
}
export async function createProjectAsset(actor: Me, projectId: string, input: CreateProjectAsset) {
  return conflict(() =>
    topologyTransaction(async (tx) => {
      await lockedProject(actor, projectId, tx);
      const taskId = input.kind === 'link' ? input.taskId : undefined;
      await validateTask(actor, tx, projectId, taskId);
      let asset: AssetRow;
      if (input.kind === 'existing') {
        await tx
          .select({ id: assets.id })
          .from(assets)
          .where(eq(assets.id, input.assetId))
          .for('update');
        asset = await requireAsset(actor, input.assetId, 'read', tx);
        // Only a zero-association asset of this very project can be linked again: no cross-project link.
        if (asset.projectId !== projectId) throw new ApiError(409, 'ASSET_PROJECT_CONFLICT');
        const state = (await loadStates(tx, [asset.id])).get(asset.id);
        if (state?.links.length) throw associationConflict();
      } else {
        const row = one(
          await tx
            .insert(assets)
            .values({
              kind: 'link',
              status: 'ready',
              name: input.name,
              url: input.url,
              uploadedBy: actor.id,
              projectId,
            })
            .returning(),
        );
        asset = row;
      }
      const link = await insertLink(tx, actor, projectId, asset.id, taskId);
      return projectAssetDto(actor, link, asset, tx);
    }),
  );
}

/**
 * Locks the owning task (if any) before the link row, like `moveTask` and `deleteTask` do. A link
 * never gains a task, so the unlocked first read can only be stale towards "no task".
 */
async function lockLinkTask(tx: Tx, id: string) {
  const [owner] = await tx
    .select({ taskId: projectAssets.taskId })
    .from(projectAssets)
    .where(eq(projectAssets.id, id));
  return owner?.taskId ? lockTaskStatus(tx, owner.taskId) : undefined;
}

export async function updateProjectAsset(actor: Me, id: string, input: UpdateProjectAsset) {
  return getDb().transaction(async (tx) => {
    const taskStatus = await lockLinkTask(tx, id);
    const [current] = await tx
      .select({ taskId: projectAssets.taskId })
      .from(projectAssets)
      .where(eq(projectAssets.id, id))
      .for('update');
    await requireItem(actor, 'asset_link', id, 'write', tx);
    if (current?.taskId) rejectArchived(taskStatus);
    const link = one(
      await tx
        .update(projectAssets)
        .set({
          ...(input.tags === undefined ? {} : { tags: input.tags }),
          ...(input.teams === undefined ? {} : { teamOverride: input.teams !== null }),
        })
        .where(eq(projectAssets.id, id))
        .returning(),
    );
    if (input.teams !== undefined)
      await replaceItemTeams(
        tx,
        actor,
        'asset_link',
        id,
        await linkProjectId(link, tx),
        input.teams,
      );
    if (input.tags !== undefined)
      await audit(tx, {
        actorId: actor.id,
        action: 'asset.update',
        resourceType: 'asset_link',
        resourceId: id,
        meta: { fields: ['tags'] },
      });
    const asset = one(await tx.select().from(assets).where(eq(assets.id, link.assetId)));
    return projectAssetDto(actor, link, asset, tx);
  });
}

/**
 * Moves a project link to another project together with its asset. A task-linked asset never moves
 * on its own, whichever of its associations (hidden ones included) is clicked.
 */
export async function moveProjectAsset(actor: Me, id: string, projectId: string) {
  return conflict(() =>
    topologyTransaction(async (tx) => {
      const [first] = await tx.select().from(projectAssets).where(eq(projectAssets.id, id));
      if (!first) throw new ApiError(404, 'NOT_FOUND');
      await lockProjects(tx, [await linkProjectId(first, tx), projectId]);
      await lockAssetsAndLinks(tx, [first.assetId]);
      const [current] = await tx.select().from(projectAssets).where(eq(projectAssets.id, id));
      if (!current) throw new ApiError(404, 'NOT_FOUND');
      await requireItem(actor, 'asset_link', id, 'write', tx);
      const source = await linkProjectId(current, tx);
      await requireMove(actor, source, projectId, tx);
      const state = (await loadStates(tx, [current.assetId])).get(current.assetId);
      if (!state) throw new ApiError(404, 'NOT_FOUND');
      if (state.links.some((entry) => entry.link.taskId !== null))
        throw new ApiError(409, 'ASSET_TASK_LINKED');
      if (state.links.length > 1) throw associationConflict();
      if (resolveOwner(state).kind === 'conflict')
        throw new ApiError(409, 'ASSET_PROJECT_CONFLICT');
      await setOwner(tx, [current.assetId], projectId);
      await inheritDestination(tx, [id]);
      const link = one(
        await tx
          .update(projectAssets)
          .set({ projectId })
          .where(eq(projectAssets.id, id))
          .returning(),
      );
      await tx
        .update(projects)
        .set({ coverLinkId: null, updatedAt: new Date() })
        .where(and(eq(projects.id, source), eq(projects.coverLinkId, id)));
      await audit(tx, {
        actorId: actor.id,
        action: 'asset.move',
        resourceType: 'asset_link',
        resourceId: id,
        meta: { ids: [source, projectId] },
      });
      const asset = one(await tx.select().from(assets).where(eq(assets.id, link.assetId)));
      return projectAssetDto(actor, link, asset, tx);
    }),
  );
}

/**
 * Remove from task: the task link becomes a project link of the same asset, in place, keeping its
 * identity, tags and exact effective access. Nothing is deleted. A project link can no longer be removed.
 */
export async function detachAssetLink(actor: Me, id: string) {
  await conflict(() =>
    topologyTransaction(async (tx) => {
      const [first] = await tx.select().from(projectAssets).where(eq(projectAssets.id, id));
      if (!first) throw new ApiError(404, 'NOT_FOUND');
      if (first.taskId) {
        const [task] = await tx
          .select({ projectId: tasks.projectId })
          .from(tasks)
          .where(eq(tasks.id, first.taskId));
        if (task) await lockProjects(tx, [task.projectId]);
        await lockTasks(tx, [first.taskId], 'share');
      }
      await lockAssetsAndLinks(tx, [first.assetId]);
      const [link] = await tx.select().from(projectAssets).where(eq(projectAssets.id, id));
      if (!link) throw new ApiError(404, 'NOT_FOUND');
      await requireItem(actor, 'asset_link', id, 'read', tx);
      if (!link.taskId) throw new ApiError(409, 'ASSET_UNLINK_RETIRED');
      await requireItem(actor, 'task', link.taskId, 'write', tx);
      const [task] = await tx.select().from(tasks).where(eq(tasks.id, link.taskId));
      if (!task) throw new ApiError(404, 'NOT_FOUND');
      rejectArchived(task.status);
      const state = (await loadStates(tx, [link.assetId])).get(link.assetId);
      if (!state || state.links.length !== 1 || resolveOwner(state).kind === 'conflict')
        throw associationConflict();
      await setOwner(tx, [link.assetId], task.projectId);
      await detachTaskLink(tx, actor, link, task);
    }),
  );
}

/** Changes only the shared display name: write on every association and no archived task one. */
export async function renameAsset(actor: Me, id: string, name: string) {
  return conflict(() =>
    topologyTransaction(async (tx) => {
      const owners = await tx
        .selectDistinct({ taskId: projectAssets.taskId })
        .from(projectAssets)
        .where(and(eq(projectAssets.assetId, id), isNotNull(projectAssets.taskId)));
      await lockTasks(
        tx,
        owners.map((owner) => owner.taskId!),
        'share',
      );
      await lockAssetsAndLinks(tx, [id]);
      await requireAsset(actor, id, 'read', tx);
      if (!(await canWriteAsset(actor, id, tx))) throw new ApiError(403, 'FORBIDDEN');
      // Generic: the caller may not be able to read the archived task.
      if (await hasArchivedAssociation(id, tx)) throw new ApiError(409, 'TASK_ARCHIVED');
      // Write access to every association is not provenance: disagreeing or foreign-owner
      // associations are refused before anything is written. The owner itself is left as it is.
      const state = (await loadStates(tx, [id])).get(id);
      if (!state || resolveOwner(state).kind === 'conflict') throw associationConflict();
      await tx.update(assets).set({ name }).where(eq(assets.id, id));
      await audit(tx, {
        actorId: actor.id,
        action: 'asset.update',
        resourceType: 'asset',
        resourceId: id,
        meta: { fields: ['name'] },
      });
      return assetDetail(actor, id, tx);
    }),
  );
}

/**
 * Every project the deletion writes: those of the associations, the recorded owner and the ones
 * whose cover is one of the asset's links (the foreign key clears it).
 */
async function deletionScope(tx: Tx, id: string) {
  const links = await tx
    .select({
      id: projectAssets.id,
      taskId: projectAssets.taskId,
      projectId: projectAssets.projectId,
      taskProjectId: tasks.projectId,
    })
    .from(projectAssets)
    .leftJoin(tasks, eq(tasks.id, projectAssets.taskId))
    .where(eq(projectAssets.assetId, id));
  const [asset] = await tx
    .select({ projectId: assets.projectId })
    .from(assets)
    .where(eq(assets.id, id));
  const covers = links.length
    ? await tx
        .select({ id: projects.id })
        .from(projects)
        .where(
          inArray(
            projects.coverLinkId,
            links.map((link) => link.id),
          ),
        )
    : [];
  const projectIds = new Set<string>(covers.map((row) => row.id));
  for (const link of links) {
    if (link.projectId) projectIds.add(link.projectId);
    if (link.taskProjectId) projectIds.add(link.taskProjectId);
  }
  if (asset?.projectId) projectIds.add(asset.projectId);
  return {
    projectIds: [...projectIds].sort(),
    taskIds: [...new Set(links.flatMap((link) => link.taskId ?? []))].sort(),
  };
}

/** The blob is deleted after the commit: storage cannot roll back, a failed delete leaves a private orphan. */
export async function deleteAsset(actor: Me, id: string, store: FileStore = fileStore) {
  const blobs = await conflict(() =>
    topologyTransaction(async (tx) => {
      // The topology lock already excludes every writer that adds, moves or removes a link, so this
      // scan decides which rows to lock; projects first, then tasks, the asset and its links.
      const scope = await deletionScope(tx, id);
      await lockProjects(tx, scope.projectIds);
      const statuses = new Map<string, TaskStatus | undefined>();
      for (const taskId of scope.taskIds) statuses.set(taskId, await lockTaskStatus(tx, taskId));
      await lockAssetsAndLinks(tx, [id]);
      // Read again under the locks: a row outside the locked set must not be written, so the
      // deletion is refused instead of locking out of order.
      const again = await deletionScope(tx, id);
      if (
        again.projectIds.some((projectId) => !scope.projectIds.includes(projectId)) ||
        again.taskIds.some((taskId) => !statuses.has(taskId))
      )
        throw new ApiError(409, 'CONFLICT');
      const asset = await requireAsset(actor, id, 'delete', tx);
      // Generic: the owner may not be able to read the archived task.
      if (again.taskIds.some((taskId) => statuses.get(taskId) === 'archived'))
        throw new ApiError(409, 'TASK_ARCHIVED');
      await deleteAssetRows(tx, actor, [asset]);
      return asset.blobPathname ? [asset.blobPathname] : [];
    }),
  );
  await deleteBlobs(blobs, store);
}
export async function createAssetPathname(actor: Me, projectId: string, name: string) {
  await requireProject(actor, projectId, 'write');
  return { pathname: `assets/${randomUUID()}/${sanitizeFilename(name)}` };
}
export function pathnameAssetId(pathname: string, name: string): string {
  const parts = pathname.split('/');
  const id = idSchema.safeParse(parts[1]);
  if (
    !id.success ||
    parts.length !== 3 ||
    parts[0] !== 'assets' ||
    parts[2] !== sanitizeFilename(name)
  )
    throw new ApiError(400, 'VALIDATION_ERROR');
  return id.data;
}
export async function registerPendingUpload(
  actor: Me,
  pathname: string,
  input: { projectId: string; name: string; taskId?: string },
) {
  const id = pathnameAssetId(pathname, input.name);
  return conflict(() =>
    topologyTransaction(async (tx) => {
      await lockedProject(actor, input.projectId, tx);
      await validateTask(actor, tx, input.projectId, input.taskId);
      const settings = await uploadSettings(tx);
      if (!settings.allowedTypes.length) throw new ApiError(400, 'VALIDATION_ERROR');
      // The owner is recorded here and is authoritative for the completion.
      // shortcut: no cleanup job, add one if pending rows accumulate
      await tx
        .insert(assets)
        .values({
          id,
          kind: 'file',
          status: 'pending',
          name: input.name,
          blobPathname: pathname,
          uploadedBy: actor.id,
          projectId: input.projectId,
        })
        .onConflictDoNothing();
      const [row] = await tx.select().from(assets).where(eq(assets.id, id)).for('update');
      if (
        !row ||
        row.uploadedBy !== actor.id ||
        row.status !== 'pending' ||
        row.blobPathname !== pathname ||
        row.name !== input.name ||
        row.projectId !== input.projectId
      )
        throw new ApiError(409, 'CONFLICT');
      return {
        allowedContentTypes: settings.allowedTypes,
        maximumSizeInBytes: settings.maxBytes,
        allowOverwrite: false,
        addRandomSuffix: false,
        validUntil: Date.now() + 10 * 60_000,
      };
    }),
  );
}
export async function completeUpload(
  actor: Me,
  id: string,
  projectId: string,
  taskId?: string,
  store: FileStore = fileStore,
) {
  const pending = await requirePendingUpload(actor, id);
  // A row registered before owners were recorded has no provable owner: the request project is
  // never adopted as evidence, so it waits for an approved disposition.
  if (!pending.projectId) throw new ApiError(409, 'CONFLICT');
  if (!pending.blobPathname) throw new Error('Pending pathname is missing');
  const metadata = await store.head(pending.blobPathname);
  return conflict(() =>
    topologyTransaction(async (tx) => {
      await lockedProject(actor, projectId, tx);
      // The owner of a pending row never changes, so this read is stable; it is repeated under the lock.
      if (pending.projectId !== projectId) throw new ApiError(409, 'ASSET_PROJECT_CONFLICT');
      await validateTask(actor, tx, projectId, taskId);
      await tx.select({ id: assets.id }).from(assets).where(eq(assets.id, id)).for('update');
      const row = await requirePendingUpload(actor, id, tx);
      if (!row.projectId) throw new ApiError(409, 'CONFLICT');
      if (row.projectId !== projectId) throw new ApiError(409, 'ASSET_PROJECT_CONFLICT');
      if (metadata.pathname !== row.blobPathname) throw new ApiError(400, 'VALIDATION_ERROR');
      checkUpload(await uploadSettings(tx), metadata);
      const asset = one(
        await tx
          .update(assets)
          .set({
            status: 'ready',
            contentType: metadata.contentType.toLowerCase(),
            sizeBytes: metadata.size,
          })
          .where(eq(assets.id, id))
          .returning(),
      );
      const link = await insertLink(tx, actor, projectId, id, taskId);
      await audit(tx, {
        actorId: actor.id,
        action: 'asset.upload',
        resourceType: 'asset',
        resourceId: id,
        meta: { ids: [projectId] },
      });
      return projectAssetDto(actor, link, asset, tx);
    }),
  );
}

const COVER_MAX_BYTES = 10 * 1024 * 1024;
const COVER_EXTENSION = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/**
 * The one place where the server downloads a user-supplied URL (see `lib/safe-fetch.ts`): the image
 * of an external link becomes a normal file asset of the project and its cover. The link stays.
 */
export async function useLinkAsCover(
  actor: Me,
  linkId: string,
  deps: { store?: FileStore; fetchImage?: typeof fetchPublicImage } = {},
) {
  const store = deps.store ?? fileStore;
  const fetchImage = deps.fetchImage ?? fetchPublicImage;
  await requireItem(actor, 'asset_link', linkId, 'write');
  const [source] = await getDb()
    .select({ projectId: projectAssets.projectId, asset: assets })
    .from(projectAssets)
    .innerJoin(assets, eq(assets.id, projectAssets.assetId))
    .where(eq(projectAssets.id, linkId));
  // A task-owned link has no project of its own to set the cover of.
  if (!source?.projectId || source.asset.kind !== 'link' || !source.asset.url)
    throw new ApiError(400, 'INVALID_COVER');
  const projectId = source.projectId;
  blobToken();
  const limits = await uploadSettings();
  let image;
  try {
    image = await fetchImage(source.asset.url, {
      maxBytes: Math.min(limits.maxBytes, COVER_MAX_BYTES),
    });
  } catch {
    // No detail: the cause may reveal internal network layout.
    throw new ApiError(400, 'INVALID_COVER');
  }
  if (!limits.allowedTypes.some((type) => type === image.contentType))
    throw new ApiError(400, 'INVALID_COVER');
  const extension = COVER_EXTENSION[image.contentType];
  const base = sanitizeFilename(source.asset.name);
  const name = (base.toLowerCase().endsWith(`.${extension}`) ? base : `${base}.${extension}`).slice(
    -255,
  );
  const id = randomUUID();
  const pathname = `assets/${id}/${sanitizeFilename(name)}`;
  await store.put(pathname, image.bytes, image.contentType);
  try {
    return await conflict(() =>
      topologyTransaction(async (tx) => {
        await lockedProject(actor, projectId, tx);
        const [still] = await tx
          .select({ id: projectAssets.id, projectId: projectAssets.projectId })
          .from(projectAssets)
          .where(eq(projectAssets.id, linkId))
          .for('update');
        if (!still) throw new ApiError(404, 'NOT_FOUND');
        // The authority checked before the fetch may be gone (committed while it ran); an
        // unreadable link stays a plain 404, whatever else changed.
        await requireItem(actor, 'asset_link', linkId, 'write', tx);
        // Moved to another project since the check above: the cover would name the wrong project.
        if (still.projectId !== projectId) throw new ApiError(409, 'CONFLICT');
        one(
          await tx
            .insert(assets)
            .values({
              id,
              kind: 'file',
              status: 'ready',
              name,
              blobPathname: pathname,
              contentType: image.contentType,
              sizeBytes: image.bytes.length,
              uploadedBy: actor.id,
              projectId,
            })
            .returning(),
        );
        const link = await insertLink(tx, actor, projectId, id);
        await audit(tx, {
          actorId: actor.id,
          action: 'asset.upload',
          resourceType: 'asset',
          resourceId: id,
          meta: { ids: [projectId] },
        });
        await tx
          .update(projects)
          .set({ coverLinkId: link.id, updatedAt: new Date() })
          .where(eq(projects.id, projectId));
        await audit(tx, {
          actorId: actor.id,
          action: 'project.update',
          resourceType: 'project',
          resourceId: projectId,
          meta: { fields: ['coverLinkId'] },
        });
        return projectDetail(actor, projectId, tx);
      }),
    );
  } catch (error) {
    // The blob is orphaned when the rows were not committed: remove it, ignoring cleanup errors.
    await store.del(pathname).catch(() => undefined);
    throw error;
  }
}
