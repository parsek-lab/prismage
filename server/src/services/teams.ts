import { and, asc, eq, exists, inArray, isNull, notInArray, or } from 'drizzle-orm';
import {
  adminTeamSchema,
  adminTeamsSchema,
  teamsSchema,
  type ItemResourceType,
  type ItemTeamsInput,
  type Me,
  type TeamGrant,
} from 'shared';
import { deleteItemTeamsFor, validateItemTeams } from '../authz';
import { getDb, one } from '../db/client';
import { itemTeams, projectTeams, teamMembers, teams, users } from '../db/schema';
import { audit, type Db, type Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { conflict } from '../lib/validation';
import { publicUserDto } from './users';

type TeamRow = typeof teams.$inferSelect;

export async function listTeams(actor: Me, mine: boolean) {
  // shortcut: no pagination, add it if any list nears 200
  const items = await getDb()
    .select({ id: teams.id, name: teams.name, ownerName: users.name })
    .from(teams)
    // Only the caller's own private team can reach this projection, so this cannot leak a name.
    .leftJoin(users, eq(users.id, teams.ownerId))
    .where(
      and(
        // Pickers never show another user's private team.
        or(isNull(teams.ownerId), eq(teams.ownerId, actor.id)),
        mine
          ? exists(
              getDb()
                .select({ id: teamMembers.userId })
                .from(teamMembers)
                .where(and(eq(teamMembers.teamId, teams.id), eq(teamMembers.userId, actor.id))),
            )
          : undefined,
      ),
    )
    .orderBy(asc(teams.name))
    .limit(200);
  return teamsSchema.parse({
    items: items.map((item) => ({
      id: item.id,
      name: item.name,
      // A blank profile name is treated like a missing one, never replaced by the email.
      ownerName: item.ownerName?.trim() || null,
    })),
  });
}

async function adminTeams(rows: TeamRow[], db: Db | Tx) {
  const ids = rows.map((row) => row.id);
  const members = ids.length
    ? await db
        .select({ teamId: teamMembers.teamId, user: users })
        .from(teamMembers)
        .innerJoin(users, eq(users.id, teamMembers.userId))
        .where(inArray(teamMembers.teamId, ids))
        .orderBy(asc(users.name), asc(users.email))
    : [];
  return rows.map((row) =>
    adminTeamSchema.parse({
      id: row.id,
      name: row.name,
      // A private team's only member is its owner, so the owner is found among the members.
      owner: row.ownerId
        ? (members
            .filter((member) => member.teamId === row.id && member.user.id === row.ownerId)
            .map((member) => publicUserDto(member.user))[0] ?? null)
        : null,
      // Display only, and null when the owner has no profile name: no email or id fallback.
      ownerName: row.ownerId
        ? members
            .find((member) => member.teamId === row.id && member.user.id === row.ownerId)
            ?.user.name?.trim() || null
        : null,
      createdAt: row.createdAt.toISOString(),
      members: members
        .filter((member) => member.teamId === row.id)
        .map((member) => publicUserDto(member.user)),
    }),
  );
}

async function adminTeam(row: TeamRow, db: Db | Tx) {
  const team = one(await adminTeams([row], db));
  return team;
}

export async function listAdminTeams() {
  const db = getDb();
  // shortcut: no pagination, add it if any list nears 200
  const rows = await db.select().from(teams).orderBy(asc(teams.name)).limit(200);
  return adminTeamsSchema.parse({ items: await adminTeams(rows, db) });
}

export async function createTeam(actor: Me, name: string) {
  return conflict(() =>
    getDb().transaction(async (tx) => {
      const row = one(await tx.insert(teams).values({ name }).returning());
      await audit(tx, {
        actorId: actor.id,
        action: 'team.create',
        resourceType: 'team',
        resourceId: row.id,
        meta: { fields: ['name'] },
      });
      return adminTeam(row, tx);
    }),
  );
}

async function lockTeam(tx: Tx, id: string) {
  const [row] = await tx.select().from(teams).where(eq(teams.id, id)).for('update');
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  return row;
}

/** A private team is fixed: it keeps its name, its owner as only member, and cannot be deleted. */
async function lockNormalTeam(tx: Tx, id: string) {
  const row = await lockTeam(tx, id);
  if (row.ownerId !== null) throw new ApiError(403, 'FORBIDDEN');
  return row;
}

export async function renameTeam(actor: Me, id: string, name: string) {
  return conflict(() =>
    getDb().transaction(async (tx) => {
      await lockNormalTeam(tx, id);
      const row = one(await tx.update(teams).set({ name }).where(eq(teams.id, id)).returning());
      await audit(tx, {
        actorId: actor.id,
        action: 'team.update',
        resourceType: 'team',
        resourceId: id,
        meta: { fields: ['name'] },
      });
      return adminTeam(row, tx);
    }),
  );
}

export async function deleteTeam(actor: Me, id: string) {
  await getDb().transaction(async (tx) => {
    await lockNormalTeam(tx, id);
    const [used] = await tx
      .select({ id: projectTeams.projectId })
      .from(projectTeams)
      .where(eq(projectTeams.teamId, id))
      .limit(1);
    if (used) throw new ApiError(409, 'CONFLICT');
    await tx.delete(teams).where(eq(teams.id, id));
    await audit(tx, {
      actorId: actor.id,
      action: 'team.delete',
      resourceType: 'team',
      resourceId: id,
      meta: {},
    });
  });
}

/** Any existing account may belong to a team: disabled users are stopped at sign-in. */
export async function replaceTeamMembers(actor: Me, id: string, userIds: string[]) {
  return getDb().transaction(async (tx) => {
    // Lock order is users, then teams, as `updateUser` does; the opposite order can deadlock.
    const rows = userIds.length
      ? await tx
          .select({ id: users.id })
          .from(users)
          .where(inArray(users.id, userIds))
          .orderBy(asc(users.id))
          .for('share')
      : [];
    // Read after the user locks, so the team checks below still decide before the references do.
    const team = await lockNormalTeam(tx, id);
    if (rows.length !== userIds.length) throw new ApiError(400, 'INVALID_REFERENCE');
    await tx.delete(teamMembers).where(eq(teamMembers.teamId, id));
    if (userIds.length)
      await tx.insert(teamMembers).values(userIds.map((userId) => ({ teamId: id, userId })));
    await audit(tx, {
      actorId: actor.id,
      action: 'team.members',
      resourceType: 'team',
      resourceId: id,
      meta: { ids: userIds },
    });
    return adminTeam(team, tx);
  });
}

/** Sets one user's normal teams; the caller holds the transaction and has locked the user. */
export async function setUserTeams(tx: Tx, actorId: string, userId: string, teamIds: string[]) {
  const ids = [...new Set(teamIds)];
  const rows = ids.length
    ? await tx
        .select({ id: teams.id, ownerId: teams.ownerId })
        .from(teams)
        .where(inArray(teams.id, ids))
        .orderBy(asc(teams.id))
        .for('share')
    : [];
  if (rows.length !== ids.length || rows.some((row) => row.ownerId !== null))
    throw new ApiError(400, 'INVALID_REFERENCE');
  // The user's own private team is not part of this list and stays.
  await tx
    .delete(teamMembers)
    .where(
      and(
        eq(teamMembers.userId, userId),
        notInArray(
          teamMembers.teamId,
          tx.select({ id: teams.id }).from(teams).where(eq(teams.ownerId, userId)),
        ),
      ),
    );
  if (ids.length) await tx.insert(teamMembers).values(ids.map((teamId) => ({ teamId, userId })));
  await audit(tx, {
    actorId,
    action: 'team.members',
    resourceType: 'user',
    resourceId: userId,
    meta: { ids },
  });
}

/** Override grants per item, for the DTOs. */
export async function itemTeamGrants(
  resourceType: ItemResourceType,
  ids: string[],
  db: Db | Tx,
): Promise<Map<string, TeamGrant[]>> {
  const grants = new Map<string, TeamGrant[]>();
  if (!ids.length) return grants;
  const rows = await db
    .select()
    .from(itemTeams)
    .where(and(eq(itemTeams.resourceType, resourceType), inArray(itemTeams.resourceId, ids)))
    .orderBy(asc(itemTeams.teamId));
  for (const { resourceId, teamId, level } of rows)
    grants.set(resourceId, [...(grants.get(resourceId) ?? []), { teamId, level }]);
  return grants;
}

/** The caller has locked the item, checked item `write` and updated `team_override`. */
export async function replaceItemTeams(
  tx: Tx,
  actor: Me,
  resourceType: ItemResourceType,
  id: string,
  projectId: string,
  input: ItemTeamsInput,
): Promise<void> {
  const grants = await validateItemTeams(tx, projectId, input ?? []);
  await deleteItemTeamsFor(tx, resourceType, [id]);
  if (grants.length)
    await tx
      .insert(itemTeams)
      .values(grants.map((grant) => ({ ...grant, resourceType, resourceId: id })));
  await audit(tx, {
    actorId: actor.id,
    action: 'item.teams',
    resourceType,
    resourceId: id,
    meta: { ids: grants.map((grant) => grant.teamId) },
  });
}
