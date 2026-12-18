import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { PUSH_REVISION_MAXIMUM, type PushDispatchResult, type Me } from 'shared';
import { readableNotificationFilter } from '../authz/notifications';
import { getDb } from '../db/client';
import {
  notifications,
  notificationPreferences as preferences,
  notificationTypePreferences as types,
  pushDeliveries as deliveries,
  pushSubscriptions as subscriptions,
  sessions,
  settings,
  users,
  type PUSH_DELIVERY_OUTCOMES,
} from '../db/schema';
import type { Db, Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import {
  pushCapability,
  pushRuntimeKey,
  readPushConfig,
  type PushConfig,
} from '../lib/push-config';
import { PushTransportError, sendWebPush, type PushPayload } from '../lib/web-push';
import { meDto } from './users';

const dispatchBudget = new AsyncLocalStorage<() => number>();
class BudgetExceeded extends Error {}
function checkpoint() {
  if ((dispatchBudget.getStore()?.() ?? Infinity) < 2250) throw new BudgetExceeded();
}

const MAX_BATCH = 20;
const HEADROOM_MS = 10_000;
const RETRY_SECONDS = [60, 120, 300, 900];
type Delivery = typeof deliveries.$inferSelect;
type Outcome = (typeof PUSH_DELIVERY_OUTCOMES)[number];
type Notification = typeof notifications.$inferSelect;

/** No preference/subscription locks, no consent initialization, no network or historic backfill. */
export async function enqueuePush(tx: Tx, rows: Notification[]): Promise<void> {
  const config = readPushConfig();
  if (!rows.length || !config || !(await pushCapability(tx)).ready) return;
  const recipients = await tx
    .select()
    .from(users)
    .where(inArray(users.id, [...new Set(rows.map((row) => row.userId))]));
  for (const recipient of recipients) {
    const ids = rows.filter((row) => row.userId === recipient.id).map((row) => row.id);
    await tx.execute(sql`insert into ${deliveries}
      (user_id, notification_id, subscription_id, origin, channel_generation, type_generation, binding_id, expires_at)
      select ${notifications.userId}, ${notifications.id}, ${subscriptions.id}, ${subscriptions.origin},
        ${preferences.generation}, ${types.generation}, ${subscriptions.bindingId}, ${notifications.createdAt} + interval '1 hour'
      from ${notifications}
      inner join ${users} on ${users.id} = ${notifications.userId} and ${users.status} = 'active'
      inner join ${preferences} on ${preferences.userId} = ${notifications.userId} and ${preferences.pushEnabled}
      inner join ${types} on ${types.userId} = ${notifications.userId} and ${types.type} = ${notifications.type} and ${types.enabled}
      inner join ${subscriptions} on ${subscriptions.userId} = ${notifications.userId}
      inner join ${sessions} on ${sessions.id} = ${subscriptions.sessionId} and ${sessions.userId} = ${subscriptions.userId}
      where ${inArray(notifications.id, ids)} and ${notifications.userId} = ${recipient.id}
        and ${subscriptions.origin} = ${config.origin} and ${subscriptions.keyId} = ${config.keyId}
        and ${subscriptions.revokedAt} is null and ${subscriptions.endpoint} is not null
        and ${subscriptions.p256dh} is not null and ${subscriptions.auth} is not null
        and ${subscriptions.expiresAt} > clock_timestamp() and ${sessions.expiresAt} > clock_timestamp()
        and ${notifications.readAt} is null and ${notifications.createdAt} + interval '1 hour' > clock_timestamp()
        and ${preferences.enabledSince} <= ${notifications.createdAt}
        and ${types.enabledSince} <= ${notifications.createdAt} and ${subscriptions.enabledSince} <= ${notifications.createdAt}
        and ${readableNotificationFilter(meDto(recipient))}
      on conflict (notification_id, subscription_id, binding_id) do nothing`);
  }
}

/** Transaction-local limits: no persistent pool setting and no transaction across HTTPS. */
async function bounded<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  checkpoint();
  return db.transaction(async (tx) => {
    checkpoint();
    await tx.execute(sql`set local statement_timeout = '2000ms'`);
    await tx.execute(sql`set local lock_timeout = '2000ms'`);
    checkpoint();
    return work(tx);
  });
}

const leaseFilter = (row: Delivery, origin: string) =>
  and(
    eq(deliveries.id, row.id),
    eq(deliveries.origin, origin),
    eq(deliveries.state, 'leased'),
    eq(deliveries.leaseToken, row.leaseToken!),
    sql`${deliveries.leaseUntil} > clock_timestamp()`,
  );

async function acknowledge(
  db: Db,
  row: Delivery,
  origin: string,
  state: string,
  outcome: Outcome,
  nextAt?: Date,
) {
  return bounded(
    db,
    async (tx) =>
      (
        await tx
          .update(deliveries)
          .set({
            state,
            outcome,
            leaseToken: null,
            leaseUntil: null,
            nextAt: nextAt ?? row.nextAt,
            finishedAt: state === 'pending' ? null : sql`clock_timestamp()`,
            acceptedAt: state === 'accepted' ? sql`clock_timestamp()` : null,
          })
          .where(leaseFilter(row, origin))
          .returning({ id: deliveries.id })
      ).length > 0,
  );
}

async function claim(db: Db, origin: string, limit: number): Promise<Delivery[]> {
  return bounded(db, async (tx) => {
    const due = await tx
      .select()
      .from(deliveries)
      .where(
        and(
          eq(deliveries.origin, origin),
          sql`${deliveries.expiresAt} > clock_timestamp()`,
          sql`${deliveries.attempts} < 5`,
          or(
            and(eq(deliveries.state, 'pending'), sql`${deliveries.nextAt} <= clock_timestamp()`),
            and(eq(deliveries.state, 'leased'), sql`${deliveries.leaseUntil} <= clock_timestamp()`),
          ),
        ),
      )
      .orderBy(asc(deliveries.nextAt), asc(deliveries.id))
      .limit(limit)
      .for('update', { skipLocked: true });
    if (!due.length) return [];
    checkpoint();
    // One fresh token per batch is safe: each CAS also matches delivery ID, origin and lease expiry.
    return tx
      .update(deliveries)
      .set({
        state: 'leased',
        leaseToken: randomUUID(),
        leaseUntil: sql`clock_timestamp() + interval '45 seconds'`,
        attempts: sql`${deliveries.attempts} + 1`,
      })
      .where(
        and(
          eq(deliveries.origin, origin),
          inArray(
            deliveries.id,
            due.map((row) => row.id),
          ),
        ),
      )
      .returning();
  });
}

/** Lock account before binding, and scope both the binding change and cancellation to this origin. */
async function revokeLocal(
  db: Db,
  row: Pick<Delivery, 'subscriptionId' | 'userId' | 'bindingId'>,
  config: PushConfig,
  outcome: Outcome,
  maintenance = false,
) {
  return bounded(db, async (tx) => {
    const [account] = await tx
      .select()
      .from(preferences)
      .where(eq(preferences.userId, row.userId))
      .for('update');
    if (!account) return;
    checkpoint();
    const [binding] = await tx
      .select()
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.id, row.subscriptionId),
          eq(subscriptions.userId, row.userId),
          eq(subscriptions.origin, config.origin),
          eq(subscriptions.bindingId, row.bindingId),
          isNull(subscriptions.revokedAt),
        ),
      )
      .for('update');
    if (
      !binding ||
      (maintenance && binding.expiresAt > new Date() && binding.keyId === config.keyId)
    )
      return;
    checkpoint();
    await tx
      .update(subscriptions)
      .set({ revokedAt: sql`clock_timestamp()`, bindingId: randomUUID() })
      .where(and(eq(subscriptions.id, binding.id), eq(subscriptions.origin, config.origin)));
    checkpoint();
    await tx
      .update(preferences)
      .set({
        revision: Math.min(account.revision + 1, PUSH_REVISION_MAXIMUM),
        updatedAt: sql`clock_timestamp()`,
      })
      .where(eq(preferences.userId, row.userId));
    checkpoint();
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
        and(
          eq(deliveries.origin, config.origin),
          eq(deliveries.subscriptionId, binding.id),
          eq(deliveries.bindingId, row.bindingId),
          inArray(deliveries.state, ['pending', 'leased']),
        ),
      );
  });
}

/** One current SQL snapshot for consent, user/session, content ACL, expiry, key and lease. */
async function eligibility(db: Db, row: Delivery, config: PushConfig) {
  return bounded(db, async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, row.userId));
    if (!user) return null;
    checkpoint();
    const actor: Me = meDto(user);
    const [current] = await tx
      .select({
        delivery: deliveries,
        notification: notifications,
        subscription: subscriptions,
        account: preferences,
        type: types,
        session: sessions,
        active: sql<boolean>`${users.status} = 'active'`,
        locale: users.locale,
        readable: sql<boolean>`${readableNotificationFilter(actor)}`,
        now: sql<string>`clock_timestamp()`,
      })
      .from(deliveries)
      .innerJoin(
        notifications,
        and(
          eq(notifications.id, deliveries.notificationId),
          eq(notifications.userId, deliveries.userId),
        ),
      )
      .innerJoin(users, eq(users.id, deliveries.userId))
      .innerJoin(
        subscriptions,
        and(
          eq(subscriptions.id, deliveries.subscriptionId),
          eq(subscriptions.userId, deliveries.userId),
          eq(subscriptions.origin, deliveries.origin),
        ),
      )
      .innerJoin(preferences, eq(preferences.userId, deliveries.userId))
      .leftJoin(types, and(eq(types.userId, deliveries.userId), eq(types.type, notifications.type)))
      .leftJoin(
        sessions,
        and(eq(sessions.id, subscriptions.sessionId), eq(sessions.userId, deliveries.userId)),
      )
      .where(leaseFilter(row, config.origin));
    return current ?? null;
  });
}

/** Each maintenance category touches at most twenty current-origin rows. Tombstones are retained. */
async function cleanup(db: Db, config: PushConfig, canWork: () => boolean) {
  if (canWork())
    await bounded(db, async (tx) => {
      const rows = await tx
        .select({ id: deliveries.id })
        .from(deliveries)
        .where(
          and(
            eq(deliveries.origin, config.origin),
            inArray(deliveries.state, ['pending', 'leased']),
            or(
              sql`${deliveries.expiresAt} <= clock_timestamp()`,
              and(
                eq(deliveries.state, 'leased'),
                sql`${deliveries.leaseUntil} <= clock_timestamp()`,
                sql`${deliveries.attempts} >= 5`,
              ),
            ),
          ),
        )
        .orderBy(asc(deliveries.id))
        .limit(20)
        .for('update', { skipLocked: true });
      checkpoint();
      if (rows.length)
        await tx
          .update(deliveries)
          .set({
            state: sql`case when ${deliveries.expiresAt} <= clock_timestamp() then 'expired' else 'failed' end`,
            outcome: sql`case when ${deliveries.expiresAt} <= clock_timestamp() then 'expired' else 'network' end`,
            leaseToken: null,
            leaseUntil: null,
            finishedAt: sql`clock_timestamp()`,
          })
          .where(
            and(
              eq(deliveries.origin, config.origin),
              inArray(
                deliveries.id,
                rows.map((row) => row.id),
              ),
            ),
          );
    });
  if (canWork()) {
    const rows = await bounded(db, (tx) =>
      tx
        .select()
        .from(subscriptions)
        .where(
          and(
            eq(subscriptions.origin, config.origin),
            isNull(subscriptions.revokedAt),
            or(
              lte(subscriptions.expiresAt, sql`clock_timestamp()`),
              sql`${subscriptions.keyId} <> ${config.keyId}`,
            ),
          ),
        )
        .orderBy(asc(subscriptions.id))
        .limit(20),
    );
    for (const row of rows) {
      if (!canWork()) break;
      await revokeLocal(
        db,
        { subscriptionId: row.id, userId: row.userId, bindingId: row.bindingId },
        config,
        'revoked',
        true,
      );
    }
  }
  if (canWork())
    await bounded(db, async (tx) => {
      const rows = await tx
        .select({ id: deliveries.id })
        .from(deliveries)
        .where(
          and(
            eq(deliveries.origin, config.origin),
            inArray(deliveries.state, ['accepted', 'cancelled', 'expired', 'failed']),
            sql`${deliveries.finishedAt} < clock_timestamp() - interval '7 days'`,
          ),
        )
        .orderBy(asc(deliveries.id))
        .limit(20)
        .for('update', { skipLocked: true });
      checkpoint();
      if (rows.length)
        await tx.delete(deliveries).where(
          and(
            eq(deliveries.origin, config.origin),
            inArray(
              deliveries.id,
              rows.map((row) => row.id),
            ),
          ),
        );
    });
  if (canWork()) {
    const expiredMaterial = and(
      eq(subscriptions.origin, config.origin),
      sql`${subscriptions.revokedAt} < clock_timestamp() - interval '7 days'`,
      sql`(${subscriptions.endpoint} is not null or ${subscriptions.p256dh} is not null or ${subscriptions.auth} is not null)`,
    );
    const rows = await bounded(db, (tx) =>
      tx
        .select()
        .from(subscriptions)
        .where(expiredMaterial)
        .orderBy(asc(subscriptions.id))
        .limit(20),
    );
    for (const row of rows) {
      if (!canWork()) break;
      await bounded(db, async (tx) => {
        const [account] = await tx
          .select({ id: preferences.userId })
          .from(preferences)
          .where(eq(preferences.userId, row.userId))
          .for('update', { skipLocked: true });
        if (!account) return;
        checkpoint();
        const [binding] = await tx
          .select({ id: subscriptions.id })
          .from(subscriptions)
          .where(and(eq(subscriptions.id, row.id), expiredMaterial))
          .for('update', { skipLocked: true });
        if (!binding) return;
        checkpoint();
        await tx
          .update(subscriptions)
          .set({
            endpoint: null,
            p256dh: null,
            auth: null,
            sessionId: null,
            label: null,
            keyId: 'revoked',
            // Keep only collision ownership/technical row identity, not device activity metadata.
            // Required non-null schema fields use inert tombstone values after the retention window.
            bindingId: randomUUID(),
            createdAt: new Date(0),
            enabledSince: new Date(0),
            lastConfirmedAt: new Date(0),
            expiresAt: new Date(0),
            revokedAt: new Date(0),
          })
          .where(and(eq(subscriptions.id, binding.id), eq(subscriptions.origin, config.origin)));
      });
    }
  }
}

export type DispatchOptions = {
  db?: Db;
  clock?: () => number;
  random?: () => number;
  transport?: typeof sendWebPush;
  /** Absolute epoch milliseconds; can shorten but never extend the twenty-second limit. */
  deadline?: number;
  env?: NodeJS.ProcessEnv;
};

/** Awaited one-shot dispatcher. No resident loop, background send, or post-response promise. */
export async function dispatchPushBatch(
  options: DispatchOptions = {},
): Promise<PushDispatchResult> {
  const db = options.db ?? getDb();
  const clock = options.clock ?? Date.now;
  const env = options.env ?? process.env;
  const config = readPushConfig(env);
  if (!config) throw new ApiError(503, 'PUSH_UNAVAILABLE');
  const deadline = Math.min(options.deadline ?? Infinity, clock() + 20_000);
  const realDeadline = Date.now() + Math.max(0, deadline - clock());
  const remaining = () => Math.min(deadline - clock(), realDeadline - Date.now());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(0, remaining()));
  const result: PushDispatchResult = {
    claimed: 0,
    accepted: 0,
    retried: 0,
    terminal: 0,
    budgetExhausted: false,
  };
  let stop = false;
  const canSend = () => !stop && remaining() >= HEADROOM_MS && !controller.signal.aborted;
  const canMaintain = () => remaining() >= 5000 && !controller.signal.aborted;
  return dispatchBudget.run(remaining, async () => {
    try {
      // Capture bootstrap readiness BEFORE maintenance/heartbeat. This invocation cannot enable itself.
      const initiallyReady = (await bounded(db, (tx) => pushCapability(tx, env, new Date(clock()))))
        .ready;
      if (initiallyReady) {
        while (result.claimed < MAX_BATCH && canSend()) {
          if (!(await bounded(db, (tx) => pushCapability(tx, env, new Date(clock())))).ready) break;
          const leases = await claim(db, config.origin, Math.min(2, MAX_BATCH - result.claimed));
          if (!leases.length) break;
          result.claimed += leases.length;
          const settled = await Promise.allSettled(
            leases.map(async (lease) => {
              if (!canSend()) {
                result.budgetExhausted ||= remaining() < HEADROOM_MS;
                return;
              }
              if (!(await bounded(db, (tx) => pushCapability(tx, env, new Date(clock())))).ready)
                return;
              const activeConfig = readPushConfig(env);
              if (
                !activeConfig ||
                activeConfig.origin !== config.origin ||
                activeConfig.keyId !== config.keyId ||
                activeConfig.publicKey !== config.publicKey ||
                activeConfig.privateKey !== config.privateKey
              ) {
                stop = true;
                return;
              }
              const current = await eligibility(db, lease, config);
              if (!current) return; // Revocation/deletion/stale lease won. Never resurrect its state.
              const {
                notification: n,
                subscription: s,
                account: p,
                type: t,
                session,
                delivery: d,
              } = current;
              const time = new Date(current.now).getTime();
              let outcome: Outcome | null = null;
              if (
                d.expiresAt.getTime() - time < 1000 ||
                n.createdAt.getTime() + 3_600_000 - time < 1000
              )
                outcome = 'expired';
              else if (
                !p.pushEnabled ||
                !t ||
                !t.enabled ||
                p.generation !== d.channelGeneration ||
                t.generation !== d.typeGeneration ||
                !p.enabledSince ||
                !t.enabledSince ||
                p.enabledSince > n.createdAt ||
                t.enabledSince > n.createdAt
              )
                outcome = 'disabled';
              else if (
                !current.active ||
                !session ||
                session.expiresAt.getTime() <= time ||
                s.revokedAt ||
                s.expiresAt.getTime() <= time ||
                s.bindingId !== d.bindingId ||
                s.enabledSince > n.createdAt ||
                s.keyId !== config.keyId ||
                !s.endpoint ||
                !s.p256dh ||
                !s.auth
              )
                outcome = 'revoked';
              else if (n.readAt) outcome = 'read';
              else if (!current.readable) outcome = 'unreadable';
              if (outcome) {
                if (
                  await acknowledge(
                    db,
                    lease,
                    config.origin,
                    outcome === 'expired' ? 'expired' : 'cancelled',
                    outcome,
                  )
                )
                  result.terminal++;
                return;
              }
              if (!canSend()) {
                result.budgetExhausted ||= remaining() < HEADROOM_MS;
                return;
              }
              const payload: PushPayload = {
                v: 1,
                notificationId: n.id,
                bindingId: d.bindingId,
                expiresAt: new Date(
                  Math.min(d.expiresAt.getTime(), n.createdAt.getTime() + 3_600_000),
                ).toISOString(),
                locale: current.locale === 'it' ? 'it' : 'en',
              };
              let status = 0;
              let retryAfter: number | null = null;
              let failure: Outcome = 'network';
              try {
                const response = await (options.transport ?? sendWebPush)(
                  { endpoint: s.endpoint!, keys: { p256dh: s.p256dh!, auth: s.auth! } },
                  payload,
                  { signal: controller.signal, config: activeConfig, now: clock },
                );
                status = response.status;
                retryAfter = response.retryAfterSeconds;
              } catch (error) {
                failure = error instanceof PushTransportError ? error.outcome : 'network';
              }
              if (status === 401 || status === 403 || failure === 'credentials') {
                stop = true;
                console.warn('Push dispatcher: credentials rejected');
                if (await acknowledge(db, lease, config.origin, 'failed', 'credentials'))
                  result.terminal++;
              } else if (status >= 200 && status < 300) {
                if (await acknowledge(db, lease, config.origin, 'accepted', 'accepted'))
                  result.accepted++;
              } else if (status === 404 || status === 410) {
                // Count only this lease's CAS; then revoke/cancel this binding, never the whole account.
                if (await acknowledge(db, lease, config.origin, 'cancelled', 'provider_gone')) {
                  result.terminal++;
                  await revokeLocal(db, lease, config, 'provider_gone');
                }
              } else if (
                status === 429 ||
                status >= 500 ||
                (status === 0 && failure === 'network')
              ) {
                const cause: Outcome =
                  status === 429 ? 'rate_limited' : status >= 500 ? 'provider_error' : 'network';
                const jitter =
                  1 + Math.max(0, Math.min(1, (options.random ?? Math.random)())) * 0.2;
                const delay = Math.max(
                  RETRY_SECONDS[Math.min(lease.attempts - 1, 3)]! * jitter,
                  retryAfter !== null &&
                    Number.isFinite(retryAfter) &&
                    retryAfter >= 0 &&
                    retryAfter <= 86_400
                    ? retryAfter
                    : 0,
                );
                const nextAt = new Date(clock() + delay * 1000);
                if (lease.attempts >= 5 || nextAt >= d.expiresAt) {
                  if (
                    await acknowledge(
                      db,
                      lease,
                      config.origin,
                      nextAt >= d.expiresAt ? 'expired' : 'failed',
                      nextAt >= d.expiresAt ? 'expired' : cause,
                    )
                  )
                    result.terminal++;
                } else if (await acknowledge(db, lease, config.origin, 'pending', cause, nextAt))
                  result.retried++;
              } else if (await acknowledge(db, lease, config.origin, 'failed', 'invalid_payload'))
                result.terminal++;
            }),
          );
          // Wait for BOTH tasks even on failure: no HTTPS or acknowledgement survives the response.
          const rejected = settled.find((entry) => entry.status === 'rejected');
          if (rejected?.status === 'rejected') throw rejected.reason;
        }
        result.budgetExhausted ||= result.claimed >= MAX_BATCH || remaining() < HEADROOM_MS;
      }
      const maintenanceConfig = readPushConfig(env);
      if (
        !maintenanceConfig ||
        maintenanceConfig.origin !== config.origin ||
        maintenanceConfig.keyId !== config.keyId ||
        maintenanceConfig.publicKey !== config.publicKey ||
        maintenanceConfig.privateKey !== config.privateKey
      )
        throw new ApiError(503, 'PUSH_UNAVAILABLE');
      await cleanup(db, maintenanceConfig, canMaintain);
      if (remaining() < 2500 || controller.signal.aborted) {
        result.budgetExhausted = true;
        return result;
      }
      // A diagnostic completion can bootstrap only LATER invocations. DB clock, origin-specific key.
      await bounded(db, (tx) =>
        tx.execute(sql`insert into ${settings} (key, value)
      values (${pushRuntimeKey(config.origin)}, jsonb_build_object('lastCompletedAt', to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
      on conflict (key) do update set value = excluded.value`),
      );
      return result;
    } catch (error) {
      if (error instanceof BudgetExceeded) {
        result.budgetExhausted = true;
        return result;
      }
      // SQL parameters can contain endpoints/keys. Never retain/log the original error or cause.
      throw new ApiError(503, 'PUSH_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  });
}
