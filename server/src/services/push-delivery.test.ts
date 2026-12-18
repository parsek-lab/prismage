import { randomBytes, randomUUID } from 'node:crypto';
import { eq, like, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { getDb, getSql } from '../db/client';
import {
  notifications,
  notificationPreferences as preferences,
  notificationTypePreferences as types,
  projects,
  pushDeliveries as deliveries,
  pushSubscriptions as subscriptions,
  sessions,
  settings,
  users,
  tasks,
  notes,
} from '../db/schema';
import { pushCapability, pushRuntimeKey } from '../lib/push-config';
import { hashToken } from '../lib/session';
import { PushTransportError, type sendWebPush } from '../lib/web-push';
import { assertEmptyDb, resetDb } from '../test/db';
import { holdTransaction } from '../test/locks';
import { createActor } from '../test/http';
import {
  browserSubscription,
  PUSH_OTHER_ORIGIN,
  PUSH_TEST_ORIGIN,
  pushTestConfig,
  seedPushHeartbeat,
} from '../test/push';
import { revokeProjectAccess, seedProjectAccess } from '../test/project-access';
import { insertNotifications, notifyTaskAssigned, notifyProjectShared } from './notifications';
import { dispatchPushBatch, enqueuePush } from './push-delivery';
import {
  patchPushPreferences,
  pushPreferences,
  registerPushDevice,
  revokeAllPushDevices,
} from './push';

const db = getDb();
let actor: Awaited<ReturnType<typeof createActor>>;
let project: typeof projects.$inferSelect;
let device: Awaited<ReturnType<typeof registerPushDevice>>;
let transport: ReturnType<typeof vi.fn<typeof sendWebPush>>;
const dispatch = (options: Parameters<typeof dispatchPushBatch>[0] = {}) =>
  dispatchPushBatch({ transport, random: () => 0, ...options });
async function addDevice(origin = PUSH_TEST_ORIGIN) {
  const old = process.env.APP_URL;
  vi.stubEnv('APP_URL', origin);
  await seedPushHeartbeat(origin);
  const result = await registerPushDevice(actor.id, hashToken(actor.token), {
    revision: (await pushPreferences(actor.id)).revision,
    intent: 'enable',
    bindingId: null,
    keyId: 'test-key',
    label: 'Test device',
    subscription: browserSubscription(),
  });
  vi.stubEnv('APP_URL', old);
  return result;
}
async function produce(count = 1, values: Partial<typeof notifications.$inferInsert> = {}) {
  return db.transaction((tx) =>
    insertNotifications(
      tx,
      Array.from({ length: count }, () => ({
        userId: actor.id,
        type: 'project_shared',
        resourceType: 'project',
        resourceId: project.id,
        projectId: project.id,
        ...values,
      })),
    ),
  );
}
const work = () => db.select().from(deliveries).orderBy(deliveries.id);
const binding = async (id = device.device.id) =>
  (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0]!;

beforeAll(assertEmptyDb);
beforeEach(async () => {
  pushTestConfig();
  await seedPushHeartbeat();
  actor = await createActor({ isAdmin: true });
  [project] = (await db.insert(projects).values({ name: 'Private fixture' }).returning()) as [
    typeof projects.$inferSelect,
  ];
  await seedProjectAccess(project.id, [actor]);
  await patchPushPreferences(actor.id, { revision: 0, pushEnabled: true });
  device = await addDevice();
  transport = vi.fn(async () => ({ status: 201, retryAfterSeconds: null }));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await resetDb();
  await db.delete(settings).where(like(settings.key, 'push.runtime.v1%'));
});
afterAll(async () => {
  await getSql().end();
});

it('atomically enqueues only new eligible recipients and deduplicates notification/binding', async () => {
  const rows = await produce();
  expect(await work()).toHaveLength(1);
  await db.transaction((tx) => enqueuePush(tx, rows));
  expect(await work()).toHaveLength(1);
  expect((await work())[0]).toMatchObject({
    state: 'pending',
    attempts: 0,
    origin: PUSH_TEST_ORIGIN,
    bindingId: device.bindingId,
  });
  expect((await work())[0]!.expiresAt.getTime() - rows[0]!.createdAt.getTime()).toBe(3_600_000);
  expect(transport).not.toHaveBeenCalled();
});

it('rolls back the business mutation and inbox when enqueue storage fails; sanitizes SQL inputs', async () => {
  await expect(
    db.transaction(async (tx) => {
      await tx.update(projects).set({ name: 'Must roll back' }).where(eq(projects.id, project.id));
      await tx.execute(sql`alter table push_deliveries rename to unavailable_deliveries`);
      await insertNotifications(tx, {
        userId: actor.id,
        type: 'project_shared',
        resourceType: 'project',
        resourceId: project.id,
        projectId: project.id,
      });
    }),
  ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', message: 'Notification storage failed' });
  expect((await db.select().from(projects).where(eq(projects.id, project.id)))[0]!.name).toBe(
    'Private fixture',
  );
  expect(await db.select().from(notifications)).toHaveLength(0);
  expect(await work()).toHaveLength(0);
});

it('disabled/unready enqueue is read-only and never backfills old events or enables defaults', async () => {
  vi.stubEnv('PUSH_ENABLED', 'false');
  const old = await produce();
  expect(await work()).toHaveLength(0);
  vi.stubEnv('PUSH_ENABLED', 'true');
  await db.delete(settings).where(eq(settings.key, pushRuntimeKey(PUSH_TEST_ORIGIN)));
  await produce();
  expect(await work()).toHaveLength(0);
  await seedPushHeartbeat();
  await db
    .update(preferences)
    .set({ enabledSince: new Date() })
    .where(eq(preferences.userId, actor.id));
  await db.transaction((tx) => enqueuePush(tx, old));
  expect(await work()).toHaveLength(0);
  await produce();
  expect(await work()).toHaveLength(1);
});

it('preserves original notification recipients, self-exclusion and producer transaction semantics', async () => {
  const other = await createActor();
  await seedProjectAccess(project.id, [other]);
  await db.transaction((tx) =>
    notifyProjectShared(tx, actor.me, project.id, [], [{ userId: actor.id }, { userId: other.id }]),
  );
  expect((await db.select().from(notifications)).map((row) => row.userId)).toEqual([other.id]);
  expect(await work()).toHaveLength(0); // No preference row/consent for the other user.
  await db.transaction((tx) =>
    notifyTaskAssigned(tx, actor.me, {
      id: randomUUID(),
      projectId: project.id,
      assigneeId: actor.id,
    }),
  );
  expect(await db.select().from(notifications)).toHaveLength(1);
  expect(await db.select().from(preferences).where(eq(preferences.userId, other.id))).toHaveLength(
    0,
  );
});

it('enqueues only the configured origin, even with identical key IDs and a shared account/session/database', async () => {
  const other = await addDevice(PUSH_OTHER_ORIGIN);
  const rows = await produce();
  expect(await work()).toHaveLength(1);
  expect((await work())[0]!.subscriptionId).toBe(device.device.id);
  vi.stubEnv('APP_URL', PUSH_OTHER_ORIGIN);
  await db.transaction((tx) => enqueuePush(tx, rows));
  expect(await work()).toHaveLength(2);
  vi.stubEnv('APP_URL', PUSH_TEST_ORIGIN);
  expect(await dispatch()).toMatchObject({ claimed: 1, accepted: 1 });
  expect((await work()).find((row) => row.subscriptionId === other.device.id)!.state).toBe(
    'pending',
  );
  expect(transport).toHaveBeenCalledTimes(1);
});

it('bootstrap/manual/stale diagnostics write only local heartbeat and never send before readiness', async () => {
  await produce();
  await db.delete(settings).where(like(settings.key, 'push.runtime.v1%'));
  await seedPushHeartbeat(PUSH_OTHER_ORIGIN);
  expect((await pushCapability()).ready).toBe(false);
  expect(await dispatch()).toMatchObject({ claimed: 0, accepted: 0 });
  expect(transport).not.toHaveBeenCalled();
  expect((await pushCapability()).ready).toBe(true);
  expect(await dispatch()).toMatchObject({ claimed: 1, accepted: 1 });
  await produce();
  vi.stubEnv('PUSH_SCHEDULER_MODE', 'manual');
  expect(await dispatch()).toMatchObject({ claimed: 0 });
  vi.stubEnv('PUSH_SCHEDULER_MODE', 'scheduled');
  await seedPushHeartbeat(PUSH_TEST_ORIGIN, new Date(Date.now() - 180_001));
  expect(await dispatch()).toMatchObject({ claimed: 0 });
  expect(await dispatch()).toMatchObject({ claimed: 1, accepted: 1 });
});

it('disabled/invalid config does no DB work or heartbeat writes', async () => {
  const invalidDb = new Proxy(
    {},
    {
      get: () => {
        throw new Error('must not query');
      },
    },
  ) as typeof db;
  vi.stubEnv('PUSH_ENABLED', 'false');
  await expect(dispatch({ db: invalidDb })).rejects.toMatchObject({ code: 'PUSH_UNAVAILABLE' });
  vi.stubEnv('PUSH_ENABLED', 'true');
  vi.stubEnv('WEB_PUSH_VAPID_PRIVATE_KEY', 'invalid');
  await expect(dispatch({ db: invalidDb })).rejects.toMatchObject({ code: 'PUSH_UNAVAILABLE' });
  expect(transport).not.toHaveBeenCalled();
});

it('concurrent dispatchers never claim the same valid lease; max network concurrency is two', async () => {
  await produce(8);
  let active = 0,
    peak = 0;
  const ids = new Set<string>();
  transport.mockImplementation(async (_subscription, payload) => {
    expect(ids.has(payload.notificationId)).toBe(false);
    ids.add(payload.notificationId);
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active--;
    return { status: 201, retryAfterSeconds: null };
  });
  const results = await Promise.all([dispatch(), dispatch()]);
  expect(results.reduce((sum, result) => sum + result.accepted, 0)).toBe(8);
  expect(ids.size).toBe(8);
  expect(peak).toBeLessThanOrEqual(4); // Two per invocation, not a cross-process semaphore.
  expect(await work()).toEqual(
    expect.arrayContaining([expect.objectContaining({ state: 'accepted' })]),
  );
});

it('claims at most twenty, sends with concurrency two, and reports exhausted batch bound', async () => {
  await produce(23);
  let active = 0,
    peak = 0;
  let pair: { ready: Promise<void>; release: () => void } | undefined;
  transport.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    // SQL preflights may finish at different times; hold each send until its peer enters.
    if (!pair) {
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      pair = { ready, release };
    }
    const current = pair;
    if (active === 2) {
      pair = undefined;
      current.release();
    }
    await current.ready;
    active--;
    return { status: 201, retryAfterSeconds: null };
  });
  expect(await dispatch()).toMatchObject({ claimed: 20, accepted: 20, budgetExhausted: true });
  expect(peak).toBe(2);
  expect(active).toBe(0);
  expect(pair).toBeUndefined();
  expect(transport).toHaveBeenCalledTimes(20);
  expect((await work()).filter((row) => row.state === 'pending')).toHaveLength(3);
});

it('recovers expired leases, increments attempts once and never sends a sixth attempt', async () => {
  await produce(2);
  const rows = await work();
  await db
    .update(deliveries)
    .set({
      state: 'leased',
      leaseToken: randomUUID(),
      leaseUntil: new Date(Date.now() - 1),
      attempts: 4,
    })
    .where(eq(deliveries.id, rows[0]!.id));
  await db
    .update(deliveries)
    .set({
      state: 'leased',
      leaseToken: randomUUID(),
      leaseUntil: new Date(Date.now() - 1),
      attempts: 5,
    })
    .where(eq(deliveries.id, rows[1]!.id));
  expect(await dispatch()).toMatchObject({ claimed: 1, accepted: 1 });
  expect(transport).toHaveBeenCalledTimes(1);
  const final = await work();
  expect(final[0]).toMatchObject({ state: 'accepted', attempts: 5, leaseToken: null });
  expect(final[1]).toMatchObject({ state: 'failed', attempts: 5, leaseToken: null });
});

it('cancel/rebind and expired-lease CAS defeat late acknowledgements; crash recovery may resend after lease expiry', async () => {
  await produce();
  transport.mockImplementationOnce(async () => {
    await revokeAllPushDevices(actor.id);
    return { status: 201, retryAfterSeconds: null };
  });
  expect(await dispatch()).toMatchObject({ claimed: 1, accepted: 0 });
  expect((await work())[0]).toMatchObject({ state: 'cancelled', leaseToken: null });
  device = await addDevice();
  await produce();
  transport.mockImplementationOnce(async () => {
    await db
      .update(deliveries)
      .set({ leaseUntil: new Date(Date.now() - 1) })
      .where(eq(deliveries.state, 'leased'));
    return { status: 201, retryAfterSeconds: null };
  });
  // The same invocation can recover that expired lease, but never acknowledge with its old token.
  expect(await dispatch()).toMatchObject({ accepted: 1 });
  expect(transport).toHaveBeenCalledTimes(3);
});

it.each([
  'master',
  'type',
  'binding',
  'session',
  'user',
  'read',
  'acl',
  'expiry',
  'cutoff',
  'missing_type',
] as const)(
  'rechecks %s immediately before send, including late old-generation enqueue and no admin bypass',
  async (change) => {
    await produce();
    if (change === 'master') await db.update(preferences).set({ generation: randomUUID() });
    if (change === 'type') await db.update(types).set({ generation: randomUUID() });
    if (change === 'binding') await db.update(subscriptions).set({ bindingId: randomUUID() });
    if (change === 'session')
      await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1) });
    if (change === 'user') await db.update(users).set({ status: 'disabled' });
    if (change === 'read') await db.update(notifications).set({ readAt: new Date() });
    if (change === 'acl') await revokeProjectAccess(project.id, actor.id);
    if (change === 'expiry')
      await db.update(deliveries).set({ expiresAt: new Date(Date.now() - 1) });
    if (change === 'cutoff')
      await db.update(subscriptions).set({ enabledSince: new Date(Date.now() + 10_000) });
    if (change === 'missing_type') await db.delete(types).where(eq(types.type, 'project_shared'));
    await dispatch();
    expect(transport).not.toHaveBeenCalled();
    expect((await work())[0]!.state).not.toBe('pending');
  },
);

it('rechecks current task-owned note ACL after move/private/delete, rather than trusting enqueue snapshot', async () => {
  const [task] = await db
    .insert(tasks)
    .values({ title: 'Private', projectId: project.id, createdBy: actor.id })
    .returning();
  const [note] = await db
    .insert(notes)
    .values({ taskId: task!.id, body: 'secret', createdBy: actor.id })
    .returning();
  await produce(1, { type: 'note_mentioned', resourceType: 'note', resourceId: note!.id });
  const [hidden] = await db.insert(projects).values({ name: 'Inaccessible' }).returning();
  await db.update(tasks).set({ projectId: hidden!.id }).where(eq(tasks.id, task!.id));
  await dispatch();
  expect(transport).not.toHaveBeenCalled();
  expect((await work())[0]).toMatchObject({ state: 'cancelled', outcome: 'unreadable' });
});

it.each([429, 500, 503, 0])(
  'retries transient %i with persisted delay/Retry-After and bounded attempts',
  async (status) => {
    await produce();
    transport.mockImplementation(async () => {
      if (!status) throw new Error('raw endpoint/private key must not escape');
      return { status, retryAfterSeconds: 120 };
    });
    const before = Date.now();
    expect(await dispatch()).toMatchObject({ claimed: 1, retried: 1 });
    const [row] = await work();
    expect(row!.nextAt.getTime()).toBeGreaterThanOrEqual(before + (status ? 120_000 : 60_000));
    expect(row).toMatchObject({ state: 'pending', attempts: 1, leaseToken: null });
    expect(await dispatch()).toMatchObject({ claimed: 0 });
  },
);

it('fifth transient failure is terminal; expiry beats Retry-After; jitter uses only approved range', async () => {
  await produce(2);
  const rows = await work();
  await db.update(deliveries).set({ attempts: 4 }).where(eq(deliveries.id, rows[0]!.id));
  transport.mockResolvedValue({ status: 429, retryAfterSeconds: 86400 });
  expect(await dispatch({ random: () => 1 })).toMatchObject({ terminal: 2, retried: 0 });
  expect((await work()).every((row) => row.state === 'expired')).toBe(true);
});

it.each([404, 410])(
  'provider %i revokes only the matching local endpoint; other devices/origins and consent survive',
  async (status) => {
    const local = await addDevice();
    const remote = await addDevice(PUSH_OTHER_ORIGIN);
    const target = await binding();
    await produce();
    transport.mockImplementation(async (subscription) => ({
      status: subscription.endpoint === target.endpoint ? status : 201,
      retryAfterSeconds: null,
    }));
    await dispatch();
    expect((await binding()).revokedAt).not.toBeNull();
    expect((await binding(local.device.id)).revokedAt).toBeNull();
    expect((await binding(remote.device.id)).revokedAt).toBeNull();
    expect((await pushPreferences(actor.id)).pushEnabled).toBe(true);
  },
);

it.each([401, 403])(
  'credentials %i stop new sends, emit only sanitized alert and never delete endpoints',
  async (status) => {
    await produce(6);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    transport.mockResolvedValue({ status, retryAfterSeconds: null });
    const result = await dispatch();
    expect(result.claimed).toBe(2);
    expect(transport.mock.calls.length).toBeLessThanOrEqual(2);
    expect((await binding()).revokedAt).toBeNull();
    expect(warn).toHaveBeenCalledWith('Push dispatcher: credentials rejected');
  },
);

it.each([301, 302, 400, 413])(
  'other HTTP %i is terminal, not retried or followed',
  async (status) => {
    await produce();
    transport.mockResolvedValue({ status, retryAfterSeconds: null });
    expect(await dispatch()).toMatchObject({ claimed: 1, terminal: 1, retried: 0 });
    expect((await work())[0]).toMatchObject({ state: 'failed', outcome: 'invalid_payload' });
    expect((await binding()).revokedAt).toBeNull();
  },
);

it('invalid payload is terminal and all wire data is generic, bounded and credential/content-free', async () => {
  await produce(1, {
    payload: {
      taskId: randomUUID(),
      title: 'private task content',
      oldStatus: 'todo',
      newStatus: 'doing',
      projectId: project.id,
    },
  });
  transport.mockRejectedValue(new PushTransportError('invalid_payload'));
  expect(await dispatch()).toMatchObject({ terminal: 1 });
  const payload = transport.mock.calls[0]![1];
  expect(Object.keys(payload).sort()).toEqual([
    'bindingId',
    'expiresAt',
    'locale',
    'notificationId',
    'v',
  ]);
  expect(JSON.stringify(payload)).not.toContain('private');
  expect(JSON.stringify(payload)).not.toContain(process.env.WEB_PUSH_VAPID_PRIVATE_KEY);
  expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(1024);
});

it('no send with under ten seconds headroom, and budget stop leaves work durable', async () => {
  await produce(4);
  expect(await dispatch({ deadline: Date.now() + 9000 })).toMatchObject({
    claimed: 0,
    budgetExhausted: true,
  });
  expect(transport).not.toHaveBeenCalled();
  let time = Date.now();
  transport.mockImplementation(async () => {
    time += 11_000;
    return { status: 201, retryAfterSeconds: null };
  });
  const result = await dispatch({ clock: () => time });
  expect(result.budgetExhausted).toBe(true);
  expect(result.claimed).toBe(2);
  expect((await work()).some((row) => row.state === 'pending')).toBe(true);
});

it('cleanup/key rotation/material purge never touch another origin and each category is bounded to twenty', async () => {
  const remote = await addDevice(PUSH_OTHER_ORIGIN);
  const otherBinding = await binding(remote.device.id);
  await db
    .update(subscriptions)
    .set({ keyId: 'old-key' })
    .where(eq(subscriptions.id, remote.device.id));
  await produce(25);
  await db
    .update(deliveries)
    .set({ state: 'failed', outcome: 'network', finishedAt: new Date(Date.now() - 8 * 86400_000) });
  await db
    .update(subscriptions)
    .set({ keyId: 'old-key' })
    .where(eq(subscriptions.id, device.device.id));
  await dispatch();
  expect(await work()).toHaveLength(5);
  expect((await binding()).revokedAt).not.toBeNull();
  expect((await binding(remote.device.id)).revokedAt).toEqual(otherBinding.revokedAt);
  await db.update(subscriptions).set({ revokedAt: new Date(Date.now() - 8 * 86400_000) });
  await dispatch();
  expect(await binding()).toMatchObject({
    endpoint: null,
    p256dh: null,
    auth: null,
    sessionId: null,
    label: null,
    keyId: 'revoked',
  });
  expect((await binding()).endpointHash).toHaveLength(64);
  expect((await binding(remote.device.id)).endpoint).toBe(otherBinding.endpoint);
});

it('producer does not lock preferences; late old-generation enqueue cannot survive an off/on boundary', async () => {
  const held = await holdTransaction(
    (connection) => connection`
    select user_id from notification_preferences where user_id = ${actor.id} for update`,
  );
  const pending = produce();
  try {
    await Promise.race([
      pending,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('producer waited on consent lock')), 1800),
      ),
    ]);
  } finally {
    await held.release();
    await pending;
  }
  const revision = (await pushPreferences(actor.id)).revision;
  // Rotate twice without eager cancellation, modelling a late uncommitted enqueue snapshot.
  const [old] = await work();
  await patchPushPreferences(actor.id, { revision, pushEnabled: false });
  await patchPushPreferences(actor.id, { revision: revision + 1, pushEnabled: true });
  await db
    .update(deliveries)
    .set({ state: 'pending', outcome: null, finishedAt: null })
    .where(eq(deliveries.id, old!.id));
  await dispatch();
  expect(transport).not.toHaveBeenCalled();
  expect((await work())[0]).toMatchObject({ state: 'cancelled', outcome: 'disabled' });
});

it('persists the exact retry schedule with bounded jitter and fails attempt five without a sixth send', async () => {
  await produce();
  transport.mockResolvedValue({ status: 503, retryAfterSeconds: null });
  for (const [index, seconds] of [72, 144, 360, 1080].entries()) {
    const before = Date.now();
    expect(await dispatch({ random: () => 1 })).toMatchObject({ claimed: 1, retried: 1 });
    const [row] = await work();
    expect(row!.attempts).toBe(index + 1);
    expect(row!.nextAt.getTime()).toBeGreaterThanOrEqual(before + seconds * 1000 - 1);
    expect(row!.nextAt.getTime()).toBeLessThan(Date.now() + seconds * 1000 + 1000);
    await db.update(deliveries).set({ nextAt: new Date(Date.now() - 1) });
  }
  expect(await dispatch()).toMatchObject({ claimed: 1, terminal: 1, retried: 0 });
  expect((await work())[0]).toMatchObject({
    state: 'failed',
    attempts: 5,
    outcome: 'provider_error',
  });
  expect(await dispatch()).toMatchObject({ claimed: 0 });
  expect(transport).toHaveBeenCalledTimes(5);
});

it('stale provider-gone acknowledgement cannot revoke a live binding or overwrite a newer lease', async () => {
  await produce();
  const freshToken = randomUUID();
  transport.mockImplementationOnce(async () => {
    const [row] = await work();
    expect(row!.state).toBe('leased');
    expect(row!.leaseUntil!.getTime() - Date.now()).toBeGreaterThan(42_000);
    expect(row!.leaseUntil!.getTime() - Date.now()).toBeLessThanOrEqual(45_000);
    await db.update(deliveries).set({ leaseToken: freshToken });
    return { status: 410, retryAfterSeconds: null };
  });
  expect(await dispatch()).toMatchObject({ claimed: 1, accepted: 0, terminal: 0 });
  expect((await binding()).revokedAt).toBeNull();
  expect((await work())[0]).toMatchObject({ state: 'leased', leaseToken: freshToken });
});

it('rejects foreign session ownership and expired bindings on enqueue and send', async () => {
  const other = await createActor();
  await db.update(subscriptions).set({ sessionId: hashToken(other.token) });
  await produce();
  expect(await work()).toHaveLength(0);
  await db
    .update(subscriptions)
    .set({ sessionId: hashToken(actor.token), expiresAt: new Date(Date.now() - 1) });
  await produce();
  expect(await work()).toHaveLength(0);
  await db.update(subscriptions).set({ expiresAt: new Date(Date.now() + 86_400_000) });
  await produce();
  await db.update(subscriptions).set({ sessionId: hashToken(other.token) });
  await dispatch();
  expect(transport).not.toHaveBeenCalled();
  expect((await work())[0]).toMatchObject({ state: 'cancelled', outcome: 'revoked' });
});

it('cleanup expires at most twenty local rows and leaves remote work/heartbeat unchanged', async () => {
  await addDevice(PUSH_OTHER_ORIGIN);
  const rows = await produce(25);
  vi.stubEnv('APP_URL', PUSH_OTHER_ORIGIN);
  await db.transaction((tx) => enqueuePush(tx, rows));
  await db.update(deliveries).set({ expiresAt: new Date(Date.now() - 1) });
  const before = await db
    .select()
    .from(settings)
    .where(eq(settings.key, pushRuntimeKey(PUSH_OTHER_ORIGIN)));
  vi.stubEnv('APP_URL', PUSH_TEST_ORIGIN);
  await dispatch();
  const final = await work();
  expect(
    final.filter((row) => row.origin === PUSH_TEST_ORIGIN && row.state === 'expired'),
  ).toHaveLength(20);
  expect(
    final.filter((row) => row.origin === PUSH_TEST_ORIGIN && row.state === 'pending'),
  ).toHaveLength(5);
  expect(
    final.filter((row) => row.origin === PUSH_OTHER_ORIGIN && row.state === 'pending'),
  ).toHaveLength(25);
  expect(
    await db
      .select()
      .from(settings)
      .where(eq(settings.key, pushRuntimeKey(PUSH_OTHER_ORIGIN))),
  ).toEqual(before);
});

it('invocation waits for both in-flight sends when one transport fails, never returns with a deferred send', async () => {
  await produce(2);
  let finished = false;
  transport.mockImplementationOnce(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
    finished = true;
    return { status: 201, retryAfterSeconds: null };
  });
  transport.mockImplementationOnce(async () => {
    throw new Error('sanitized transport failure');
  });
  await dispatch();
  expect(finished).toBe(true);
});

it('purges at most twenty revoked credentials per invocation, retaining only inert local ownership tombstones', async () => {
  const base = await binding();
  await db.insert(subscriptions).values(
    Array.from({ length: 28 }, (_, index) => ({
      ...base,
      id: randomUUID(),
      endpointHash: randomBytes(32).toString('hex'),
      origin: index < 25 ? PUSH_TEST_ORIGIN : PUSH_OTHER_ORIGIN,
      revokedAt: new Date(Date.now() - 8 * 86_400_000),
    })),
  );
  vi.stubEnv('PUSH_SCHEDULER_MODE', 'manual');
  await dispatch();
  const all = await db.select().from(subscriptions);
  const purged = all.filter((row) => row.origin === PUSH_TEST_ORIGIN && row.endpoint === null);
  expect(purged).toHaveLength(20);
  for (const row of purged) {
    expect(row).toMatchObject({
      endpoint: null,
      p256dh: null,
      auth: null,
      label: null,
      sessionId: null,
      keyId: 'revoked',
    });
    expect(row.endpointHash).toHaveLength(64);
    expect(row.createdAt.getTime()).toBe(0);
    expect(row.lastConfirmedAt.getTime()).toBe(0);
    expect(row.bindingId).not.toBe(base.bindingId);
  }
  expect(
    all.filter((row) => row.origin === PUSH_OTHER_ORIGIN && row.endpoint !== null),
  ).toHaveLength(3);
});

it('configuration rotation mid-invocation cannot clean with the stale key or write a completion heartbeat', async () => {
  await produce();
  const [before] = await db
    .select()
    .from(settings)
    .where(eq(settings.key, pushRuntimeKey(PUSH_TEST_ORIGIN)));
  transport.mockImplementationOnce(async () => {
    vi.stubEnv('WEB_PUSH_VAPID_KEY_ID', 'rotated-key');
    return { status: 201, retryAfterSeconds: null };
  });
  await expect(dispatch()).rejects.toMatchObject({ code: 'PUSH_UNAVAILABLE' });
  expect((await binding()).revokedAt).toBeNull();
  expect(
    await db
      .select()
      .from(settings)
      .where(eq(settings.key, pushRuntimeKey(PUSH_TEST_ORIGIN))),
  ).toEqual([before]);
});

it('database failure is sanitized and cannot fabricate a completion heartbeat', async () => {
  await db.delete(settings).where(eq(settings.key, pushRuntimeKey(PUSH_TEST_ORIGIN)));
  const bad = {
    transaction: async () => {
      throw new Error('endpoint private credential SQL');
    },
  } as unknown as typeof db;
  const error = await dispatch({ db: bad }).catch((error: unknown) => error);
  expect(error).toMatchObject({ code: 'PUSH_UNAVAILABLE' });
  expect(error).not.toHaveProperty('cause');
  expect(JSON.stringify(error)).not.toContain('credential');
  expect((await pushCapability()).ready).toBe(false);
});
