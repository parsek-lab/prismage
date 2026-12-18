import { and, asc, count, desc, eq, ilike, inArray, notInArray, or, sql } from 'drizzle-orm';
import { CLOSED_TASK_STATUSES, COVER_CONTENT_TYPES, type ProjectDelete } from 'shared';
import {
  projectDetailSchema,
  projectSchema,
  type Me,
  type ProjectStatus,
  type TeamGrantInput,
  projectTeamsSchema,
  adminProjectsSchema,
} from 'shared';
import {
  adminProjectsFilter,
  deleteProjectItemTeams,
  initialProjectTeams,
  itemFilter,
  requireProject,
  requireProjectAdmin,
  validateProjectTeams,
  visibleProjectsFilter,
} from '../authz';
import { getDb, one } from '../db/client';
import {
  assets,
  projectAssets,
  projects,
  projectTeams,
  tasks,
  teamMembers,
  teams,
  users,
} from '../db/schema';
import { audit, type Db, type Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { conflict, likePattern } from '../lib/validation';
import { notifyProjectShared } from './notifications';
import {
  associationConflict,
  auditAssetMove,
  checkConfirmation,
  deleteAssetRows,
  inheritDestination,
  lockProjects,
  lockTasks,
  previewTransaction,
  projectDeletionInventory,
  requireNoPendingUploads,
  setOwner,
} from './asset-lifecycle';
import { deleteBlobs } from './task-owned-assets';
import { topologyTransaction } from './task-topology';

type ProjectRow = typeof projects.$inferSelect;

export type CreateProjectInput = {
  name: string;
  description?: string | null;
  status?: ProjectStatus;
  teams?: TeamGrantInput[];
};
export type UpdateProjectInput = {
  name?: string;
  description?: string | null;
  status?: ProjectStatus;
  coverLinkId?: string | null;
  parentId?: string | null;
};

/** Item DTOs name their project; a readable item implies a readable project. */
export async function projectNames(ids: string[], db: Db | Tx): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(inArray(projects.id, unique));
  return new Map(rows.map((row) => [row.id, row.name]));
}

export async function assembleProjects(
  actor: Me,
  rows: ProjectRow[],
  db: Db | Tx = getDb(),
  options: { onlyMyTodoTasks?: boolean } = {},
) {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const parentIds = rows.flatMap((row) => (row.parentId ? [row.parentId] : []));
  const parents = parentIds.length
    ? await db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(and(inArray(projects.id, parentIds), visibleProjectsFilter(actor)))
    : [];
  const coverIds = rows.flatMap((row) => (row.coverLinkId ? [row.coverLinkId] : []));
  const covers = coverIds.length
    ? await db
        .select({ linkId: projectAssets.id, assetId: projectAssets.assetId })
        .from(projectAssets)
        // A cover hidden by an override is no cover at all for this reader.
        .where(
          and(inArray(projectAssets.id, coverIds), itemFilter(actor, 'asset_link', projectAssets)),
        )
    : [];
  // One grouped query; the same read filter as the task list, so hidden tasks are not counted.
  const todo = await db
    .select({ projectId: tasks.projectId, count: count() })
    .from(tasks)
    .where(
      and(
        inArray(tasks.projectId, ids),
        eq(tasks.status, 'todo'),
        options.onlyMyTodoTasks ? eq(tasks.assigneeId, actor.id) : undefined,
        itemFilter(actor, 'task', tasks),
      ),
    )
    .groupBy(tasks.projectId);
  return rows.map((row) => {
    return projectSchema.parse({
      id: row.id,
      name: row.name,
      description: row.description,
      status: row.status,
      cover: covers.find((cover) => cover.linkId === row.coverLinkId) ?? null,
      parent: parents.find((parent) => parent.id === row.parentId) ?? null,
      todoCount: todo.find((entry) => entry.projectId === row.id)?.count ?? 0,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  });
}

export async function listProjects(
  actor: Me,
  filter: {
    status?: ProjectStatus;
    q?: string;
    hasOpenTasks?: boolean;
    hasTodoTasks?: boolean;
    hasMyTodoTasks?: boolean;
  },
) {
  const db = getDb();
  const conditions = [visibleProjectsFilter(actor)];
  if (filter.hasOpenTasks)
    conditions.push(sql`exists (select 1 from ${tasks}
      where ${tasks.projectId} = ${projects.id} and ${notInArray(tasks.status, [...CLOSED_TASK_STATUSES])}
        and ${itemFilter(actor, 'task', tasks)})`);
  if (filter.hasTodoTasks)
    conditions.push(sql`exists (select 1 from ${tasks}
      where ${tasks.projectId} = ${projects.id} and ${tasks.status} = 'todo'
        and ${itemFilter(actor, 'task', tasks)})`);
  // Dashboard eligibility: a project qualifies only through a todo task assigned to the reader.
  if (filter.hasMyTodoTasks)
    conditions.push(sql`exists (select 1 from ${tasks}
      where ${tasks.projectId} = ${projects.id} and ${tasks.status} = 'todo'
        and ${tasks.assigneeId} = ${actor.id}
        and ${itemFilter(actor, 'task', tasks)})`);
  if (filter.status) conditions.push(eq(projects.status, filter.status));
  // The id is matched too, so a pasted id finds a project whose name does not contain it.
  if (filter.q) {
    const pattern = likePattern(filter.q);
    const matches = or(ilike(projects.name, pattern), ilike(sql`${projects.id}::text`, pattern));
    if (matches) conditions.push(matches);
  }
  // shortcut: no pagination, add it if any list nears 200
  const rows = await db
    .select()
    .from(projects)
    .where(and(...conditions))
    .orderBy(desc(projects.updatedAt))
    .limit(200);
  return {
    items: await assembleProjects(actor, rows, db, { onlyMyTodoTasks: filter.hasMyTodoTasks }),
  };
}

export async function projectDetail(actor: Me, id: string, db: Db | Tx = getDb()) {
  const [row] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), visibleProjectsFilter(actor)))
    .limit(1);
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  const project = one(await assembleProjects(actor, [row], db));
  const [children] = await db
    .select({ value: count() })
    .from(projects)
    .where(and(eq(projects.parentId, id), visibleProjectsFilter(actor)));
  return projectDetailSchema.parse({
    ...project,
    myLevel: await requireProject(actor, id, 'read', db),
    childCount: children?.value ?? 0,
  });
}

export async function createProject(actor: Me, input: CreateProjectInput) {
  return getDb().transaction(async (tx) => {
    const grants = await initialProjectTeams(tx, actor, input.teams);
    const row = one(
      await tx
        .insert(projects)
        .values({
          name: input.name,
          description: input.description ?? null,
          status: input.status ?? 'planned',
        })
        .returning(),
    );
    await tx.insert(projectTeams).values(grants.map((grant) => ({ ...grant, projectId: row.id })));
    await notifyProjectShared(tx, actor, row.id, [], await projectUsers(tx, row.id));
    await audit(tx, {
      actorId: actor.id,
      action: 'project.create',
      resourceType: 'project',
      resourceId: row.id,
      meta: { fields: Object.keys(input) },
    });
    return projectDetail(actor, row.id, tx);
  });
}

/** Both rows are locked by the caller, so one level holds under concurrent changes. */
async function requireValidParent(
  tx: Tx,
  actor: Me,
  id: string,
  parent: ProjectRow | undefined,
  parentId: string,
) {
  if (parentId === id) throw new ApiError(400, 'INVALID_PARENT');
  await requireProject(actor, parentId, 'write', tx);
  if (parent?.parentId) throw new ApiError(400, 'INVALID_PARENT');
  const [child] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.parentId, id))
    .limit(1);
  if (child) throw new ApiError(400, 'INVALID_PARENT');
}

export async function updateProject(actor: Me, id: string, input: UpdateProjectInput) {
  // A cover change locks a link, so it joins the asset writers that hold the topology lock.
  const run = <T>(fn: (tx: Tx) => Promise<T>) =>
    input.coverLinkId !== undefined
      ? conflict(() => topologyTransaction(fn))
      : getDb().transaction(fn);
  return run(async (tx) => {
    // Locked in id order: two projects being nested into each other must not deadlock.
    const locked = await tx
      .select()
      .from(projects)
      .where(
        and(
          inArray(projects.id, input.parentId ? [id, input.parentId] : [id]),
          visibleProjectsFilter(actor),
        ),
      )
      .orderBy(asc(projects.id))
      .for('update');
    const row = locked.find((candidate) => candidate.id === id);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    await requireProject(actor, id, 'write', tx);
    if (input.parentId)
      await requireValidParent(
        tx,
        actor,
        id,
        locked.find((candidate) => candidate.id === input.parentId),
        input.parentId,
      );
    if (input.coverLinkId) await requireCover(tx, actor, id, input.coverLinkId);
    one(
      await tx
        .update(projects)
        .set({
          ...(input.coverLinkId !== undefined ? { coverLinkId: input.coverLinkId } : {}),
          ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(projects.id, id), visibleProjectsFilter(actor)))
        .returning(),
    );
    await audit(tx, {
      actorId: actor.id,
      action: 'project.update',
      resourceType: 'project',
      resourceId: id,
      meta: { fields: Object.keys(input) },
    });
    return projectDetail(actor, id, tx);
  });
}

type ProjectTeamRow = {
  id: string;
  name: string;
  ownerName: string | null;
  level: 'read' | 'write';
};

/**
 * Teams of several projects in one query: grouped in memory, `teams.name` order kept inside each
 * project and the same per-project cap the single-project read applies.
 */
async function teamRowsFor(ids: string[], db: Db | Tx): Promise<Map<string, ProjectTeamRow[]>> {
  const unique = [...new Set(ids)];
  const grouped = new Map<string, ProjectTeamRow[]>();
  if (!unique.length) return grouped;
  const rows = await db
    .select({
      projectId: projectTeams.projectId,
      id: teams.id,
      name: teams.name,
      // Only a private team has an owner, so this stays null for normal teams in the same read.
      ownerName: users.name,
      level: projectTeams.level,
    })
    .from(projectTeams)
    .innerJoin(teams, eq(teams.id, projectTeams.teamId))
    .leftJoin(users, eq(users.id, teams.ownerId))
    .where(inArray(projectTeams.projectId, unique))
    .orderBy(asc(teams.name), asc(projectTeams.projectId));
  for (const row of rows) {
    const items = grouped.get(row.projectId) ?? [];
    // shortcut: no pagination, add it if any list nears 200
    if (items.length < 200)
      items.push({
        id: row.id,
        name: row.name,
        // A blank profile name behaves like a missing one; the client falls back to its label.
        ownerName: row.ownerName?.trim() || null,
        level: row.level,
      });
    grouped.set(row.projectId, items);
  }
  return grouped;
}

async function teamRows(id: string, db: Db | Tx) {
  const items = (await teamRowsFor([id], db)).get(id) ?? [];
  return projectTeamsSchema.parse({ items });
}

export async function listProjectTeams(actor: Me, id: string) {
  const db = getDb();
  await requireProject(actor, id, 'read', db);
  return teamRows(id, db);
}

export async function replaceProjectTeams(actor: Me, id: string, input: TeamGrantInput[]) {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, id), visibleProjectsFilter(actor)))
      .for('update');
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    await requireProject(actor, id, 'write', tx);
    return setTeams(tx, actor, id, input);
  });
}

export async function replaceAdminProjectTeams(actor: Me, id: string, input: TeamGrantInput[]) {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, id), adminProjectsFilter(actor)))
      .for('update');
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    return setTeams(tx, actor, id, input);
  });
}

/** Active users reached through the project's teams, for `project_shared` notifications. */
async function projectUsers(tx: Tx, id: string) {
  return tx
    .selectDistinct({ userId: teamMembers.userId })
    .from(projectTeams)
    .innerJoin(teamMembers, eq(teamMembers.teamId, projectTeams.teamId))
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(and(eq(projectTeams.projectId, id), eq(users.status, 'active')));
}

async function setTeams(tx: Tx, actor: Me, id: string, input: TeamGrantInput[]) {
  const grants = await validateProjectTeams(tx, actor, input, id);
  const previous = await tx
    .select({ teamId: projectTeams.teamId })
    .from(projectTeams)
    .where(eq(projectTeams.projectId, id));
  const before = await projectUsers(tx, id);
  const kept = new Set(grants.map((grant) => grant.teamId));
  await deleteProjectItemTeams(
    tx,
    id,
    previous.map((team) => team.teamId).filter((teamId) => !kept.has(teamId)),
  );
  await tx.delete(projectTeams).where(eq(projectTeams.projectId, id));
  await tx.insert(projectTeams).values(grants.map((grant) => ({ ...grant, projectId: id })));
  await tx.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, id));
  await notifyProjectShared(tx, actor, id, before, await projectUsers(tx, id));
  await audit(tx, {
    actorId: actor.id,
    action: 'project.teams',
    resourceType: 'project',
    resourceId: id,
    meta: { ids: grants.map((grant) => grant.teamId) },
  });
  return teamRows(id, tx);
}

export async function listAdminProjects(actor: Me) {
  return getDb().transaction(async (tx) => {
    // shortcut: no pagination, add it if any list nears 200
    const rows = await tx
      .select({
        id: projects.id,
        name: projects.name,
        description: projects.description,
        status: projects.status,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt,
      })
      .from(projects)
      .where(adminProjectsFilter(actor))
      .orderBy(desc(projects.updatedAt))
      .limit(200);
    const ids = rows.map((row) => row.id);
    const teamsByProject = await teamRowsFor(ids, tx);
    const items = rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      teams: teamsByProject.get(row.id) ?? [],
    }));
    await audit(tx, {
      actorId: actor.id,
      action: 'project.admin_list',
      resourceType: 'project',
      resourceId: null,
      meta: { ids },
    });
    return adminProjectsSchema.parse({ items });
  });
}

/** The project must be readable and the actor an admin, as for the deletion itself. */
async function requireDeletable(tx: Tx, actor: Me, id: string) {
  const [row] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, id), visibleProjectsFilter(actor)));
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  await requireProjectAdmin(actor, id, tx);
}

/** The assets the deletion would affect, in the two groups of the confirmation, and their fingerprint. */
export async function previewProjectDeletion(actor: Me, id: string) {
  return previewTransaction(async (tx) => {
    await requireDeletable(tx, actor, id);
    await requireNoPendingUploads(tx, id);
    const inventory = await projectDeletionInventory(tx, actor, id, false);
    return {
      fingerprint: inventory.fingerprint,
      freeAssets: inventory.free,
      taskLinkedAssets: inventory.taskLinked,
    };
  });
}

/**
 * It deletes tasks, so it holds the topology lock; outside subtasks are detached by the foreign
 * key. The project's ready assets are deleted or transferred only as the confirmed choice says.
 */
export async function deleteProject(actor: Me, id: string, choice?: ProjectDelete) {
  const blobs = await conflict(() =>
    topologyTransaction(async (tx) => {
      const destinationId = choice?.assets === 'reassign' ? choice.projectId : undefined;
      await lockProjects(tx, destinationId ? [id, destinationId] : [id]);
      await requireDeletable(tx, actor, id);
      await requireNoPendingUploads(tx, id);
      if (destinationId) {
        await requireProject(actor, destinationId, 'write', tx);
        if (destinationId === id) throw new ApiError(400, 'INVALID_REFERENCE');
      }
      await lockTasks(
        tx,
        (await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.projectId, id))).map(
          (task) => task.id,
        ),
        'update',
      );
      const inventory = await projectDeletionInventory(tx, actor, id, true);
      const selected = new Set(choice?.assets === 'reassign' ? choice.transferAssetIds : []);
      const transferred = inventory.entries.filter(({ state }) => selected.has(state.asset.id));
      // A transferred asset keeps exactly one association: two of them are never merged.
      if (transferred.some(({ state }) => state.links.length !== 1)) throw associationConflict();
      checkConfirmation(inventory.entries.length, inventory.fingerprint, choice?.fingerprint);
      if (transferred.length < selected.size) throw new ApiError(409, 'LIFECYCLE_STALE');
      if (destinationId && transferred.length) {
        const linkIds = transferred.flatMap(({ state }) => state.links.map(({ link }) => link.id));
        // Task links are detached and transferred in one update; destination permissions apply.
        await inheritDestination(tx, linkIds);
        await tx
          .update(projectAssets)
          .set({ projectId: destinationId, taskId: null })
          .where(inArray(projectAssets.id, linkIds));
        await setOwner(
          tx,
          transferred.map(({ state }) => state.asset.id),
          destinationId,
        );
        await auditAssetMove(
          tx,
          actor,
          transferred.map(({ state }) => ({ id: state.asset.id, source: id })),
          destinationId,
        );
      }
      const removed = await deleteAssetRows(
        tx,
        actor,
        inventory.entries
          .map(({ state }) => state.asset)
          .filter((asset) => !selected.has(asset.id)),
      );
      await deleteProjectItemTeams(tx, id);
      await tx.delete(projects).where(and(eq(projects.id, id), visibleProjectsFilter(actor)));
      await audit(tx, {
        actorId: actor.id,
        action: 'project.delete',
        resourceType: 'project',
        resourceId: id,
        meta: {},
      });
      return removed;
    }),
  );
  await deleteBlobs(blobs);
}

/** The cover must be a ready image file linked to this project. */
async function requireCover(tx: Tx, actor: Me, projectId: string, linkId: string) {
  const [row] = await tx
    .select({ id: projectAssets.id })
    .from(projectAssets)
    .innerJoin(assets, eq(assets.id, projectAssets.assetId))
    .where(
      and(
        eq(projectAssets.id, linkId),
        eq(projectAssets.projectId, projectId),
        eq(assets.kind, 'file'),
        eq(assets.status, 'ready'),
        inArray(assets.contentType, [...COVER_CONTENT_TYPES]),
        itemFilter(actor, 'asset_link', projectAssets),
      ),
    )
    .for('update', { of: projectAssets });
  if (!row) throw new ApiError(400, 'INVALID_COVER');
}
