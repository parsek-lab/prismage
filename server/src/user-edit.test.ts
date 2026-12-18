import { randomBytes } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from './app';
import { getDb, getSql } from './db/client';
import { apiTokens, auditLog, sessions, teamMembers, teams, users } from './db/schema';
import { verifyPassword } from './lib/password';
import { resetPasswordLoginLimits } from './services/password-login';
import { apiRequest, createActor } from './test/http';
import { assertEmptyDb, resetDb } from './test/db';

const db = getDb();
const app = createApp();

const human = (isAdmin: boolean) =>
  createActor({
    isAdmin,
    values: { name: isAdmin ? 'Admin' : 'Member', lastLoginAt: new Date() },
  });
const call = (
  path: string,
  {
    method = 'GET',
    headers = {},
    data,
  }: { method?: string; headers?: Record<string, string>; data?: unknown } = {},
) => apiRequest(app, path, { method, headers, data, csrf: method !== 'GET' });
const as = (who: { cookie: string }) => ({ Cookie: who.cookie });

beforeAll(async () => {
  await assertEmptyDb();
});
beforeEach(() => {
  vi.stubEnv('APP_URL', 'http://localhost:5174');
  vi.stubEnv('PASSWORD_LOGIN_ENABLED', 'true');
  vi.stubEnv('GOOGLE_CLIENT_ID', 'mock-client-id');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'mock-client-secret');
  vi.stubEnv('INITIAL_ADMIN_EMAIL', 'bootstrap@agent-test.invalid');
  resetPasswordLoginLimits();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

const patch = (who: { cookie: string }, id: string, data: unknown) =>
  call(`/users/${id}`, { method: 'PATCH', headers: as(who), data });
async function member(extra: Partial<typeof users.$inferInsert> = {}) {
  const [row] = await db
    .insert(users)
    .values({
      email: `${randomBytes(6).toString('hex')}@edit.invalid`,
      status: 'invited',
      ...extra,
    })
    .returning();
  return row!;
}
async function team(name: string) {
  const [row] = await db.insert(teams).values({ name }).returning();
  return row!;
}
// Every user also has a private team, which the team list of an edit never touches.
const teamsOf = async (userId: string) =>
  (
    await db
      .select({ teamId: teamMembers.teamId })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(and(eq(teamMembers.userId, userId), isNull(teams.ownerId)))
  ).map((r) => r.teamId);

describe('admin user edit', () => {
  it('clears login failures only for the user whose password changed', async () => {
    const admin = await human(true);
    const target = await member({ status: 'active', isAdmin: true });
    const other = await member({ status: 'active', isAdmin: true });
    const login = (email: string, ip: string) =>
      call('/auth/password', {
        method: 'POST',
        headers: { 'X-Forwarded-For': ip },
        data: { email, password: 'wrong-password-1' },
      });
    for (const [index, email] of [target.email, other.email].entries())
      for (let attempt = 0; attempt < 5; attempt++)
        await login(email, `10.0.${index}.${attempt + 1}`);
    expect((await login(target.email, '10.1.0.1')).status).toBe(429);
    expect((await login(other.email, '10.1.0.2')).status).toBe(429);
    expect((await patch(admin, target.id, { password: 'new-password-1' })).status).toBe(200);
    expect((await login(target.email, '10.1.0.3')).status).toBe(401);
    expect((await login(other.email, '10.1.0.4')).status).toBe(429);
  });

  it('is admin-only', async () => {
    const plain = await human(false);
    const target = await member();
    expect((await patch(plain, target.id, { name: 'X' })).status).toBe(403);
  });

  it('changes email (lowercased) until a Google sign-in, then refuses', async () => {
    const admin = await human(true);
    const target = await member();
    const ok = await patch(admin, target.id, { email: ' Fixed@Edit.INVALID ' });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { email: string }).email).toBe('fixed@edit.invalid');
    await db.update(users).set({ googleSub: 'sub-1' }).where(eq(users.id, target.id));
    expect((await patch(admin, target.id, { email: 'other@edit.invalid' })).status).toBe(409);
  });

  it('answers 409 on an email conflict', async () => {
    const admin = await human(true);
    const a = await member();
    const b = await member();
    expect((await patch(admin, b.id, { email: a.email })).status).toBe(409);
  });

  it('sets, replaces and clears teams, and rejects unknown ids', async () => {
    const admin = await human(true);
    const target = await member();
    const [t1, t2] = [await team('T1'), await team('T2')];
    expect((await patch(admin, target.id, { teamIds: [t1!.id, t2!.id] })).status).toBe(200);
    expect((await teamsOf(target.id)).sort()).toEqual([t1!.id, t2!.id].sort());
    expect((await patch(admin, target.id, { teamIds: [t2!.id] })).status).toBe(200);
    expect(await teamsOf(target.id)).toEqual([t2!.id]);
    const bad = await patch(admin, target.id, { teamIds: [t1!.id, crypto.randomUUID()] });
    expect(bad.status).toBe(400);
    expect(await teamsOf(target.id)).toEqual([t2!.id]);
    expect((await patch(admin, target.id, { teamIds: [] })).status).toBe(200);
    expect(await teamsOf(target.id)).toEqual([]);
  });

  it('keeps the private team and refuses private teams in the list', async () => {
    const admin = await human(true);
    const target = await member();
    const [own] = await db.select().from(teams).where(eq(teams.ownerId, target.id));
    const [foreign] = await db.select().from(teams).where(eq(teams.ownerId, admin.id));
    expect((await patch(admin, target.id, { teamIds: [] })).status).toBe(200);
    const members = await db.select().from(teamMembers).where(eq(teamMembers.teamId, own!.id));
    expect(members.map((row) => row.userId)).toEqual([target.id]);
    expect((await patch(admin, target.id, { teamIds: [foreign!.id] })).status).toBe(400);
    expect((await patch(admin, target.id, { teamIds: [own!.id] })).status).toBe(400);
  });

  it('sets a password that works, never returns the hash, and clears limits', async () => {
    const admin = await human(true);
    const target = await member();
    const response = await patch(admin, target.id, { password: 'new-password-1' });
    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).not.toMatch(/passwordHash|password/i);
    const [row] = await db.select().from(users).where(eq(users.id, target.id));
    expect(await verifyPassword('new-password-1', row!.passwordHash)).toBe(true);
    expect((await patch(admin, target.id, { password: 'short' })).status).toBe(400);
  });

  it('a password change ends the sessions and tokens of that account only', async () => {
    const admin = await human(true);
    const target = await human(false);
    const other = await human(false);
    const expiresAt = new Date(Date.now() + 86_400_000);
    const insertToken = async (userId: string, name: string) =>
      (
        await db
          .insert(apiTokens)
          .values({
            userId,
            name,
            tokenHash: randomBytes(32).toString('hex'),
            prefix: name,
            scope: 'read',
            expiresAt,
          })
          .returning()
      )[0]!;
    const mine = await insertToken(target.id, 'mine');
    const theirs = await insertToken(other.id, 'theirs');
    expect((await patch(admin, target.id, { password: 'new-password-1' })).status).toBe(200);
    expect((await call('/auth/me', { headers: as(target) })).status).toBe(401);
    expect((await call('/auth/me', { headers: as(other) })).status).toBe(200);
    expect((await db.select().from(sessions)).map((s) => s.userId).sort()).toEqual(
      [admin.id, other.id].sort(),
    );
    const tokens = await db.select().from(apiTokens);
    expect(tokens.find((t) => t.id === mine.id)?.revokedAt).not.toBeNull();
    expect(tokens.find((t) => t.id === theirs.id)?.revokedAt).toBeNull();
    const events = (await db.select().from(auditLog)).map((e) => [
      e.action,
      e.actorId,
      e.resourceId,
    ]);
    expect(events).toContainEqual(['auth.token_revoke', admin.id, mine.id]);
    expect(events).toContainEqual(['user.update', admin.id, target.id]);
    expect(events).not.toContainEqual(['auth.token_revoke', admin.id, theirs.id]);
  });

  it('a change without a password keeps sessions and tokens', async () => {
    const admin = await human(true);
    const target = await human(false);
    expect((await patch(admin, target.id, { name: 'Renamed' })).status).toBe(200);
    expect((await call('/auth/me', { headers: as(target) })).status).toBe(200);
  });

  it('an admin changing their own password loses their own session, like a disable would', async () => {
    const admin = await human(true);
    await human(true);
    expect((await patch(admin, admin.id, { password: 'new-password-1' })).status).toBe(200);
    expect(await db.select().from(sessions).where(eq(sessions.userId, admin.id))).toHaveLength(0);
  });

  it('keeps the admin rules', async () => {
    const admin = await human(true);
    expect((await patch(admin, admin.id, { isAdmin: false })).status).toBe(409);
  });

  it('re-enabling a never-logged-in user gives invited, otherwise active', async () => {
    const admin = await human(true);
    const invited = await member({ status: 'disabled', lastLoginAt: null });
    const seen = await member({ status: 'disabled', lastLoginAt: new Date() });
    const status = async (id: string) =>
      ((await (await patch(admin, id, { disabled: false })).json()) as { status: string }).status;
    expect(await status(invited.id)).toBe('invited');
    expect(await status(seen.id)).toBe('active');
  });
});
