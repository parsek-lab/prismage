import { and, eq, ne, sql } from 'drizzle-orm';
import type { Me } from 'shared';
import { teamMembers, teams, users } from '../db/schema';
import { ApiError } from '../lib/errors';

export function requireAdmin(user: Me): void {
  if (!user.isAdmin) throw new ApiError(403, 'FORBIDDEN');
}
export function userListFilter(user: Me) {
  return user.isAdmin ? sql`true` : eq(users.status, 'active');
}

/** Active users, other than the actor, who share a team with the actor; private teams never count. */
export function mentionableFilter(actorId: string) {
  return and(
    eq(users.status, 'active'),
    ne(users.id, actorId),
    sql`exists (select 1 from ${teamMembers} theirs
      join ${teamMembers} mine on mine.team_id = theirs.team_id and mine.user_id = ${actorId}
      join ${teams} on ${teams.id} = theirs.team_id and ${teams.ownerId} is null
      where theirs.user_id = ${users.id})`,
  );
}
