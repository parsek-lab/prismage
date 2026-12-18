import { randomBytes } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { apiTokenSchema, type TokenScope } from 'shared';
import { getDb, one } from '../db/client';
import { apiTokens, users } from '../db/schema';
import { audit, type Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { hashToken } from '../lib/session';

export function tokenDto(row: typeof apiTokens.$inferSelect) {
  return apiTokenSchema.parse({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scope: row.scope,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  });
}
export async function createToken(
  tx: Tx,
  userId: string,
  input: { name: string; scope: TokenScope; expiresInDays: number },
  actorId = userId,
) {
  // Serialize token issuance with admin-flag changes and disables.
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
  if (!user || user.status !== 'active') throw new ApiError(401, 'UNAUTHENTICATED');
  const token = `pmg_${randomBytes(32).toString('base64url')}`;
  const row = one(
    await tx
      .insert(apiTokens)
      .values({
        userId,
        name: input.name,
        scope: input.scope,
        tokenHash: hashToken(token),
        prefix: token.slice(4, 12),
        expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000),
      })
      .returning(),
  );
  await audit(tx, {
    actorId,
    action: 'auth.token_create',
    resourceType: 'api_token',
    resourceId: row.id,
    meta: {
      tokenId: row.id,
      scope: row.scope,
      expiresAt: row.expiresAt.toISOString(),
      // Admin-issued tokens record the owner's id (ids only, never the token).
      ...(actorId === userId ? {} : { ids: [userId] }),
    },
  });
  return { ...tokenDto(row), token };
}
export async function listTokens(userId: string) {
  const [owner] = await getDb().select({ id: users.id }).from(users).where(eq(users.id, userId));
  if (!owner) throw new ApiError(404, 'NOT_FOUND');
  // shortcut: no pagination, add it if any list nears 200
  const rows = await getDb()
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(asc(apiTokens.name), asc(apiTokens.createdAt))
    .limit(200);
  return { items: rows.map(tokenDto) };
}
export async function revokeToken(actorId: string, userId: string, id: string) {
  await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(apiTokens)
      .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId)))
      .for('update');
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    if (row.revokedAt) return;
    await tx.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, id));
    await audit(tx, {
      actorId,
      action: 'auth.token_revoke',
      resourceType: 'api_token',
      resourceId: id,
      meta: { tokenId: id, scope: row.scope, expiresAt: row.expiresAt.toISOString() },
    });
  });
}
export async function revokeUserTokens(tx: Tx, actorId: string | null, userId: string) {
  const rows = await tx
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
    .returning();
  for (const row of rows)
    await audit(tx, {
      actorId,
      action: 'auth.token_revoke',
      resourceType: 'api_token',
      resourceId: row.id,
      meta: { tokenId: row.id, scope: row.scope, expiresAt: row.expiresAt.toISOString() },
    });
}
