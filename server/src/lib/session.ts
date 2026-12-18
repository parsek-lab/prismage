import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, lt, or } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { meSchema, type Me } from 'shared';
import { requireTokenScope } from '../authz/tokens';
import { getDb } from '../db/client';
import { apiTokens, sessions, users } from '../db/schema';
import { appOrigin } from './env';
import { ApiError } from './errors';
import type { Tx } from './audit';

export type AppEnv = { Variables: { user: Me; sessionId: string; tokenId: string } };
export const SESSION_COOKIE = 'prismage_session';
export const SESSION_SECONDS = 30 * 24 * 60 * 60;
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
export function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: appOrigin().startsWith('https:'),
    sameSite: 'Lax' as const,
    path: '/',
    maxAge,
  };
}
export function clearCookie(c: Context, name: string) {
  deleteCookie(c, name, cookieOptions(0));
}
export async function createSession(tx: Tx, userId: string): Promise<string> {
  const token = randomBytes(32).toString('hex');
  await tx.insert(sessions).values({
    id: hashToken(token),
    userId,
    expiresAt: new Date(Date.now() + SESSION_SECONDS * 1000),
  });
  return token;
}
export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('tokenId')) {
    await next();
    return;
  }
  c.header('Cache-Control', 'no-store');
  const authorization = c.req.header('Authorization');
  if (authorization !== undefined) {
    const token = /^Bearer (pmg_[A-Za-z0-9_-]{43})$/i.exec(authorization)?.[1];
    if (!token) throw new ApiError(401, 'UNAUTHENTICATED');
    const db = getDb();
    const now = new Date();
    const [row] = await db
      .select({ token: apiTokens, user: users })
      .from(apiTokens)
      .innerJoin(users, eq(users.id, apiTokens.userId))
      .where(
        and(
          eq(apiTokens.tokenHash, hashToken(token)),
          isNull(apiTokens.revokedAt),
          gt(apiTokens.expiresAt, now),
          eq(users.status, 'active'),
        ),
      );
    if (!row) throw new ApiError(401, 'UNAUTHENTICATED');
    requireTokenScope(row.token.scope, c.req.method, c.req.path);
    await db
      .update(apiTokens)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(apiTokens.id, row.token.id),
          or(
            isNull(apiTokens.lastUsedAt),
            lt(apiTokens.lastUsedAt, new Date(now.getTime() - 3600_000)),
          ),
        ),
      );
    c.set(
      'user',
      meSchema.parse({
        id: row.user.id,
        email: row.user.email,
        name: row.user.name,
        avatarUrl: row.user.avatarUrl,
        isAdmin: row.user.isAdmin,
        locale: row.user.locale,
        theme: row.user.theme,
      }),
    );
    c.set('tokenId', row.token.id);
    await next();
    return;
  }
  const token = getCookie(c, SESSION_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new ApiError(401, 'UNAUTHENTICATED');
  const db = getDb();
  const now = new Date();
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.id, hashToken(token)),
        gt(sessions.expiresAt, now),
        eq(users.status, 'active'),
      ),
    );
  if (!row) {
    clearCookie(c, SESSION_COOKIE);
    throw new ApiError(401, 'UNAUTHENTICATED');
  }
  if (now.getTime() - row.session.lastSeenAt.getTime() >= 3600_000) {
    const refreshed = await db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_SECONDS * 1000) })
      .where(and(eq(sessions.id, row.session.id), eq(sessions.lastSeenAt, row.session.lastSeenAt)))
      .returning({ id: sessions.id });
    if (refreshed.length) setCookie(c, SESSION_COOKIE, token, cookieOptions(SESSION_SECONDS));
  }
  c.set(
    'user',
    meSchema.parse({
      id: row.user.id,
      email: row.user.email,
      name: row.user.name,
      avatarUrl: row.user.avatarUrl,
      isAdmin: row.user.isAdmin,
      locale: row.user.locale,
      theme: row.user.theme,
    }),
  );
  c.set('sessionId', row.session.id);
  await next();
};
export const cookieOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.header('Authorization') !== undefined) throw new ApiError(403, 'FORBIDDEN');
  await requireSession(c, next);
};
export const csrf: MiddlewareHandler = async (c, next) => {
  const bearer = c.req.header('Authorization') !== undefined;
  const cookie = getCookie(c, SESSION_COOKIE) !== undefined;
  if (bearer && cookie) throw new ApiError(400, 'AMBIGUOUS_AUTH');
  if (
    bearer &&
    (c.req.path.startsWith('/api/auth/google') ||
      /^\/api\/(tokens(?:\/|$)|users\/[^/]+\/tokens(?:\/|$))/.test(c.req.path))
  )
    throw new ApiError(403, 'FORBIDDEN');
  // Public device endpoints have no ambient authority; cookie requests retain CSRF protection.
  const publicDevice =
    c.req.method === 'POST' &&
    ['/api/cli/device', '/api/cli/token'].includes(c.req.path) &&
    !cookie;
  if (!bearer && !publicDevice && !['GET', 'HEAD'].includes(c.req.method)) {
    if (
      c.req.header('X-Requested-With') !== 'prismage' ||
      (c.req.header('Origin') !== undefined && c.req.header('Origin') !== appOrigin())
    )
      throw new ApiError(403, 'FORBIDDEN');
  }
  await next();
};
