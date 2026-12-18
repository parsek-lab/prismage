import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { ProjectLevel } from 'shared';
import { getDb } from '../db/client';
import { projectTeams, teamMembers, teams } from '../db/schema';

type Person = { id: string; level?: ProjectLevel };

export async function seedTeam(people: { id: string }[] = []): Promise<string> {
  const [team] = await getDb()
    .insert(teams)
    .values({ name: `fixture-${randomUUID()}` })
    .returning();
  if (!team) throw new Error('Missing fixture team');
  if (people.length)
    await getDb()
      .insert(teamMembers)
      .values(people.map((person) => ({ teamId: team.id, userId: person.id })));
  return team.id;
}

/** One team per person, so revoking one fixture never touches another. */
export async function seedProjectAccess(projectId: string, people: Person[]) {
  for (const person of people)
    await getDb()
      .insert(projectTeams)
      .values({
        projectId,
        teamId: await seedTeam([person]),
        level: person.level ?? 'write',
      });
}

export async function revokeProjectAccess(projectId: string, userId: string) {
  const db = getDb();
  await db
    .delete(projectTeams)
    .where(
      and(
        eq(projectTeams.projectId, projectId),
        inArray(
          projectTeams.teamId,
          db
            .select({ id: teamMembers.teamId })
            .from(teamMembers)
            .where(eq(teamMembers.userId, userId)),
        ),
      ),
    );
}
