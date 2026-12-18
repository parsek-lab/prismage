import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { ItemResourceType, Me } from 'shared';
import { getDb } from '../db/client';
import { itemTeams, notes, projectAssets, properties, tasks, teamMembers } from '../db/schema';
import type { Db, Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { activeUserFilter, projectGrantFilter, type Action, type UserRef } from './projects';

export type ItemColumns = {
  projectId: AnyPgColumn<{ data: string }>;
  /** Notes and asset links: a task-owned one has no project of its own and follows the task. */
  taskId?: AnyPgColumn<{ data: string }>;
  id: AnyPgColumn<{ data: string; notNull: true }>;
  createdBy: AnyPgColumn<{ data: string; notNull: true }>;
  /** Asset links only: the former task creator of a detached link, a creator-class exception. */
  inheritedCreatorId?: AnyPgColumn<{ data: string }>;
  teamOverride: AnyPgColumn<{ data: boolean; notNull: true }>;
};
type ItemTable = PgTable & ItemColumns;
const ITEM_TABLES: Record<ItemResourceType, ItemTable> = {
  task: tasks,
  property: properties,
  asset_link: projectAssets,
  note: notes,
};

/** Project access first; then the creator, the inherited level or the override's teams. */
export function itemAccessFilter(
  userId: UserRef,
  resourceType: ItemResourceType,
  cols: ItemColumns,
  action: Action,
): SQL {
  const overrideGrant = sql`exists (select 1 from ${itemTeams}
    inner join ${teamMembers} on ${teamMembers.teamId} = ${itemTeams.teamId}
    where ${itemTeams.resourceType} = ${resourceType} and ${itemTeams.resourceId} = ${cols.id}
      and ${teamMembers.userId} = ${userId}
      ${action === 'write' ? sql`and ${itemTeams.level} = 'write'` : sql``})`;
  const projectId = cols.taskId
    ? sql`coalesce(${cols.projectId}, (select ${tasks.projectId} from ${tasks} where ${tasks.id} = ${cols.taskId}))`
    : cols.projectId;
  const inherited = cols.taskId
    ? sql`(exists (select 1 from ${tasks} where ${tasks.id} = ${cols.taskId}
        and ${itemAccessFilter(userId, 'task', tasks, action)})
      or (${cols.taskId} is null and ${projectGrantFilter(userId, projectId, action)}))`
    : projectGrantFilter(userId, projectId, action);
  // Never null: callers negate this filter (`not exists`), where a null would read as a pass.
  const inheritedCreator = cols.inheritedCreatorId
    ? sql`coalesce(${cols.inheritedCreatorId} = ${userId}, false)`
    : sql`false`;
  // A task's note is readable only by someone who can also read the task: the note's own access
  // can narrow what the task allows, never widen it (a team removed from the task loses its notes).
  const taskReadable =
    resourceType === 'note' && cols.taskId
      ? sql`(${cols.taskId} is null or exists (select 1 from ${tasks} where ${tasks.id} = ${cols.taskId}
          and ${itemAccessFilter(userId, 'task', tasks, 'read')}))`
      : sql`true`;
  return sql`(${projectGrantFilter(userId, projectId, 'read')} and ${taskReadable} and (
    ${cols.createdBy} = ${userId}
    or ${inheritedCreator}
    or (not ${cols.teamOverride} and ${inherited})
    or (${cols.teamOverride} and ${overrideGrant})
  ))`;
}

function itemActionFilter(
  user: Me,
  resourceType: ItemResourceType,
  cols: ItemColumns,
  action: Action,
): SQL {
  return sql`(${activeUserFilter(user)} and ${itemAccessFilter(user.id, resourceType, cols, action)})`;
}

export function itemFilter(user: Me, resourceType: ItemResourceType, cols: ItemColumns): SQL {
  return itemActionFilter(user, resourceType, cols, 'read');
}

export async function canItem(
  user: Me,
  resourceType: ItemResourceType,
  itemId: string,
  action: Action,
  db: Db | Tx = getDb(),
): Promise<boolean> {
  const table = ITEM_TABLES[resourceType];
  const [row] = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.id, itemId), itemActionFilter(user, resourceType, table, action)))
    .limit(1);
  return row !== undefined;
}

/** One query for a list's `canWrite` flags. */
export async function writableItemIds(
  user: Me,
  resourceType: ItemResourceType,
  ids: string[],
  db: Db | Tx,
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const table = ITEM_TABLES[resourceType];
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(and(inArray(table.id, ids), itemActionFilter(user, resourceType, table, 'write')));
  return new Set(rows.map((row) => row.id));
}

export async function requireItem(
  user: Me,
  resourceType: ItemResourceType,
  itemId: string,
  action: Action,
  db: Db | Tx = getDb(),
): Promise<void> {
  if (!(await canItem(user, resourceType, itemId, 'read', db)))
    throw new ApiError(404, 'NOT_FOUND');
  if (action !== 'read' && !(await canItem(user, resourceType, itemId, action, db)))
    throw new ApiError(403, 'FORBIDDEN');
}

/** `resource_id` has no foreign key, so every item delete calls this first. */
export async function deleteItemTeamsFor(
  tx: Tx,
  resourceType: ItemResourceType,
  ids: string[],
): Promise<void> {
  if (!ids.length) return;
  await tx
    .delete(itemTeams)
    .where(and(eq(itemTeams.resourceType, resourceType), inArray(itemTeams.resourceId, ids)));
}

/**
 * Called with the project row locked for update, which blocks concurrent override
 * changes. Without `teamIds` it clears every override, before the cascading delete.
 */
export async function deleteProjectItemTeams(
  tx: Tx,
  projectId: string,
  teamIds?: string[],
): Promise<void> {
  if (teamIds && !teamIds.length) return;
  for (const [resourceType, table] of Object.entries(ITEM_TABLES)) {
    await tx.delete(itemTeams).where(
      and(
        eq(itemTeams.resourceType, resourceType as ItemResourceType),
        inArray(
          itemTeams.resourceId,
          tx
            .select({ id: table.id })
            .from(table)
            .where(
              or(
                eq(table.projectId, projectId),
                table.taskId &&
                  inArray(
                    table.taskId,
                    tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.projectId, projectId)),
                  ),
              ),
            ),
        ),
        teamIds ? inArray(itemTeams.teamId, teamIds) : undefined,
      ),
    );
  }
}
