import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { getDb, getSql } from '../db/client';
import { auditLog, sessions, teamMembers, users } from '../db/schema';
import { assertEmptyDb, resetDb } from '../test/db';
import { createActor } from '../test/http';
import { holdTransaction, waitForBlocked } from '../test/locks';
import { seedTeam } from '../test/project-access';
import { replaceTeamMembers } from './teams';
import { updateUser } from './users';

const db = getDb();

beforeAll(assertEmptyDb);
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

const sqlState = (error: unknown): unknown =>
  error && typeof error === 'object'
    ? ((error as { code?: unknown }).code ?? sqlState((error as { cause?: unknown }).cause))
    : undefined;

it('serializes a user edit and a member replacement on the same user and team without a deadlock', async () => {
  const admin = await createActor({ isAdmin: true });
  const member = await createActor();
  const team = await seedTeam();
  // Holds the member's session row, so `updateUser` stops after locking the user and before the teams.
  const held = await holdTransaction(
    (sql) => sql`select id from sessions where user_id = ${member.id} for update`,
  );
  const edit = updateUser(admin.id, member.id, { disabled: true, teamIds: [team] }).then(
    () => undefined,
    (error: unknown) => error,
  );
  const replace = waitForBlocked(1).then(() =>
    replaceTeamMembers(admin.me, team, [member.id]).then(
      () => undefined,
      (error: unknown) => error,
    ),
  );
  // Both transactions now wait: the edit on the session row, the replacement on the user.
  await waitForBlocked(2);
  await held.release();
  const errors = await Promise.all([edit, replace]);
  expect(errors.map(sqlState)).toEqual([undefined, undefined]);
  expect(errors).toEqual([undefined, undefined]);
  expect((await db.select().from(users).where(eq(users.id, member.id)))[0]?.status).toBe(
    'disabled',
  );
  expect(await db.select().from(sessions).where(eq(sessions.userId, member.id))).toEqual([]);
  expect(
    (await db.select().from(teamMembers).where(eq(teamMembers.teamId, team))).map((m) => m.userId),
  ).toEqual([member.id]);
  expect(
    (await db.select().from(auditLog).where(eq(auditLog.action, 'team.members')))
      .map((row) => row.resourceType)
      .sort(),
  ).toEqual(['team', 'user']);
});

it('keeps a missing team ahead of an unknown member', async () => {
  const admin = await createActor({ isAdmin: true });
  const unknown = '00000000-0000-4000-8000-000000000000';
  await expect(replaceTeamMembers(admin.me, unknown, [unknown])).rejects.toMatchObject({
    status: 404,
  });
  await expect(replaceTeamMembers(admin.me, await seedTeam(), [unknown])).rejects.toMatchObject({
    status: 400,
    code: 'INVALID_REFERENCE',
  });
});
