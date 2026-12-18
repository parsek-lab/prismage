import {
  and,
  arrayOverlaps,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  latestStart,
  rollup,
  taskParentOptionsSchema,
  taskSchema,
  TASK_LIST_LIMIT,
  taskScheduleSchema,
  type ScheduleNode,
  type ScheduleTotals,
  taskSubscriberSchema,
  taskFilterOptionsSchema,
  CLOSED_TASK_STATUSES,
  type ItemTeamsInput,
  type Me,
  type TaskDelete,
  type TaskStatus,
} from 'shared';
import {
  autoSubscribe,
  canItem,
  canProject,
  canReadTask,
  currentSubscriberFilter,
  deleteItemTeamsFor,
  projectScopeFilter,
  requireSubscriptionChange,
  itemFilter,
  requireItem,
  requireMove,
  requireProject,
  validateItemTeams,
  writableItemIds,
  visibleProjectsFilter,
} from '../authz';
import { getDb, one } from '../db/client';
import {
  assets,
  notes,
  projectAssets,
  projects,
  projectTeams,
  taskRanks,
  taskSubscribers,
  tasks,
  teamMembers,
  users,
} from '../db/schema';
import { audit, type Db, type Tx } from '../lib/audit';
import { assembleLinks } from './assets';
import { ApiError } from '../lib/errors';
import { conflict, likePattern } from '../lib/validation';
import {
  applyMentions,
  notifyTaskAssigned,
  notifyTaskStatusChanged,
  retargetNotifications,
} from './notifications';
import {
  auditAssetMove,
  checkConfirmation,
  deleteAssetRows,
  detachTaskLink,
  lockProjects,
  previewTransaction,
  setOwner,
  taskDeletionInventory,
  taskMoveInventory,
} from './asset-lifecycle';
import { deleteBlobs } from './task-owned-assets';
import { rejectArchived } from './task-archive';
import {
  creationDefaults,
  decide,
  evaluateGate,
  levelOf,
  lockProject,
  lockUser,
  projectTeamsFor,
  raise,
  requireTargetWrites,
  savedRows,
  sortGrants,
  type Acl,
  type Decision,
  type Gate,
} from './task-access';
import {
  ancestorIds,
  descendantIds,
  retryingTransaction,
  topologyTransaction,
} from './task-topology';
import { itemTeamGrants, replaceItemTeams } from './teams';
import { meDto, publicUserDto } from './users';

type TaskRow = typeof tasks.$inferSelect;

export type TaskInput = {
  title?: string;
  description?: string | null;
  status?: TaskStatus;
  assigneeId?: string | null;
  dueDate?: string | null;
  durationMinutes?: number | null;
  tags?: string[];
  parentId?: string | null;
};

// shortcut: server UTC date, use the user's timezone if needed.
const dueSoonFilter = sql`${tasks.dueDate} is not null
  and ${tasks.dueDate} <= (now() at time zone 'utc')::date + 2
  and ${tasks.status} not in ('done', 'archived')`;

/** Due date first (undated last); then unranked tasks newest first, then the user's ranks. */
const orderTasks = (actor: Me) => [
  sql`${tasks.dueDate} asc nulls last`,
  sql`(select ${taskRanks.rank} from ${taskRanks}
    where ${taskRanks.taskId} = ${tasks.id} and ${taskRanks.userId} = ${actor.id}) asc nulls first`,
  desc(tasks.createdAt),
  asc(tasks.id),
];

type Rollup = ScheduleTotals & {
  /** The task has an estimate of its own and open readable subtasks, so its own estimate is not used. */
  ownIgnored: boolean;
};

/**
 * `rollup()` of each row over its readable, unfinished descendants, in one query for the whole batch.
 * Hidden tasks never contribute and neither does anything below them: the walk stops at the first one.
 */
async function subtreeRollups(actor: Me, rows: TaskRow[], db: Db | Tx) {
  const ids = rows.map((row) => row.id);
  // Two steps: inlined as `id in (recursive cte)`, the planner checked `itemFilter` on every task.
  const descendants = ids.length
    ? (
        await db.execute<{ id: string }>(sql`with recursive d(id) as (
            select id from tasks where parent_id in (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})
            union select t.id from tasks t join d on t.parent_id = d.id)
          select id from d`)
      ).map((row) => row.id)
    : [];
  const open = descendants.length
    ? await db
        .select()
        .from(tasks)
        .where(
          and(
            inArray(tasks.id, descendants),
            notInArray(tasks.status, [...CLOSED_TASK_STATUSES]),
            itemFilter(actor, 'task', tasks),
          ),
        )
    : [];
  const byParent = new Map<string | null, TaskRow[]>();
  for (const row of open) byParent.set(row.parentId, [...(byParent.get(row.parentId) ?? []), row]);
  const result = new Map<string, Rollup>();
  for (const row of rows) {
    // `seen` keeps corrupt cyclic data from recursing forever.
    const seen = new Set<string>();
    const build = (node: TaskRow): ScheduleNode => {
      seen.add(node.id);
      return {
        durationMinutes: node.durationMinutes,
        children: (byParent.get(node.id) ?? []).filter((child) => !seen.has(child.id)).map(build),
      };
    };
    const tree = build(row);
    result.set(row.id, {
      ...rollup(tree),
      ownIgnored: row.durationMinutes !== null && tree.children.length > 0,
    });
  }
  return result;
}

async function assemble(actor: Me, rows: TaskRow[], db: Db | Tx) {
  const ids = [
    ...new Set(rows.flatMap((row) => [row.createdBy, ...(row.assigneeId ? [row.assigneeId] : [])])),
  ];
  const people = ids.length ? await db.select().from(users).where(inArray(users.id, ids)) : [];
  const userDto = (id: string) => {
    const row = people.find((candidate) => candidate.id === id);
    return row ? publicUserDto(row) : null;
  };
  const taskIds = rows.map((row) => row.id);
  const noteCounts = taskIds.length
    ? await db
        .select({ taskId: notes.taskId, count: count() })
        .from(notes)
        .where(and(inArray(notes.taskId, taskIds), itemFilter(actor, 'note', notes)))
        .groupBy(notes.taskId)
    : [];
  const assetCounts = taskIds.length
    ? await db
        .select({ taskId: projectAssets.taskId, count: count() })
        .from(projectAssets)
        .innerJoin(assets, eq(assets.id, projectAssets.assetId))
        .where(
          and(
            inArray(projectAssets.taskId, taskIds),
            eq(assets.status, 'ready'),
            itemFilter(actor, 'asset_link', projectAssets),
          ),
        )
        .groupBy(projectAssets.taskId)
    : [];
  const projectIds = [...new Set(rows.map((row) => row.projectId))];
  const projectNames = projectIds.length
    ? await db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(inArray(projects.id, projectIds))
    : [];
  const parentIds = [...new Set(rows.flatMap((row) => (row.parentId ? [row.parentId] : [])))];
  const parent = alias(tasks, 'parent');
  // Only readable parents are named; an unreadable one is indistinguishable from none.
  const parents = parentIds.length
    ? await db
        .select({ id: parent.id, title: parent.title, projectName: projects.name })
        .from(parent)
        .innerJoin(projects, eq(projects.id, parent.projectId))
        .where(and(inArray(parent.id, parentIds), itemFilter(actor, 'task', parent)))
    : [];
  const grants = await itemTeamGrants('task', taskIds, db);
  const writable = await writableItemIds(actor, 'task', taskIds, db);
  const rollups = await subtreeRollups(actor, rows, db);
  return rows.map((row) => {
    const author = userDto(row.createdBy);
    if (!author) throw new Error('Task author is missing');
    const totals = rollups.get(row.id);
    if (!totals) throw new Error('Task rollup is missing');
    return taskSchema.parse({
      id: row.id,
      projectId: row.projectId,
      projectName: projectNames.find((entry) => entry.id === row.projectId)?.name ?? '',
      title: row.title,
      description: row.description,
      status: row.status,
      assignee: row.assigneeId ? userDto(row.assigneeId) : null,
      dueDate: row.dueDate,
      durationMinutes: row.durationMinutes,
      effort: {
        minutes: totals.effortMinutes,
        unestimated: totals.unestimated,
        ownIgnored: totals.ownIgnored,
      },
      tags: row.tags,
      parent: parents.find((entry) => entry.id === row.parentId) ?? null,
      noteCount: noteCounts.find((entry) => entry.taskId === row.id)?.count ?? 0,
      assetCount: assetCounts.find((entry) => entry.taskId === row.id)?.count ?? 0,
      canWrite: writable.has(row.id),
      teamOverride: row.teamOverride,
      teams: grants.get(row.id) ?? [],
      createdBy: author,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  });
}

export async function listTaskAssignees(actor: Me, projectId: string) {
  const db = getDb();
  await requireProject(actor, projectId, 'read', db);
  // shortcut: no pagination, add it if any list nears 200
  const rows = await db
    .selectDistinct({ user: users })
    .from(projectTeams)
    .innerJoin(teamMembers, eq(teamMembers.teamId, projectTeams.teamId))
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(and(eq(projectTeams.projectId, projectId), eq(users.status, 'active')))
    .orderBy(asc(users.name), asc(users.email))
    .limit(200);
  return { items: rows.map((row) => publicUserDto(row.user)) };
}

export type TaskFilters = {
  q?: string;
  status?: TaskStatus;
  /** Exactly these statuses; the caller never combines it with `status`, `hideDone` or `includeArchived`. */
  statuses?: TaskStatus[];
  hideDone?: boolean;
  /** Archived tasks are left out unless this is set or `status` asks for them. */
  includeArchived?: boolean;
  assigneeId?: string;
  projectId?: string;
  taskProjectId?: string;
  /** A task matches when its tags overlap this list. */
  tags?: string[];
};

/** Every predicate, including authorization, runs before the list cap. */
function taskFilters(actor: Me, assignee: 'me' | 'all', filter: TaskFilters) {
  return and(
    itemFilter(actor, 'task', tasks),
    assignee === 'me' ? eq(tasks.assigneeId, actor.id) : undefined,
    filter.assigneeId === 'unassigned'
      ? isNull(tasks.assigneeId)
      : filter.assigneeId
        ? eq(tasks.assigneeId, filter.assigneeId)
        : undefined,
    filter.statuses ? inArray(tasks.status, filter.statuses) : undefined,
    filter.status ? eq(tasks.status, filter.status) : undefined,
    filter.hideDone ? ne(tasks.status, 'done') : undefined,
    filter.statuses || filter.status || filter.includeArchived
      ? undefined
      : ne(tasks.status, 'archived'),
    // The id is matched too, so a pasted id finds a task whose text does not contain it.
    filter.q
      ? or(
          ilike(tasks.title, likePattern(filter.q)),
          ilike(tasks.description, likePattern(filter.q)),
          ilike(sql`${tasks.id}::text`, likePattern(filter.q)),
        )
      : undefined,
    filter.tags?.length ? arrayOverlaps(tasks.tags, filter.tags) : undefined,
  );
}

/** Facets deliberately ignore page filters and have no task-page cap or N+1 lookups. */
export async function listTaskFilterOptions(
  actor: Me,
  scope: { projectId?: string; includeChildren?: boolean },
) {
  const db = getDb();
  if (scope.projectId) await requireProject(actor, scope.projectId, 'read', db);
  const readableTaskScope = and(
    itemFilter(actor, 'task', tasks),
    scope.projectId
      ? projectScopeFilter(tasks.projectId, scope.projectId, scope.includeChildren === true)
      : undefined,
  );
  const scopedProjects = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(
      and(
        visibleProjectsFilter(actor),
        or(
          scope.projectId ? eq(projects.id, scope.projectId) : undefined,
          inArray(
            projects.id,
            db.select({ id: tasks.projectId }).from(tasks).where(readableTaskScope),
          ),
        ),
      ),
    )
    .orderBy(asc(projects.name), asc(projects.id));
  const assignees = await db
    .selectDistinct({ user: users })
    .from(tasks)
    .innerJoin(users, eq(users.id, tasks.assigneeId))
    .where(readableTaskScope)
    .orderBy(asc(users.name), asc(users.email), asc(users.id));
  return taskFilterOptionsSchema.parse({
    projects: scopedProjects,
    assignees: assignees.map((row) => publicUserDto(row.user)),
  });
}

export async function listProjectTasks(
  actor: Me,
  projectId: string,
  assignee: 'me' | 'all' = 'all',
  includeChildren = false,
  filter: TaskFilters = {},
) {
  const db = getDb();
  await requireProject(actor, projectId, 'read', db);
  if (filter.taskProjectId) {
    const [selected] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.id, filter.taskProjectId),
          projectScopeFilter(projects.id, projectId, includeChildren),
          visibleProjectsFilter(actor),
        ),
      )
      .limit(1);
    if (!selected) throw new ApiError(400, 'INVALID_REFERENCE');
  }
  // shortcut: no pagination, add it if any list nears 200
  const rows = await db
    .select()
    .from(tasks)
    .where(
      and(
        projectScopeFilter(tasks.projectId, projectId, includeChildren),
        filter.taskProjectId ? eq(tasks.projectId, filter.taskProjectId) : undefined,
        taskFilters(actor, assignee, filter),
      ),
    )
    .orderBy(...orderTasks(actor))
    .limit(TASK_LIST_LIMIT);
  return { items: await assemble(actor, rows, db) };
}

export async function taskDetail(actor: Me, id: string) {
  const db = getDb();
  await requireItem(actor, 'task', id, 'read', db);
  const [row] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, id), itemFilter(actor, 'task', tasks)))
    .limit(1);
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  const task = one(await assemble(actor, [row], db));
  return task;
}

/** Caller's task counts with the `tasks list --mine` predicates, without the list cap. */
export async function countMyTasks(actor: Me, db: Db = getDb()) {
  const today = sql`(now() at time zone 'utc')::date`;
  const counted = (predicate: ReturnType<typeof sql>) =>
    sql<number>`count(*) filter (where ${predicate})`.mapWith(Number);
  const [row] = await db
    .select({
      overdue: counted(sql`${dueSoonFilter} and ${tasks.dueDate} < ${today}`),
      dueSoon: counted(sql`${dueSoonFilter} and ${tasks.dueDate} >= ${today}`),
      todo: counted(sql`${tasks.status} = 'todo'`),
      doing: counted(sql`${tasks.status} = 'doing'`),
    })
    .from(tasks)
    .where(taskFilters(actor, 'me', {}));
  return row!;
}

export async function listMyTasks(
  actor: Me,
  filter: TaskFilters & { dueSoon: boolean; assignee: 'me' | 'all' },
) {
  const db = getDb();
  const rows = await db
    .select()
    .from(tasks)
    .where(
      and(
        taskFilters(actor, filter.assignee, filter),
        filter.projectId ? eq(tasks.projectId, filter.projectId) : undefined,
        filter.dueSoon ? dueSoonFilter : undefined,
      ),
    )
    .orderBy(...orderTasks(actor))
    .limit(TASK_LIST_LIMIT);
  return { items: await assemble(actor, rows, db) };
}

/**
 * Rewrites the caller's ranks of every readable task in the moved task's due-date bucket (same
 * `dueDate`, or undated) with the task moved before `beforeId`, which must share that bucket.
 * Hidden (filtered) tasks keep their relative order; the visible neighbours decide the spot.
 * A task keeps its rank number when its due date changes, so in the new day it sorts by that number
 * among the day's ranked tasks (after the unranked ones) until it is ranked again there.
 * shortcut: renumbers all readable tasks of the bucket, switch to gapped ranks if a bucket grows far past 200.
 */
export async function moveTaskRank(actor: Me, id: string, beforeId: string | null) {
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${actor.id}))`);
    await requireItem(actor, 'task', id, 'read', tx);
    if (beforeId) await requireItem(actor, 'task', beforeId, 'read', tx);
    const [moved] = await tx.select({ dueDate: tasks.dueDate }).from(tasks).where(eq(tasks.id, id));
    const bucket = moved?.dueDate ? eq(tasks.dueDate, moved.dueDate) : isNull(tasks.dueDate);
    const rows = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(bucket, itemFilter(actor, 'task', tasks)))
      .orderBy(...orderTasks(actor));
    const order = rows.map((row) => row.id).filter((taskId) => taskId !== id);
    const at = beforeId === null ? order.length : order.indexOf(beforeId);
    if (at < 0 || !rows.some((row) => row.id === id)) throw new ApiError(400, 'INVALID_REFERENCE');
    order.splice(at, 0, id);
    await tx
      .insert(taskRanks)
      .values(order.map((taskId, rank) => ({ userId: actor.id, taskId, rank })))
      .onConflictDoUpdate({
        target: [taskRanks.userId, taskRanks.taskId],
        set: { rank: sql`excluded.rank` },
      });
  });
}

/**
 * Writes that touch the task graph take the topology lock first. Every attempt is retried on a
 * deadlock and starts from a fresh copy of the request, so no attempt sees another's mutations.
 */
const transaction = <I, T>(topology: boolean, request: I, fn: (tx: Tx, input: I) => Promise<T>) =>
  retryingTransaction(topology, (tx) => fn(tx, structuredClone(request)));

type AccessDecision = { assigneeAccess?: Decision; accessPrecondition?: string };

/**
 * Same, for writers that take part in the asset ownership protocol: on the topology path, constraint
 * errors become conflicts. `conflict()` wraps the whole retrying transaction, so deadlocks are still
 * retried and a deferred constraint error raised at commit is mapped once; the plain path is unchanged.
 */
const conflictTransaction = <I, T>(
  topology: boolean,
  request: I,
  fn: (tx: Tx, input: I) => Promise<T>,
) => (topology ? conflict(() => transaction(true, request, fn)) : transaction(false, request, fn));

/** Called under the topology lock, after the read check, so the status shown is readable. */
async function rejectArchivedParent(tx: Tx, parentId: string) {
  const [parent] = await tx
    .select({ status: tasks.status })
    .from(tasks)
    .where(eq(tasks.id, parentId));
  if (parent?.status === 'archived') throw new ApiError(409, 'PARENT_ARCHIVED');
}

/**
 * An unknown or inactive assignee is rejected before the foreign key can fail. With `lock` the row
 * is held `for share` (L3), so its status and teams cannot change until commit.
 */
async function activeAssignee(tx: Tx, assigneeId: string, lock = false) {
  const [row] = lock
    ? [await lockUser(tx, assigneeId)]
    : await tx.select().from(users).where(eq(users.id, assigneeId)).limit(1);
  if (!row || row.status !== 'active') throw new ApiError(409, 'ASSIGNEE_CANNOT_READ');
  return row;
}

async function requireAssigneeCanRead(tx: Tx, assigneeId: string, taskId: string): Promise<void> {
  const row = await activeAssignee(tx, assigneeId);
  if (!(await canItem(meDto(row), 'task', taskId, 'read', tx)))
    throw new ApiError(409, 'ASSIGNEE_CANNOT_READ');
}

export async function createTask(
  actor: Me,
  projectId: string,
  request: TaskInput & { title: string } & AccessDecision,
) {
  const parentId = request.parentId ?? null;
  return transaction(parentId !== null, request, async (tx, attempt) => {
    const { assigneeAccess, accessPrecondition, ...input } = attempt;
    await requireProject(actor, projectId, 'write', tx);
    // Read on the parent suffices; a missing or unreadable parent is the same 404.
    if (parentId) {
      await requireItem(actor, 'task', parentId, 'read', tx);
      await rejectArchivedParent(tx, parentId);
    }
    // The default rows must name the project's teams as they are at commit (L2).
    await lockProject(tx, projectId);
    const assignee = input.assigneeId ? await activeAssignee(tx, input.assigneeId, true) : null;
    // The creator always writes, so only another person can end up read-only.
    const evaluated = assignee !== null && assignee.id !== actor.id;
    const teamsOfProject = await projectTeamsFor(tx, projectId, evaluated);
    const defaults = creationDefaults(teamsOfProject, assignee?.id ?? null, actor.id);
    const row = one(
      await tx
        .insert(tasks)
        .values({
          projectId,
          title: input.title,
          description: input.description ?? null,
          status: input.status ?? 'todo',
          assigneeId: input.assigneeId ?? null,
          dueDate: input.dueDate ?? null,
          durationMinutes: input.durationMinutes ?? null,
          tags: input.tags ?? [],
          parentId,
          createdBy: actor.id,
          // The creation team set is explicit and fixed: later project teams are not inherited.
          teamOverride: true,
        })
        .returning(),
    );
    const pending: Acl = { override: true, rows: defaults };
    const gate: Gate | undefined = evaluated
      ? await evaluateGate(tx, {
          taskId: row.id,
          target: assignee,
          pending,
          pendingIsSaved: false,
          needsLostWrite: false,
          before: null,
          projectTeams: teamsOfProject,
          token: {
            op: 'create',
            projectId,
            taskId: null,
            actorId: actor.id,
            targetId: assignee.id,
            saved: null,
          },
        })
      : undefined;
    const makeEditable = decide(gate, assigneeAccess, accessPrecondition);
    await replaceItemTeams(
      tx,
      actor,
      'task',
      row.id,
      projectId,
      makeEditable && gate ? raise(gate.associated) : defaults,
    );
    if (row.assigneeId) await requireAssigneeCanRead(tx, row.assigneeId, row.id);
    if (makeEditable && assignee) await requireTargetWrites(tx, meDto(assignee), row.id);
    await autoSubscribe(tx, actor, row.id, actor.id);
    if (row.assigneeId) await autoSubscribe(tx, actor, row.id, row.assigneeId);
    await notifyTaskAssigned(tx, actor, row);
    if (row.description)
      await applyMentions(
        tx,
        actor,
        { type: 'task', id: row.id, projectId, taskId: null },
        row.description,
        null,
      );
    const task = one(await assemble(actor, [row], tx));
    return task;
  });
}

export async function updateTask(
  actor: Me,
  id: string,
  request: TaskInput & {
    teams?: ItemTeamsInput;
    completeSubtasks?: true;
    archiveSubtasks?: true;
  } & AccessDecision,
) {
  // Every status change takes the topology lock: archive, restore and their cascades are
  // serialized with every writer of the task graph, so descendants and parents cannot race.
  const topology = request.parentId !== undefined || request.status !== undefined;
  return conflictTransaction(topology, request, async (tx, attempt) => {
    // Decision fields never reach the archived-edit check or the row update.
    const {
      teams,
      completeSubtasks,
      archiveSubtasks,
      assigneeAccess,
      accessPrecondition,
      ...input
    } = attempt;
    const [current] = await tx.select().from(tasks).where(eq(tasks.id, id)).for('no key update');
    await requireItem(actor, 'task', id, 'write', tx);
    if (current?.status === 'archived') {
      // Read-only until restored: only the status change itself (with its completion) is accepted.
      const edits = Object.entries(input).some(
        ([key, value]) => key !== 'status' && value !== undefined,
      );
      if (edits || teams !== undefined || archiveSubtasks || input.status === undefined)
        throw new ApiError(409, 'TASK_ARCHIVED');
      if (input.status === 'archived') return one(await assemble(actor, [current], tx));
    }
    if (current && input.parentId !== undefined) {
      // Re-sending the current parent is a no-op, even when it is no longer readable.
      if (input.parentId === current.parentId) delete input.parentId;
      else if (input.parentId) {
        await requireItem(actor, 'task', input.parentId, 'read', tx);
        // Under the topology lock the graph is frozen; the walk covers unreadable tasks too.
        if ((await ancestorIds(tx, input.parentId)).includes(id))
          throw new ApiError(400, 'INVALID_PARENT');
        await rejectArchivedParent(tx, input.parentId);
      }
    }
    // Closing cascades: `done` needs every open descendant done, `archived` archives every
    // descendant not archived yet (done ones included). Hidden descendants count too.
    let open: TaskRow[] = [];
    const target = input.status;
    if (current && (target === 'done' || target === 'archived') && current.status !== target) {
      const ids = await descendantIds(tx, id);
      const archiving = target === 'archived';
      // Always confirmed, even when every subtask is already archived; existence is all it reveals.
      if (archiving && ids.length && !archiveSubtasks)
        throw new ApiError(409, 'SUBTASKS_ARCHIVE_REQUIRED');
      // Locked in id order; a row reopened or completed during the wait is re-evaluated.
      open = ids.length
        ? await tx
            .select()
            .from(tasks)
            .where(
              and(
                inArray(tasks.id, ids),
                archiving
                  ? ne(tasks.status, 'archived')
                  : notInArray(tasks.status, [...CLOSED_TASK_STATUSES]),
              ),
            )
            .orderBy(asc(tasks.id))
            .for('no key update')
        : [];
      if (!archiving && open.length && !completeSubtasks) throw new ApiError(409, 'SUBTASKS_OPEN');
      const openIds = open.map((task) => task.id);
      // Generic on purpose: no id, title or count of the blocking descendants.
      if ((await writableItemIds(actor, 'task', openIds, tx)).size < open.length)
        throw new ApiError(403, 'SUBTASKS_FORBIDDEN');
    }
    // The gate runs before the first write. `current` exists: requireItem passed on it.
    const saved = current!;
    const targetId = input.assigneeId !== undefined ? input.assigneeId : saved.assigneeId;
    const assigneeChanged = input.assigneeId !== undefined && input.assigneeId !== saved.assigneeId;
    const evaluated = targetId !== null && (assigneeChanged || teams !== undefined);
    let gate: Gate | undefined;
    let targetRow: typeof users.$inferSelect | undefined;
    if (evaluated) {
      await lockProject(tx, saved.projectId);
      // A new assignee must be active; the current one is only locked, as today a lost-access
      // assignee surfaces through the post-write check.
      targetRow = assigneeChanged
        ? await activeAssignee(tx, targetId, true)
        : await lockUser(tx, targetId);
      const teamsOfProject = await projectTeamsFor(tx, saved.projectId, true);
      const savedAcl: Acl = { override: saved.teamOverride, rows: await savedRows(tx, id) };
      const pending: Acl =
        teams === undefined
          ? savedAcl
          : teams === null
            ? { override: false, rows: [] }
            : {
                override: true,
                rows: sortGrants(await validateItemTeams(tx, saved.projectId, teams)),
              };
      if (targetRow)
        gate = await evaluateGate(tx, {
          taskId: id,
          target: targetRow,
          pending,
          pendingIsSaved: teams === undefined,
          needsLostWrite: !assigneeChanged,
          before: assigneeChanged ? null : await levelOf(tx, meDto(targetRow), id),
          projectTeams: teamsOfProject,
          token: {
            op: 'update',
            projectId: saved.projectId,
            taskId: id,
            actorId: actor.id,
            targetId,
            saved: { ...savedAcl, assigneeId: saved.assigneeId },
          },
        });
    } else if (input.assigneeId) await activeAssignee(tx, input.assigneeId);
    const makeEditable = decide(gate, assigneeAccess, accessPrecondition);
    const finalTeams: ItemTeamsInput | undefined =
      makeEditable && gate ? raise(gate.associated) : teams;
    if (open.length && target) {
      const completed = await tx
        .update(tasks)
        .set({ status: target, updatedAt: new Date() })
        .where(
          and(
            inArray(
              tasks.id,
              open.map((task) => task.id),
            ),
            ne(tasks.status, target),
          ),
        )
        .returning();
      // Only real transitions notify; the rows are locked, so `open` holds their previous status.
      for (const task of completed)
        await notifyTaskStatusChanged(tx, actor, task, open.find((e) => e.id === task.id)!.status);
    }
    const [row] = await tx
      .update(tasks)
      .set({
        ...input,
        ...(finalTeams === undefined ? {} : { teamOverride: finalTeams !== null }),
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, id))
      .returning();
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    if (finalTeams !== undefined)
      await replaceItemTeams(tx, actor, 'task', id, row.projectId, finalTeams);
    // Only a new assignee or a team change can invalidate access; otherwise a lost-access assignee
    // would lock the task for everyone.
    if (
      row.assigneeId &&
      (row.assigneeId !== (current?.assigneeId ?? null) || finalTeams !== undefined)
    )
      await requireAssigneeCanRead(tx, row.assigneeId, row.id);
    if (makeEditable && targetRow) await requireTargetWrites(tx, meDto(targetRow), id);
    if (row.assigneeId !== (current?.assigneeId ?? null)) {
      if (row.assigneeId) await autoSubscribe(tx, actor, id, row.assigneeId);
      await notifyTaskAssigned(tx, actor, row);
    }
    if (current && row.status !== current.status)
      await notifyTaskStatusChanged(tx, actor, row, current.status);
    if (row.description && current)
      await applyMentions(
        tx,
        actor,
        { type: 'task', id, projectId: row.projectId, taskId: null },
        row.description,
        current.description,
      );
    const task = one(await assemble(actor, [row], tx));
    return task;
  });
}

export async function listTaskAssets(actor: Me, id: string) {
  const db = getDb();
  await requireItem(actor, 'task', id, 'read', db);
  // shortcut: no pagination, add it if any list nears 200
  const rows = await db
    .select({ link: projectAssets, asset: assets })
    .from(projectAssets)
    .innerJoin(assets, eq(assets.id, projectAssets.assetId))
    .where(
      and(
        eq(projectAssets.taskId, id),
        eq(assets.status, 'ready'),
        itemFilter(actor, 'asset_link', projectAssets),
      ),
    )
    .orderBy(asc(assets.name))
    .limit(200);
  return {
    items: await assembleLinks(actor, rows, db),
  };
}

export async function listTaskSubscribers(actor: Me, id: string) {
  const db = getDb();
  await requireItem(actor, 'task', id, 'read', db);
  // shortcut: no pagination, add it if any list nears 200
  const rows = await db
    .select({ userId: users.id, name: users.name, email: users.email, avatarUrl: users.avatarUrl })
    .from(taskSubscribers)
    .innerJoin(users, eq(users.id, taskSubscribers.userId))
    .where(and(eq(taskSubscribers.taskId, id), currentSubscriberFilter(id)))
    .orderBy(asc(users.name), asc(users.email))
    .limit(200);
  return { items: rows.map((row) => taskSubscriberSchema.parse(row)) };
}

export async function changeTaskSubscription(
  actor: Me,
  id: string,
  userId: string,
  subscribe: boolean,
) {
  return getDb().transaction(async (tx) => {
    await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, id)).for('no key update');
    const user = await requireSubscriptionChange(actor, id, userId, tx);
    if (subscribe) await autoSubscribe(tx, actor, id, userId);
    else {
      const removed = await tx
        .delete(taskSubscribers)
        .where(and(eq(taskSubscribers.taskId, id), eq(taskSubscribers.userId, userId)))
        .returning();
      if (removed.length)
        await audit(tx, {
          actorId: actor.id,
          action: 'task.unsubscribe',
          resourceType: 'task',
          resourceId: id,
          meta: { ids: [userId] },
        });
    }
    return taskSubscriberSchema.parse(user);
  });
}

/**
 * Every check of a task move, before any write: the preview stops here. The topology lock freezes
 * the subtree; rows are locked in the order projects, tasks, assets, links, and re-read after.
 */
async function planTaskMove(tx: Tx, actor: Me, id: string, projectId: string, lock: boolean) {
  const ids = [id, ...(await descendantIds(tx, id))];
  const found = await tx
    .select({ projectId: tasks.projectId })
    .from(tasks)
    .where(inArray(tasks.id, ids));
  if (lock) await lockProjects(tx, [projectId, ...found.map((row) => row.projectId)]);
  const query = tx.select().from(tasks).where(inArray(tasks.id, ids)).orderBy(asc(tasks.id));
  const rows = lock ? await query.for('no key update') : await query;
  const root = rows.find((row) => row.id === id);
  await requireItem(actor, 'task', id, 'write', tx);
  if (!root) throw new ApiError(404, 'NOT_FOUND');
  // Archived descendants of an active root are carried along: only their project changes.
  rejectArchived(root.status);
  await requireMove(actor, root.projectId, projectId, tx);
  const moving = rows.filter((row) => row.projectId !== projectId);
  const movingIds = moving.map((row) => row.id);
  const sources = [...new Set(moving.map((row) => row.projectId))];
  // Every check runs before any write; a descendant failure is deliberately generic.
  if ((await writableItemIds(actor, 'task', movingIds, tx)).size < moving.length)
    throw new ApiError(403, 'SUBTASKS_FORBIDDEN');
  for (const source of sources)
    if (!(await canProject(actor, source, 'write', tx)))
      throw new ApiError(403, 'SUBTASKS_FORBIDDEN');
  if (lock && movingIds.length)
    await tx
      .select({ id: notes.id })
      .from(notes)
      .where(inArray(notes.taskId, movingIds))
      .orderBy(asc(notes.id))
      .for('update');
  const inventory = await taskMoveInventory(tx, actor, id, projectId, movingIds, lock);
  return { root, moving, inventory };
}

/** The assets that would move with the task, by full name, and the fingerprint that binds them. */
export async function previewTaskMove(actor: Me, id: string, projectId: string) {
  return previewTransaction(async (tx) => {
    const { inventory } = await planTaskMove(tx, actor, id, projectId, false);
    return { fingerprint: inventory.fingerprint, assets: inventory.items };
  });
}

/**
 * Moves the task with all its descendants (any project) to `projectId`, all or nothing, together
 * with the assets of every moving task once the exact inventory is confirmed. Every `parent_id` is
 * kept; descendants already in the target are left untouched.
 */
export async function moveTask(actor: Me, id: string, projectId: string, fingerprint?: string) {
  return conflict(() =>
    topologyTransaction(async (tx) => {
      const { root, moving, inventory } = await planTaskMove(tx, actor, id, projectId, true);
      checkConfirmation(inventory.rows.length, inventory.fingerprint, fingerprint);
      let moved = root;
      for (const row of moving) {
        const after = await moveOneTask(tx, actor, row, projectId);
        if (row.id === id) moved = after;
      }
      // The owner of a moved asset is the project of its task(s) before the move.
      const sourceOf = new Map(moving.map((row) => [row.id, row.projectId]));
      const moves = new Map(
        inventory.rows.map(({ link, asset }) => [asset.id, sourceOf.get(link.taskId!)!]),
      );
      await setOwner(tx, [...moves.keys()], projectId);
      await auditAssetMove(
        tx,
        actor,
        [...moves].map(([assetId, source]) => ({ id: assetId, source })),
        projectId,
      );
      return one(await assemble(actor, [moved], tx));
    }),
  );
}

/** Notes and assets go with the task; overrides name the old project's teams. */
async function moveOneTask(tx: Tx, actor: Me, current: TaskRow, projectId: string) {
  const id = current.id;
  const owned = (
    await tx.select({ id: notes.id }).from(notes).where(eq(notes.taskId, id)).for('update')
  ).map((note) => note.id);
  await deleteItemTeamsFor(tx, 'task', [id]);
  await deleteItemTeamsFor(tx, 'note', owned);
  await tx.update(notes).set({ teamOverride: false }).where(eq(notes.taskId, id));
  const links = await tx
    .update(projectAssets)
    .set({ teamOverride: false })
    .where(eq(projectAssets.taskId, id))
    .returning({ id: projectAssets.id });
  await deleteItemTeamsFor(
    tx,
    'asset_link',
    links.map((link) => link.id),
  );
  const row = one(
    await tx
      .update(tasks)
      .set({ projectId, teamOverride: false, updatedAt: new Date() })
      .where(eq(tasks.id, id))
      .returning(),
  );
  // Throws inside the transaction, so a failing descendant rolls back the whole move.
  if (row.assigneeId) await requireAssigneeCanRead(tx, row.assigneeId, id);
  const removed = await tx
    .delete(taskSubscribers)
    .where(and(eq(taskSubscribers.taskId, id), sql`not ${canReadTask(id, taskSubscribers.userId)}`))
    .returning();
  for (const { userId } of removed)
    await audit(tx, {
      actorId: actor.id,
      action: 'task.unsubscribe',
      resourceType: 'task',
      resourceId: id,
      meta: { ids: [userId] },
    });
  await retargetNotifications(tx, 'task', [id], projectId);
  await retargetNotifications(tx, 'note', owned, projectId);
  await audit(tx, {
    actorId: actor.id,
    action: 'task.move',
    resourceType: 'task',
    resourceId: id,
    meta: { ids: [current.projectId, projectId] },
  });
  return row;
}

/** Every check of a task deletion, before any write: the preview stops here. */
async function planTaskDelete(tx: Tx, actor: Me, id: string, lock: boolean) {
  const [first] = await tx
    .select({ projectId: tasks.projectId })
    .from(tasks)
    .where(eq(tasks.id, id));
  if (lock && first) await lockProjects(tx, [first.projectId]);
  const query = tx.select().from(tasks).where(eq(tasks.id, id));
  const [row] = lock ? await query.for('update') : await query;
  await requireItem(actor, 'task', id, 'write', tx);
  // Restore first; archived children of a deleted task are only detached by the foreign key.
  rejectArchived(row?.status);
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  return { row, inventory: await taskDeletionInventory(tx, actor, id, lock) };
}

/** The task's own assets by full name, and the fingerprint that binds a confirmed choice to them. */
export async function previewTaskDeletion(actor: Me, id: string) {
  return previewTransaction(async (tx) => {
    const { inventory } = await planTaskDelete(tx, actor, id, false);
    return { fingerprint: inventory.fingerprint, assets: inventory.items };
  });
}

/**
 * The foreign key detaches the direct subtasks; grandchildren stay under their own parents. The
 * task's own assets are left in the project (detached) or deleted, only as the confirmed choice says.
 */
export async function deleteTask(actor: Me, id: string, choice?: TaskDelete) {
  const blobs = await conflict(() =>
    topologyTransaction(async (tx) => {
      const { row, inventory } = await planTaskDelete(tx, actor, id, true);
      checkConfirmation(inventory.rows.length, inventory.fingerprint, choice?.fingerprint);
      let removed: string[] = [];
      if (choice?.assets === 'leave') {
        await setOwner(
          tx,
          inventory.rows.map((entry) => entry.asset.id),
          row.projectId,
        );
        for (const { link } of inventory.rows) await detachTaskLink(tx, actor, link, row);
      } else if (choice?.assets === 'delete')
        removed = await deleteAssetRows(
          tx,
          actor,
          inventory.rows.map((entry) => entry.asset),
        );
      await deleteItemTeamsFor(tx, 'task', [id]);
      // The notes go with the task (foreign key); `item_teams` has none.
      const owned = await tx.select({ id: notes.id }).from(notes).where(eq(notes.taskId, id));
      await deleteItemTeamsFor(
        tx,
        'note',
        owned.map((note) => note.id),
      );
      await tx.delete(tasks).where(eq(tasks.id, id));
      return removed;
    }),
  );
  await deleteBlobs(blobs);
}

export async function listTaskSubtasks(actor: Me, id: string) {
  const db = getDb();
  await requireItem(actor, 'task', id, 'read', db);
  // shortcut: no limit; add pagination if a task nears 200 direct subtasks
  const rows = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.parentId, id), itemFilter(actor, 'task', tasks)))
    .orderBy(asc(tasks.createdAt), asc(tasks.id));
  return { items: await assemble(actor, rows, db) };
}

/** Read-only and unlocked: every write re-checks the parent under the topology lock. */
export async function listTaskParentOptions(
  actor: Me,
  { taskId, projectId }: { taskId?: string; projectId?: string },
) {
  const db = getDb();
  let excluded: string[] = [];
  if (taskId) {
    await requireItem(actor, 'task', taskId, 'read', db);
    excluded = [taskId, ...(await descendantIds(db, taskId))];
  }
  // The directory scope only narrows the candidates: itemFilter below still enforces every ACL.
  if (projectId) await requireProject(actor, projectId, 'read', db);
  // shortcut: uncapped by decision; add search/pagination if readable tasks reach the thousands
  const rows = await db
    .select({ id: tasks.id, title: tasks.title, projectName: projects.name })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(
      and(
        itemFilter(actor, 'task', tasks),
        // An archived task cannot gain children.
        ne(tasks.status, 'archived'),
        // Exact project match, not a name match and no child-project expansion.
        projectId ? eq(tasks.projectId, projectId) : undefined,
        excluded.length ? notInArray(tasks.id, excluded) : undefined,
      ),
    )
    .orderBy(asc(projects.name), asc(tasks.title), asc(tasks.id));
  return taskParentOptionsSchema.parse({ items: rows });
}

/**
 * Planning figures from the readable, unfinished subtasks, plus the due date limited by readable
 * ancestors. Hidden tasks never contribute and nothing reveals them (the walk stops at the first one).
 */
export async function getTaskSchedule(actor: Me, id: string) {
  const db = getDb();
  await requireItem(actor, 'task', id, 'read', db);
  const [task] = await db.select().from(tasks).where(eq(tasks.id, id));
  if (!task) throw new ApiError(404, 'NOT_FOUND');
  const rollups = await subtreeRollups(actor, [task], db);
  const totals = rollups.get(task.id);
  if (!totals) throw new Error('Task rollup is missing');
  // shortcut: one query per ancestor level, fine for realistic depths
  let effectiveDue = task.dueDate;
  let limitedBy: { id: string; title: string; projectName: string } | null = null;
  for (let parentId = task.parentId; parentId;) {
    const [ancestor] = await db
      .select({ row: tasks, projectName: projects.name })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(eq(tasks.id, parentId), itemFilter(actor, 'task', tasks)));
    if (!ancestor) break;
    if (ancestor.row.dueDate && (effectiveDue === null || ancestor.row.dueDate < effectiveDue)) {
      effectiveDue = ancestor.row.dueDate;
      limitedBy = {
        id: ancestor.row.id,
        title: ancestor.row.title,
        projectName: ancestor.projectName,
      };
    }
    parentId = ancestor.row.parentId;
  }
  return taskScheduleSchema.parse({
    effortMinutes: totals.effortMinutes,
    criticalPathMinutes: totals.criticalPathMinutes,
    unestimated: totals.unestimated,
    ignoredOwn: totals.ignoredOwn,
    effectiveDue,
    limitedBy,
    latestStart:
      task.status === 'done' ||
      task.status === 'archived' ||
      effectiveDue === null ||
      totals.criticalPathMinutes === 0
        ? null
        : latestStart(effectiveDue, totals.criticalPathMinutes),
  });
}
