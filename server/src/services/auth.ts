import { decodeIdToken, Google } from 'arctic';
import { eq, sql } from 'drizzle-orm';
import type { AuthError } from 'shared';
import { getDb, one } from '../db/client';
import { users } from '../db/schema';
import { audit, type Tx } from '../lib/audit';
import { appOrigin, getEnv } from '../lib/env';
import { createSession } from '../lib/session';

export class LoginError extends Error {
  constructor(readonly code: AuthError) {
    super(code);
  }
}
export function googleClient() {
  const env = getEnv();
  return new Google(
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CLIENT_SECRET,
    `${appOrigin()}/api/auth/google/callback`,
  );
}
export async function exchangeIdentity(code: string, verifier: string) {
  let claims: Record<string, unknown>;
  try {
    const tokens = await googleClient().validateAuthorizationCode(code, verifier);
    claims = decodeIdToken(tokens.idToken()) as Record<string, unknown>;
  } catch {
    throw new LoginError('provider_error');
  }
  if (claims === null || typeof claims !== 'object' || Array.isArray(claims))
    throw new LoginError('invalid_token');
  if (
    typeof claims.iss !== 'string' ||
    !['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) ||
    claims.aud !== getEnv().GOOGLE_CLIENT_ID ||
    typeof claims.exp !== 'number' ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= Date.now() / 1000 ||
    typeof claims.sub !== 'string' ||
    !claims.sub ||
    typeof claims.email !== 'string' ||
    !claims.email.trim() ||
    claims.email_verified !== true
  )
    throw new LoginError('invalid_token');
  return {
    sub: claims.sub,
    email: claims.email.trim().toLowerCase(),
    name: typeof claims.name === 'string' ? claims.name : null,
    avatarUrl: typeof claims.picture === 'string' ? claims.picture : null,
  };
}
export async function login(identity: Awaited<ReturnType<typeof exchangeIdentity>>) {
  return getDb().transaction(async (tx) => {
    if (identity.email === getEnv().INITIAL_ADMIN_EMAIL) {
      // Bootstrap must stay a single conditional INSERT, never a count-then-insert.
      await tx.execute(sql`insert into users (email, is_admin, status)
        select ${identity.email}, true, 'active'
        where not exists (select 1 from users) on conflict do nothing`);
    }
    const [user] = await tx
      .select()
      .from(users)
      .where(eq(users.email, identity.email))
      .for('update');
    // Service identities authenticate with admin-issued tokens only.
    if (!user || user.identityKind === 'service') throw new LoginError('not_invited');
    if (user.status === 'disabled') throw new LoginError('disabled');
    if (user.googleSub !== null && user.googleSub !== identity.sub)
      throw new LoginError('account_mismatch');
    const [other] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.googleSub, identity.sub));
    if (other && other.id !== user.id) throw new LoginError('account_mismatch');
    const firstLogin = user.lastLoginAt === null;
    return startSession(tx, user.id, {
      googleSub: identity.sub,
      ...(firstLogin ? { name: identity.name, avatarUrl: identity.avatarUrl } : {}),
    });
  });
}
/** Shared by every login method: activates the user, stamps the login, opens a session, audits. */
export async function startSession(
  tx: Tx,
  userId: string,
  set: Partial<typeof users.$inferInsert> = {},
) {
  one(
    await tx
      .update(users)
      .set({ ...set, status: 'active', lastLoginAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, userId))
      .returning({ id: users.id }),
  );
  const token = await createSession(tx, userId);
  await audit(tx, {
    actorId: userId,
    action: 'auth.login',
    resourceType: 'user',
    resourceId: userId,
    meta: {},
  });
  return token;
}
export async function auditFailedLogin() {
  await getDb().transaction((tx) =>
    audit(tx, {
      actorId: null,
      action: 'auth.login',
      resourceType: 'user',
      resourceId: null,
      meta: {},
    }),
  );
}
