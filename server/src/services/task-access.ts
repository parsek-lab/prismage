import { createHash } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  PRIVATE_TEAM_NAME,
  type AssigneeAccessError,
  type Me,
  type ProjectLevel,
  type TeamGrant,
} from 'shared';
import { canItem, deleteItemTeamsFor } from '../authz';
import { itemTeams, projects, projectTeams, tasks, teamMembers, teams, users } from '../db/schema';
import type { Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { meDto } from './users';

/**
 * The read-only-assignee gate (docs/specs/agent-task-default-access.md): before a save leaves the
 * assignee able to read but not write a task, the editor must answer Yes (raise the associated
 * teams to write) or No (save as is). Levels always come from `canItem`, never re-implemented.
 */

export type Level = 'none' | ProjectLevel;
export type Decision = 'make-editable' | 'read-only';
export type ProjectTeam = { teamId: string; level: ProjectLevel; private: boolean };
/** An ACL as stored: override flag plus rows, rows sorted by team id. */
export type Acl = { override: boolean; rows: TeamGrant[] };

const byTeam = (a: { teamId: string }, b: { teamId: string }) =>
  a.teamId < b.teamId ? -1 : a.teamId > b.teamId ? 1 : 0;
export const sortGrants = (rows: TeamGrant[]): TeamGrant[] =>
  rows.map(({ teamId, level }) => ({ teamId, level })).sort(byTeam);

/** L2: blocks project grant changes and project deletion until commit. */
export async function lockProject(tx: Tx, projectId: string): Promise<void> {
  const [row] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for('share');
  if (!row) throw new ApiError(404, 'NOT_FOUND');
}

/** L3: blocks status and team changes of this user (`updateUser` locks it for update). */
export async function lockUser(tx: Tx, id: string) {
  const [row] = await tx.select().from(users).where(eq(users.id, id)).limit(1).for('share');
  return row;
}

/**
 * The project's teams, with `lock` (L4) locking their `teams` rows in id order, which blocks
 * `replaceTeamMembers`, renames and deletes. The caller holds L2, so the set itself is stable.
 */
export async function projectTeamsFor(
  tx: Tx,
  projectId: string,
  lock: boolean,
): Promise<ProjectTeam[]> {
  const query = tx
    .select({ teamId: projectTeams.teamId, level: projectTeams.level, name: teams.name })
    .from(projectTeams)
    .innerJoin(teams, eq(teams.id, projectTeams.teamId))
    .where(eq(projectTeams.projectId, projectId))
    .orderBy(asc(projectTeams.teamId));
  const rows = lock ? await query.for('share', { of: teams }) : await query;
  return rows.map((row) => ({
    teamId: row.teamId,
    level: row.level,
    private: row.name === PRIVATE_TEAM_NAME,
  }));
}

export async function savedRows(tx: Tx, taskId: string): Promise<TeamGrant[]> {
  const rows = await tx
    .select({ teamId: itemTeams.teamId, level: itemTeams.level })
    .from(itemTeams)
    .where(and(eq(itemTeams.resourceType, 'task'), eq(itemTeams.resourceId, taskId)));
  return sortGrants(rows);
}

/**
 * Creation defaults: private teams write; a normal team writes only when the task is assigned to
 * someone other than its creator and the team already writes the project; every other team reads.
 */
export function creationDefaults(
  projectTeamRows: ProjectTeam[],
  assigneeId: string | null,
  actorId: string,
): TeamGrant[] {
  const other = assigneeId !== null && assigneeId !== actorId;
  return sortGrants(
    projectTeamRows.map(({ teamId, level, private: owned }) => ({
      teamId,
      level: owned || (other && level === 'write') ? 'write' : 'read',
    })),
  );
}

/** Yes: the same teams, all at write. */
export const raise = (teamIds: string[]): TeamGrant[] =>
  sortGrants(teamIds.map((teamId) => ({ teamId, level: 'write' })));

export async function levelOf(tx: Tx, user: Me, taskId: string): Promise<Level> {
  if (await canItem(user, 'task', taskId, 'write', tx)) return 'write';
  return (await canItem(user, 'task', taskId, 'read', tx)) ? 'read' : 'none';
}

class ProbeResult extends Error {
  constructor(readonly level: Level) {
    super('probe');
  }
}

/** The user's level as if `pending` were stored, measured inside a savepoint that is rolled back. */
export async function probeLevel(tx: Tx, taskId: string, user: Me, pending: Acl): Promise<Level> {
  try {
    await tx.transaction(async (sp) => {
      await sp.update(tasks).set({ teamOverride: pending.override }).where(eq(tasks.id, taskId));
      await deleteItemTeamsFor(sp, 'task', [taskId]);
      if (pending.rows.length)
        await sp.insert(itemTeams).values(
          pending.rows.map((row) => ({
            ...row,
            resourceType: 'task' as const,
            resourceId: taskId,
          })),
        );
      throw new ProbeResult(await levelOf(sp, user, taskId));
    });
  } catch (error) {
    if (error instanceof ProbeResult) return error.level;
    throw error;
  }
  throw new Error('Probe savepoint was not rolled back');
}

export async function isMemberOfAny(tx: Tx, userId: string, teamIds: string[]): Promise<boolean> {
  if (!teamIds.length) return false;
  const [row] = await tx
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, userId), inArray(teamMembers.teamId, teamIds)))
    .limit(1);
  return row !== undefined;
}

/** Whether Yes can give the target write, and why not; membership is the only fact needed. */
export function eligibility(
  associated: string[],
  member: boolean,
): Pick<AssigneeAccessError, 'canMakeEditable' | 'reason'> {
  if (member && associated.length) return { canMakeEditable: true };
  return {
    canMakeEditable: false,
    reason: associated.length ? 'ASSIGNEE_NOT_IN_ASSOCIATED_TEAMS' : 'NO_ASSOCIATED_TEAMS',
  };
}

export type TokenState = {
  op: 'create' | 'update';
  projectId: string;
  taskId: string | null;
  actorId: string;
  targetId: string;
  saved: (Acl & { assigneeId: string | null }) | null;
  pending: Acl;
  projectTeams: ProjectTeam[];
  editable: boolean;
};

/**
 * Stateless staleness check: SHA-256 of a fixed-order JSON array of facts the caller can already
 * see. Never add a membership list here: an unkeyed hash of one could be brute-forced.
 */
export function accessToken(state: TokenState): string {
  const pairs = (rows: { teamId: string; level: ProjectLevel }[]) =>
    [...rows].sort(byTeam).map((row) => [row.teamId, row.level]);
  const canonical = JSON.stringify([
    'v1',
    state.op,
    state.projectId,
    state.taskId,
    state.actorId,
    state.targetId,
    state.saved?.override ?? null,
    state.saved ? pairs(state.saved.rows) : [],
    state.saved?.assigneeId ?? null,
    state.pending.override,
    pairs(state.pending.rows),
    pairs(state.projectTeams),
    state.editable,
  ]);
  return `v1:${createHash('sha256').update(canonical).digest('hex')}`;
}

export type Gate = {
  gated: boolean;
  associated: string[];
  editable: boolean;
  token: string;
};

/** Evaluates the target's level on `pending` and builds the gate; the caller holds L2-L4. */
export async function evaluateGate(
  tx: Tx,
  input: {
    taskId: string;
    target: typeof users.$inferSelect;
    pending: Acl;
    /** Skip the probe: the pending ACL is the one already stored. */
    pendingIsSaved: boolean;
    /** Create and reassignment always ask on read; a teams edit asks only when write is lost. */
    needsLostWrite: boolean;
    before: Level | null;
    projectTeams: ProjectTeam[];
    token: Omit<TokenState, 'pending' | 'projectTeams' | 'editable'>;
  },
): Promise<Gate> {
  const target = meDto(input.target);
  const after = input.pendingIsSaved
    ? await levelOf(tx, target, input.taskId)
    : await probeLevel(tx, input.taskId, target, input.pending);
  const gated = after === 'read' && (!input.needsLostWrite || input.before === 'write');
  const associated = input.pending.override
    ? input.pending.rows.map((row) => row.teamId)
    : input.projectTeams.map((team) => team.teamId);
  const editable = await isMemberOfAny(tx, input.target.id, associated);
  return {
    gated,
    associated,
    editable,
    token: accessToken({
      ...input.token,
      pending: input.pending,
      projectTeams: input.projectTeams,
      editable,
    }),
  };
}

/** Applies the decision rules; returns whether Yes was accepted. Refusals throw and roll back. */
export function decide(
  gate: Gate | undefined,
  decision: Decision | undefined,
  precondition: string | undefined,
): boolean {
  if (decision === undefined) {
    if (gate?.gated)
      throw new ApiError(409, 'ASSIGNEE_READ_ONLY', {
        assigneeAccess: {
          ...eligibility(gate.associated, gate.editable),
          precondition: gate.token,
        },
      });
    return false;
  }
  if (!gate?.gated || precondition !== gate.token) throw new ApiError(409, 'ACCESS_CHANGED');
  if (decision === 'read-only') return false;
  const eligible = eligibility(gate.associated, gate.editable);
  if (!eligible.canMakeEditable)
    throw new ApiError(409, 'ASSIGNEE_READ_ONLY', {
      assigneeAccess: { ...eligible, precondition: gate.token },
    });
  return true;
}

/** Final effective-write assertion after a Yes was written. */
export async function requireTargetWrites(tx: Tx, target: Me, taskId: string): Promise<void> {
  if (!(await canItem(target, 'task', taskId, 'write', tx)))
    throw new ApiError(409, 'ACCESS_CHANGED');
}
