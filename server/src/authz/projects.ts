import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Me, ProjectLevel } from 'shared';
import { getDb } from '../db/client';
import { projects, projectTeams, teamMembers, users } from '../db/schema';
import type { Db, Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { requireAdmin } from './users';

export type Action = ProjectLevel;
export type EffectiveProjectLevel = 'none' | Action;
/** A user id, or a correlated column when the check runs for many users at once. */
export type UserRef = string | AnyPgColumn;
const RANK: Record<EffectiveProjectLevel, number> = { none: 0, read: 1, write: 2 };

export function activeUserFilter(user: Me): SQL {
  return sql`exists (select 1 from ${users} where ${users.id} = ${user.id} and ${users.status} = 'active')`;
}

/** The highest level wins, so `write` needs one write grant and `read` any grant. */
export function projectGrantFilter(
  userId: UserRef,
  projectId: AnyPgColumn | SQL,
  action: Action,
): SQL {
  return sql`exists (select 1 from ${projectTeams}
    inner join ${teamMembers} on ${teamMembers.teamId} = ${projectTeams.teamId}
    where ${projectTeams.projectId} = ${projectId} and ${teamMembers.userId} = ${userId}
      ${action === 'write' ? sql`and ${projectTeams.level} = 'write'` : sql``})`;
}

/** The project, plus its children when asked; each item's own filter still decides who reads it. */
export function projectScopeFilter(
  column: AnyPgColumn,
  projectId: string,
  includeChildren: boolean,
): SQL {
  if (!includeChildren) return sql`${column} = ${projectId}`;
  return sql`(${column} = ${projectId} or ${column} in (
    select ${projects.id} from ${projects} where ${projects.parentId} = ${projectId}))`;
}

/** Shared by level checks and every project list predicate. */
export function projectActionFilter(user: Me, action: Action): SQL {
  return sql`(${activeUserFilter(user)} and ${projectGrantFilter(user.id, projects.id, action)})`;
}

export function visibleProjectsFilter(user: Me): SQL {
  return projectActionFilter(user, 'read');
}

/** Metadata/access recovery only; never use this filter for items. */
export function adminProjectsFilter(user: Me): SQL {
  requireAdmin(user);
  return activeUserFilter(user);
}

export async function projectLevel(
  user: Me,
  projectId: string,
  db: Db | Tx = getDb(),
): Promise<EffectiveProjectLevel> {
  const [row] = await db
    .select({
      level: sql<Action>`case when ${projectActionFilter(user, 'write')} then 'write' else 'read' end`,
    })
    .from(projects)
    .where(and(eq(projects.id, projectId), visibleProjectsFilter(user)))
    .limit(1);
  return row?.level ?? 'none';
}

export async function canProject(
  user: Me,
  projectId: string,
  action: Action,
  db: Db | Tx = getDb(),
): Promise<boolean> {
  return RANK[await projectLevel(user, projectId, db)] >= RANK[action];
}

/** Unreadable resources always return 404 before checking the requested action. */
export async function requireProject(
  user: Me,
  projectId: string,
  action: Action,
  db: Db | Tx = getDb(),
): Promise<Action> {
  const level = await projectLevel(user, projectId, db);
  if (level === 'none') throw new ApiError(404, 'NOT_FOUND');
  if (RANK[level] < RANK[action]) throw new ApiError(403, 'FORBIDDEN');
  return level;
}

/** Moving an item needs write on both projects, and two different projects. */
export async function requireMove(
  user: Me,
  sourceId: string,
  destinationId: string,
  db: Db | Tx,
): Promise<void> {
  await requireProject(user, sourceId, 'write', db);
  await requireProject(user, destinationId, 'write', db);
  if (sourceId === destinationId) throw new ApiError(400, 'INVALID_REFERENCE');
}

/** Deletion requires explicit project access and the admin flag. */
export async function requireProjectAdmin(
  user: Me,
  projectId: string,
  db: Db | Tx = getDb(),
): Promise<void> {
  await requireProject(user, projectId, 'read', db);
  requireAdmin(user);
}
