import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  defaultPushPreferences,
  DEFAULT_PUSH_TYPES,
  PUSH_DEVICE_INVENTORY_LIMIT,
  PUSH_REVISION_MAXIMUM,
  PUSH_TYPES,
  type PushDevice,
  type PushPreferencePatch,
  type PushPreferences,
  type PushRegistration,
  type PushRegistrationResult,
} from 'shared';
import { getDb, one } from '../db/client';
import {
  notificationPreferences as preferences,
  notificationTypePreferences as types,
  notifications,
  pushDeliveries as deliveries,
  pushSubscriptions as subscriptions,
  sessions,
  users,
} from '../db/schema';
import type { Db, Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import {
  canonicalPushEndpoint,
  pushCapability,
  pushOrigin,
  readPushConfig,
  validP256Point,
} from '../lib/push-config';
import { conflict } from '../lib/validation';

const DAY = 86_400_000;
const failConflict = (): never => {
  throw new ApiError(409, 'CONFLICT');
};
const nextRevision = (revision: number) => Math.min(revision + 1, PUSH_REVISION_MAXIMUM);

/** Read-only: absent storage means approved defaults, never implicit consent. */
export async function pushPreferences(
  userId: string,
  db: Db | Tx = getDb(),
): Promise<PushPreferences> {
  // One statement keeps revision, master and type switches on the same committed snapshot.
  const rows = await db
    .select({ account: preferences, type: types })
    .from(preferences)
    .leftJoin(types, eq(types.userId, preferences.userId))
    .where(eq(preferences.userId, userId));
  const account = rows[0]?.account;
  if (!account) return defaultPushPreferences();
  // A missing stored type (including future types) is ineligible, not default-on.
  const enabled = Object.fromEntries(
    PUSH_TYPES.map((type) => [
      type,
      rows.some((row) => row.type?.type === type && row.type.enabled),
    ]),
  ) as PushPreferences['types'];
  return { pushEnabled: account.pushEnabled, types: enabled, revision: account.revision };
}

/** Account lock is always before subscription locks. Caller must hold user lock for enrollment. */
export async function ensurePreferences(tx: Tx, userId: string) {
  const inserted = await tx
    .insert(preferences)
    .values({ userId })
    .onConflictDoNothing()
    .returning();
  const account = one(
    await tx.select().from(preferences).where(eq(preferences.userId, userId)).for('update'),
  );
  if (inserted.length) {
    await tx.insert(types).values(
      PUSH_TYPES.map((type) => ({
        userId,
        type,
        enabled: DEFAULT_PUSH_TYPES[type],
        enabledSince: DEFAULT_PUSH_TYPES[type] ? sql`clock_timestamp()` : null,
      })),
    );
  }
  return account;
}

/** Eager cancellation plus generation checks (W3) protect late enqueues and stale acknowledgements. */
export async function cancelPushWork(
  tx: Tx,
  userId: string,
  outcome: 'disabled' | 'revoked',
  filter?: SQL,
) {
  await tx
    .update(deliveries)
    .set({
      state: 'cancelled',
      outcome,
      leaseToken: null,
      leaseUntil: null,
      finishedAt: sql`clock_timestamp()`,
    })
    .where(
      and(eq(deliveries.userId, userId), inArray(deliveries.state, ['pending', 'leased']), filter),
    );
}

export async function patchPushPreferences(
  userId: string,
  input: PushPreferencePatch,
): Promise<PushPreferences> {
  return getDb().transaction(async (tx) => {
    const account = await ensurePreferences(tx, userId);
    if (account.revision !== input.revision) failConflict();
    const old = await pushPreferences(userId, tx);
    const masterChanged = input.pushEnabled !== undefined && input.pushEnabled !== old.pushEnabled;
    const changedTypes = PUSH_TYPES.filter(
      (type) => input.types?.[type] !== undefined && input.types[type] !== old.types[type],
    );
    if (!masterChanged && !changedTypes.length) return old;
    const newConsent =
      (masterChanged && input.pushEnabled) || changedTypes.some((type) => input.types![type]);
    if (newConsent && account.revision === PUSH_REVISION_MAXIMUM) failConflict();
    if (masterChanged && input.pushEnabled && !(await pushCapability(tx)).ready)
      throw new ApiError(503, 'PUSH_UNAVAILABLE');
    await tx
      .update(preferences)
      .set({
        ...(masterChanged
          ? {
              pushEnabled: input.pushEnabled!,
              enabledSince: input.pushEnabled ? sql`clock_timestamp()` : null,
              generation: randomUUID(),
            }
          : {}),
        revision: nextRevision(account.revision),
        updatedAt: sql`clock_timestamp()`,
      })
      .where(eq(preferences.userId, userId));
    for (const type of changedTypes) {
      const enabled = input.types![type]!;
      await tx
        .insert(types)
        .values({
          userId,
          type,
          enabled,
          enabledSince: enabled ? sql`clock_timestamp()` : null,
          generation: randomUUID(),
        })
        .onConflictDoUpdate({
          target: [types.userId, types.type],
          set: {
            enabled,
            enabledSince: enabled ? sql`clock_timestamp()` : null,
            generation: randomUUID(),
          },
        });
      if (!enabled)
        await cancelPushWork(
          tx,
          userId,
          'disabled',
          sql`${deliveries.notificationId} in (select ${notifications.id} from ${notifications} where ${notifications.userId} = ${userId} and ${notifications.type} = ${type})`,
        );
    }
    if (masterChanged && !input.pushEnabled) await cancelPushWork(tx, userId, 'disabled');
    return pushPreferences(userId, tx);
  });
}

type SubscriptionRow = typeof subscriptions.$inferSelect;
function deviceDto(
  row: SubscriptionRow,
  sessionId: string,
  live: boolean,
  now = new Date(),
): PushDevice {
  return {
    id: row.id,
    label: row.label,
    currentSession: row.sessionId === sessionId,
    state: row.revokedAt ? 'revoked' : row.expiresAt <= now || !live ? 'expired' : 'active',
    createdAt: row.createdAt.toISOString(),
    lastConfirmedAt: row.lastConfirmedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

export async function listPushDevices(userId: string, sessionId: string) {
  const origin = pushOrigin();
  const now = new Date();
  const live = sql<boolean>`(${sessions.id} is not null and ${sessions.userId} = ${subscriptions.userId} and ${sessions.expiresAt} > ${now.toISOString()}::timestamptz)`;
  const rows = await getDb()
    .select({ device: subscriptions, live })
    .from(subscriptions)
    .leftJoin(sessions, eq(sessions.id, subscriptions.sessionId))
    .where(and(eq(subscriptions.userId, userId), eq(subscriptions.origin, origin)))
    .orderBy(
      sql`case when ${subscriptions.revokedAt} is null and ${subscriptions.expiresAt} > ${now.toISOString()}::timestamptz and ${live} then 0 else 1 end`,
      desc(subscriptions.createdAt),
      asc(subscriptions.id),
    )
    .limit(PUSH_DEVICE_INVENTORY_LIMIT);
  return { items: rows.map(({ device, live }) => deviceDto(device, sessionId, live, now)) };
}

/** Cookie-only route passes server-derived identity/session. No implicit master enable. */
export async function registerPushDevice(
  userId: string,
  sessionId: string,
  input: PushRegistration,
): Promise<PushRegistrationResult> {
  const config = readPushConfig();
  if (!config) throw new ApiError(503, 'PUSH_UNAVAILABLE');
  const endpoint = canonicalPushEndpoint(input.subscription.endpoint, config);
  if (!validP256Point(input.subscription.keys.p256dh)) throw new ApiError(400, 'VALIDATION_ERROR');
  const endpointHash = createHash('sha256').update(endpoint).digest('hex');
  try {
    return await conflict(() =>
      getDb().transaction(async (tx) => {
        // Match admin lifecycle order: users -> account -> subscription -> session.
        const [user] = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, userId), eq(users.status, 'active')))
          .for('share');
        if (!user) throw new ApiError(401, 'UNAUTHENTICATED');
        const account = await ensurePreferences(tx, userId);
        if (account.revision !== input.revision || input.keyId !== config.keyId) failConflict();
        const [existing] = await tx
          .select()
          .from(subscriptions)
          .where(eq(subscriptions.endpointHash, endpointHash))
          .for('update');
        // Global uniqueness is never authority to transfer an endpoint across users OR origins.
        if (existing && (existing.userId !== userId || existing.origin !== config.origin))
          failConflict();
        const [session] = await tx
          .select()
          .from(sessions)
          .where(
            and(
              eq(sessions.id, sessionId),
              eq(sessions.userId, userId),
              gt(sessions.expiresAt, sql`clock_timestamp()`),
            ),
          )
          .for('key share');
        if (!session) throw new ApiError(401, 'UNAUTHENTICATED');
        if (!(await pushCapability(tx)).ready) throw new ApiError(503, 'PUSH_UNAVAILABLE');
        const { now } = one(
          await tx
            .select({ now: sql<string>`clock_timestamp()` })
            .from(preferences)
            .where(eq(preferences.userId, userId)),
        );
        const time = new Date(now);
        const expiration = input.subscription.expirationTime;
        if (expiration !== null && expiration <= time.getTime())
          throw new ApiError(400, 'VALIDATION_ERROR');
        const expiresAt = new Date(Math.min(expiration ?? Infinity, time.getTime() + 30 * DAY));
        const sameTuple =
          existing &&
          !existing.revokedAt &&
          existing.expiresAt > time &&
          existing.sessionId === sessionId &&
          existing.keyId === input.keyId &&
          existing.endpoint === endpoint &&
          existing.p256dh === input.subscription.keys.p256dh &&
          existing.auth === input.subscription.keys.auth;
        if (input.intent === 'confirm' && (!sameTuple || existing!.bindingId !== input.bindingId))
          failConflict();
        if (input.intent === 'enable' && account.revision === PUSH_REVISION_MAXIMUM) failConflict();
        if (sameTuple) {
          const row = one(
            await tx
              .update(subscriptions)
              .set({ lastConfirmedAt: time, expiresAt, label: input.label })
              .where(eq(subscriptions.id, existing!.id))
              .returning(),
          );
          return {
            device: deviceDto(row, sessionId, true, time),
            bindingId: row.bindingId,
            preferencesRevision: account.revision,
          };
        }
        // Count only this origin's live session-bound devices; never operate on another instance's rows.
        const counts = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(subscriptions)
          .innerJoin(
            sessions,
            and(
              eq(sessions.id, subscriptions.sessionId),
              eq(sessions.userId, subscriptions.userId),
              gt(sessions.expiresAt, time),
            ),
          )
          .where(
            and(
              eq(subscriptions.userId, userId),
              eq(subscriptions.origin, config.origin),
              isNull(subscriptions.revokedAt),
              gt(subscriptions.expiresAt, time),
            ),
          );
        const existingCounted =
          existing &&
          !existing.revokedAt &&
          existing.expiresAt > time &&
          (
            await tx
              .select({ id: sessions.id })
              .from(sessions)
              .where(
                and(
                  eq(sessions.id, existing.sessionId ?? ''),
                  eq(sessions.userId, userId),
                  gt(sessions.expiresAt, time),
                ),
              )
          ).length > 0;
        if (one(counts).total >= 10 && !existingCounted) failConflict();
        if (existing)
          await cancelPushWork(tx, userId, 'revoked', eq(deliveries.subscriptionId, existing.id));
        const values = {
          userId,
          origin: config.origin,
          sessionId,
          endpointHash,
          endpoint,
          p256dh: input.subscription.keys.p256dh,
          auth: input.subscription.keys.auth,
          keyId: input.keyId,
          bindingId: randomUUID(),
          label: input.label,
          enabledSince: time,
          lastConfirmedAt: time,
          expiresAt,
          revokedAt: null,
        };
        const row = existing
          ? one(
              await tx
                .update(subscriptions)
                .set(values)
                .where(eq(subscriptions.id, existing.id))
                .returning(),
            )
          : one(await tx.insert(subscriptions).values(values).returning());
        const revision = nextRevision(account.revision);
        await tx
          .update(preferences)
          .set({ revision, updatedAt: time })
          .where(eq(preferences.userId, userId));
        return {
          device: deviceDto(row, sessionId, true, time),
          bindingId: row.bindingId,
          preferencesRevision: revision,
        };
      }),
    );
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // Drizzle errors may include credential-bearing SQL parameters. Drop the raw error/cause.
    throw new ApiError(500, 'INTERNAL_ERROR', { message: 'Push enrollment storage failed' });
  }
}

async function revokeLocked(tx: Tx, userId: string, filter?: SQL) {
  const rows = await tx
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.userId, userId), filter))
    .orderBy(asc(subscriptions.id))
    .for('update');
  const active = rows.filter((row) => !row.revokedAt);
  for (const row of active)
    await tx
      .update(subscriptions)
      .set({ revokedAt: sql`clock_timestamp()`, bindingId: randomUUID() })
      .where(eq(subscriptions.id, row.id));
  if (rows.length)
    await cancelPushWork(
      tx,
      userId,
      'revoked',
      inArray(
        deliveries.subscriptionId,
        rows.map((row) => row.id),
      ),
    );
  return active.length > 0;
}

/** Account-wide across origins. Lifecycle caller deletes sessions AFTER this, in the same tx. */
export async function revokePush(tx: Tx, userId: string, sessionId?: string): Promise<void> {
  // Materialize/lock even with no bindings: revoke-all must invalidate an in-flight first Enable.
  const account = await ensurePreferences(tx, userId);
  await revokeLocked(tx, userId, sessionId ? eq(subscriptions.sessionId, sessionId) : undefined);
  if (!sessionId) await cancelPushWork(tx, userId, 'revoked');
  await tx
    .update(preferences)
    .set({ revision: nextRevision(account.revision), updatedAt: sql`clock_timestamp()` })
    .where(eq(preferences.userId, userId));
}

/** Every binding but the given session's, e.g. after a password change made from that session. */
export async function revokeOtherPush(tx: Tx, userId: string, keepSessionId: string) {
  const account = await ensurePreferences(tx, userId);
  await revokeLocked(
    tx,
    userId,
    or(isNull(subscriptions.sessionId), ne(subscriptions.sessionId, keepSessionId)),
  );
  await tx
    .update(preferences)
    .set({ revision: nextRevision(account.revision), updatedAt: sql`clock_timestamp()` })
    .where(eq(preferences.userId, userId));
}

export async function revokePushDevice(userId: string, id: string) {
  const origin = pushOrigin();
  await getDb().transaction(async (tx) => {
    const [account] = await tx
      .select()
      .from(preferences)
      .where(eq(preferences.userId, userId))
      .for('update');
    if (!account) throw new ApiError(404, 'NOT_FOUND');
    const filter = and(eq(subscriptions.id, id), eq(subscriptions.origin, origin));
    const [owned] = await tx
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(and(eq(subscriptions.userId, userId), filter));
    if (!owned) throw new ApiError(404, 'NOT_FOUND');
    if (await revokeLocked(tx, userId, filter))
      await tx
        .update(preferences)
        .set({ revision: nextRevision(account.revision), updatedAt: sql`clock_timestamp()` })
        .where(eq(preferences.userId, userId));
  });
}

export async function revokeAllPushDevices(userId: string) {
  await getDb().transaction((tx) => revokePush(tx, userId));
}
