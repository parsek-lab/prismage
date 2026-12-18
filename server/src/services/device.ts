import { randomBytes, randomInt } from 'node:crypto';
import { and, eq, gt, lte } from 'drizzle-orm';
import type { Me, TokenScope } from 'shared';
import { getDb } from '../db/client';
import { cliDeviceRequests, users } from '../db/schema';
import { audit } from '../lib/audit';
import { appOrigin } from '../lib/env';
import { ApiError } from '../lib/errors';
import { hashToken } from '../lib/session';
import { createToken } from './tokens';

const alphabet = 'BCDFGHJKLMNPQRSTVWXZ';
export async function startDevice(clientName: string) {
  const deviceCode = randomBytes(32).toString('base64url');
  const userCode = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
  const db = getDb();
  // Expired rows are dead (poll and preview treat them as unknown); this bounds the table to the
  // requests of the last 10 minutes.
  await db.delete(cliDeviceRequests).where(lte(cliDeviceRequests.expiresAt, new Date()));
  await db.insert(cliDeviceRequests).values({
    deviceCodeHash: hashToken(deviceCode),
    userCode,
    clientName,
    expiresAt: new Date(Date.now() + 600_000),
  });
  const displayCode = `${userCode.slice(0, 4)}-${userCode.slice(4)}`;
  const verificationUri = `${appOrigin()}/cli/activate`;
  return {
    deviceCode,
    userCode: displayCode,
    verificationUri,
    verificationUriComplete: `${verificationUri}?code=${displayCode}`,
    interval: 5 as const,
    expiresIn: 600 as const,
  };
}
export async function previewDevice(userCode: string) {
  const [row] = await getDb()
    .select()
    .from(cliDeviceRequests)
    .where(
      and(
        eq(cliDeviceRequests.userCode, userCode),
        eq(cliDeviceRequests.status, 'pending'),
        gt(cliDeviceRequests.expiresAt, new Date()),
      ),
    );
  if (!row) throw new ApiError(400, 'expired_token');
  return {
    clientName: row.clientName,
    createdAt: row.createdAt.toISOString(),
    scope: row.scope,
    expiresInDays: row.expiresInDays,
  };
}
export async function decideDevice(
  actor: Me,
  userCode: string,
  approval?: { scope: TokenScope; expiresInDays: number },
) {
  await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(cliDeviceRequests)
      .where(
        and(
          eq(cliDeviceRequests.userCode, userCode),
          eq(cliDeviceRequests.status, 'pending'),
          gt(cliDeviceRequests.expiresAt, new Date()),
        ),
      )
      .for('update');
    if (!row || row.expiresAt <= new Date()) throw new ApiError(400, 'expired_token');
    const [user] = await tx.select().from(users).where(eq(users.id, actor.id)).for('update');
    if (!user || user.status !== 'active' || user.identityKind !== 'person')
      throw new ApiError(401, 'UNAUTHENTICATED');
    await tx
      .update(cliDeviceRequests)
      .set({
        status: approval ? 'approved' : 'denied',
        userId: actor.id,
        ...(approval ? { scope: approval.scope, expiresInDays: approval.expiresInDays } : {}),
      })
      .where(eq(cliDeviceRequests.id, row.id));
    if (approval)
      await audit(tx, {
        actorId: actor.id,
        action: 'auth.device_approve',
        resourceType: 'cli_device_request',
        resourceId: row.id,
        meta: {
          scope: approval.scope,
          expiresAt: new Date(Date.now() + approval.expiresInDays * 86_400_000).toISOString(),
        },
      });
  });
}
export async function pollDevice(deviceCode: string) {
  // Return errors after committing the poll timestamp; throwing inside would roll it back.
  const result = await getDb().transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .select()
      .from(cliDeviceRequests)
      .where(eq(cliDeviceRequests.deviceCodeHash, hashToken(deviceCode)))
      .for('update');
    if (!row || row.expiresAt <= now || row.status === 'consumed')
      return { error: 'expired_token' as const };
    await tx
      .update(cliDeviceRequests)
      .set({ lastPolledAt: now })
      .where(eq(cliDeviceRequests.id, row.id));
    if (row.lastPolledAt && now.getTime() - row.lastPolledAt.getTime() < 5000)
      return { error: 'slow_down' as const };
    if (row.status === 'denied') return { error: 'access_denied' as const };
    if (row.status === 'pending') return { error: 'authorization_pending' as const };
    const [user] = row.userId
      ? await tx.select().from(users).where(eq(users.id, row.userId)).for('update')
      : [];
    if (!user || user.status !== 'active' || user.identityKind !== 'person')
      return { error: 'access_denied' as const };
    const token = await createToken(tx, user.id, {
      name: `CLI on ${row.clientName}`,
      scope: row.scope,
      expiresInDays: row.expiresInDays,
    });
    await tx
      .update(cliDeviceRequests)
      .set({ status: 'consumed' })
      .where(eq(cliDeviceRequests.id, row.id));
    return {
      token: token.token,
      expiresAt: token.expiresAt,
      scope: token.scope,
      user: { email: user.email, name: user.name },
    };
  });
  if ('error' in result && result.error) throw new ApiError(400, result.error);
  return result;
}
