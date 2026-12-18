import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  PRIVATE_TEAM_NAME,
  type Me,
  type ProjectLevel,
  type TeamGrant,
  type TeamGrantInput,
} from 'shared';
import { projects, projectTeams, teamMembers, teams } from '../db/schema';
import type { Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';

const withLevels = (input: TeamGrantInput[]): TeamGrant[] =>
  input.map(({ teamId, level }) => ({ teamId, level: level ?? ('write' satisfies ProjectLevel) }));

/** A private team has a single member, so it is always editable: `read` is rejected. */
function rejectPrivateRead(input: TeamGrantInput[], privateIds: Set<string>) {
  if (input.some((grant) => grant.level === 'read' && privateIds.has(grant.teamId)))
    throw new ApiError(400, 'PRIVATE_TEAM_LEVEL');
}

/**
 * Any normal team can be given a project. Only its owner can pick a private team, but one already
 * on the project (`projectId`) may stay, so editing a project never drops a colleague's team.
 */
export async function validateProjectTeams(
  tx: Tx,
  actor: Me,
  input: TeamGrantInput[],
  projectId?: string,
): Promise<TeamGrant[]> {
  const ids = input.map((team) => team.teamId);
  const rows = await tx
    .select({ id: teams.id, ownerId: teams.ownerId, name: teams.name })
    .from(teams)
    .where(inArray(teams.id, ids))
    .orderBy(asc(teams.id))
    .for('share');
  if (rows.length !== ids.length) throw new ApiError(400, 'INVALID_REFERENCE');
  const foreign = rows.filter((row) => row.ownerId !== null && row.ownerId !== actor.id);
  if (foreign.length) {
    const kept = projectId
      ? await tx
          .select({ teamId: projectTeams.teamId })
          .from(projectTeams)
          .where(eq(projectTeams.projectId, projectId))
      : [];
    if (foreign.some((row) => !kept.some((team) => team.teamId === row.id)))
      throw new ApiError(400, 'INVALID_REFERENCE');
  }
  rejectPrivateRead(
    input,
    new Set(rows.filter((row) => row.name === PRIVATE_TEAM_NAME).map((row) => row.id)),
  );
  return withLevels(input);
}

/** Creators may pick any teams but must keep one of their own; omitting the list selects all of theirs. */
export async function initialProjectTeams(
  tx: Tx,
  actor: Me,
  input?: TeamGrantInput[],
): Promise<TeamGrant[]> {
  const mine = await tx
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(eq(teamMembers.userId, actor.id));
  if (!mine.length) throw new ApiError(403, 'FORBIDDEN');
  const own = new Set(mine.map((team) => team.teamId));
  if (!input) return withLevels(mine);
  if (!input.some((team) => own.has(team.teamId))) throw new ApiError(400, 'INVALID_REFERENCE');
  return validateProjectTeams(tx, actor, input);
}

/** Locks the project against team removal, which also clears overrides. */
export async function validateItemTeams(
  tx: Tx,
  projectId: string,
  input: TeamGrantInput[],
): Promise<TeamGrant[]> {
  const [project] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for('share');
  if (!project) throw new ApiError(404, 'NOT_FOUND');
  if (!input.length) return [];
  const rows = await tx
    .select({ teamId: projectTeams.teamId, name: teams.name })
    .from(projectTeams)
    .innerJoin(teams, eq(teams.id, projectTeams.teamId))
    .where(
      and(
        eq(projectTeams.projectId, projectId),
        inArray(
          projectTeams.teamId,
          input.map((team) => team.teamId),
        ),
      ),
    );
  if (rows.length !== input.length) throw new ApiError(400, 'INVALID_REFERENCE');
  rejectPrivateRead(
    input,
    new Set(rows.filter((row) => row.name === PRIVATE_TEAM_NAME).map((row) => row.teamId)),
  );
  return withLevels(input);
}
