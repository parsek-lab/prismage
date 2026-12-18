import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  defaultPushPreferences,
  pushDeviceListSchema,
  pushRegistrationResultSchema,
  PUSH_REVISION_MAXIMUM,
  type PushRegistration,
  type PushRegistrationResult,
} from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import * as dbClient from '../db/client';
import {
  apiTokens,
  notificationPreferences,
  notificationTypePreferences,
  notifications,
  projects,
  pushDeliveries,
  pushSubscriptions,
  sessions,
  settings,
} from '../db/schema';
import { hashToken } from '../lib/session';
import {
  patchPushPreferences,
  pushPreferences,
  registerPushDevice,
  revokeAllPushDevices,
  revokePush,
} from '../services/push';
import { updateUser } from '../services/users';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor, expectError } from '../test/http';
import {
  browserSubscription,
  PUSH_OTHER_ORIGIN,
  PUSH_TEST_ORIGIN,
  pushTestConfig,
  seedPushHeartbeat,
} from '../test/push';
import { holdTransaction, waitForBlocked } from '../test/locks';

const app = createApp();
const db = getDb();
let actor: Awaited<ReturnType<typeof createActor>>;
let other: Awaited<ReturnType<typeof createActor>>;
let input: PushRegistration;
const req = (path: string, options: Parameters<typeof apiRequest>[2] = {}) =>
  apiRequest(app, path, { token: actor.token, ...options });
const register = () => req('/push/subscriptions', { method: 'POST', data: input });
async function enrolled() {
  const response = await register();
  expect(response.status, await response.clone().text()).toBe(200);
  const result = pushRegistrationResultSchema.parse(await response.json());
  input.revision = result.preferencesRevision;
  return result;
}
async function seedWork(
  deviceId: string,
  origin = PUSH_TEST_ORIGIN,
  type: 'task_assigned' | 'project_shared' = 'task_assigned',
  state = 'leased',
) {
  const [project] = await db.insert(projects).values({ name: 'Push fixture' }).returning();
  const [notification] = await db
    .insert(notifications)
    .values({
      userId: actor.id,
      type,
      resourceType: 'project',
      resourceId: project!.id,
      projectId: project!.id,
    })
    .returning();
  const [device] = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.id, deviceId));
  const [account] = await db
    .select()
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, actor.id));
  const [typePref] = await db
    .select()
    .from(notificationTypePreferences)
    .where(
      and(
        eq(notificationTypePreferences.userId, actor.id),
        eq(notificationTypePreferences.type, type),
      ),
    );
  const [row] = await db
    .insert(pushDeliveries)
    .values({
      userId: actor.id,
      notificationId: notification!.id,
      subscriptionId: deviceId,
      origin,
      channelGeneration: account!.generation,
      typeGeneration: typePref!.generation,
      bindingId: device!.bindingId,
      state,
      expiresAt: new Date(Date.now() + 3600_000),
      ...(state === 'leased'
        ? { leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 45_000) }
        : {}),
    })
    .returning();
  return row!;
}
async function otherOriginDevice() {
  vi.stubEnv('APP_URL', PUSH_OTHER_ORIGIN);
  await seedPushHeartbeat(PUSH_OTHER_ORIGIN);
  input.subscription = browserSubscription();
  const result = await enrolled();
  vi.stubEnv('APP_URL', PUSH_TEST_ORIGIN);
  return result;
}

beforeAll(assertEmptyDb);
beforeEach(async () => {
  pushTestConfig();
  await seedPushHeartbeat();
  actor = await createActor();
  other = await createActor();
  input = {
    revision: 0,
    intent: 'enable',
    bindingId: null,
    keyId: 'test-key',
    label: 'Test browser',
    subscription: browserSubscription(),
  };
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

it('returns defaults without writing; rejects unknown/empty/coerced patches; first write initializes exactly six approved types', async () => {
  expect(await (await req('/push/preferences')).json()).toEqual(defaultPushPreferences());
  expect(await db.select().from(notificationPreferences)).toEqual([]);
  for (const data of [
    { revision: 0 },
    { revision: '0', pushEnabled: true },
    { revision: 0, types: {} },
    { revision: 0, types: { future: true } },
    { revision: 0, pushEnabled: false, extra: true },
  ]) {
    await expectError(
      await req('/push/preferences', { method: 'PATCH', data }),
      400,
      'VALIDATION_ERROR',
    );
  }
  expect(
    await patchPushPreferences(actor.id, { revision: 0, types: { task_status_changed: true } }),
  ).toMatchObject({ revision: 1, pushEnabled: false, types: { task_status_changed: true } });
  expect(await db.select().from(notificationTypePreferences)).toHaveLength(6);
  expect(
    await patchPushPreferences(actor.id, { revision: 1, types: { task_status_changed: true } }),
  ).toMatchObject({ revision: 1 });
});

it('serializes concurrent CAS updates and preserves other fields', async () => {
  const results = await Promise.all(
    [true, false].map((pushEnabled) =>
      req('/push/preferences', {
        method: 'PATCH',
        data: { revision: 0, pushEnabled, types: { task_status_changed: true } },
      }),
    ),
  );
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  expect((await pushPreferences(actor.id)).revision).toBe(1);
});

it('requires real capability for new master consent/enrollment; allows type saves/disable while unavailable', async () => {
  vi.stubEnv('PUSH_ENABLED', 'false');
  await expectError(
    await req('/push/preferences', { method: 'PATCH', data: { revision: 0, pushEnabled: true } }),
    503,
    'PUSH_UNAVAILABLE',
  );
  await expectError(await register(), 503, 'PUSH_UNAVAILABLE');
  expect(
    await patchPushPreferences(actor.id, { revision: 0, types: { task_assigned: false } }),
  ).toMatchObject({ revision: 1 });
  expect(await patchPushPreferences(actor.id, { revision: 1, pushEnabled: false })).toMatchObject({
    revision: 1,
  });
  expect(await (await req('/push/config')).json()).toMatchObject({
    ready: false,
    reason: 'disabled',
    keyId: null,
    publicKey: null,
  });
});

it('never implicitly enables master; confirms same binding without revision; idempotent enable does not rebind', async () => {
  const first = await enrolled();
  expect(await pushPreferences(actor.id)).toMatchObject({ pushEnabled: false, revision: 1 });
  const repeated = await enrolled();
  expect(repeated.bindingId).toBe(first.bindingId);
  expect(repeated.preferencesRevision).toBe(1);
  input.intent = 'confirm';
  input.bindingId = first.bindingId;
  input.subscription.expirationTime = null;
  const confirmed = await enrolled();
  expect(confirmed.bindingId).toBe(first.bindingId);
  expect(confirmed.preferencesRevision).toBe(1);
  const inventory = pushDeviceListSchema.parse(await (await req('/push/subscriptions')).json());
  expect(inventory.items).toEqual([confirmed.device]);
  expect(JSON.stringify(inventory)).not.toMatch(/endpoint|p256dh|sessionId|bindingId|auth/);
});

it('invalidates stale enable/confirm after revoke; owned tombstone DELETE is idempotent; explicit fresh enable rotates binding', async () => {
  const first = await enrolled();
  expect((await req(`/push/subscriptions/${first.device.id}`, { method: 'DELETE' })).status).toBe(
    204,
  );
  expect((await req(`/push/subscriptions/${first.device.id}`, { method: 'DELETE' })).status).toBe(
    204,
  );
  expect(await pushPreferences(actor.id)).toMatchObject({ revision: 2 });
  await expectError(await register(), 409, 'CONFLICT');
  input.revision = 2;
  input.intent = 'confirm';
  input.bindingId = first.bindingId;
  await expectError(await register(), 409, 'CONFLICT');
  input.intent = 'enable';
  input.bindingId = null;
  const next = await enrolled();
  expect(next.bindingId).not.toBe(first.bindingId);
  expect(next.preferencesRevision).toBe(3);
});

it('revoke-all invalidates even an in-flight first Enable; does not revoke sessions or tokens; rejects a nonempty body', async () => {
  await expectError(
    await req('/push/subscriptions/revoke-all', { method: 'POST', data: {} }),
    400,
    'VALIDATION_ERROR',
  );
  expect((await req('/push/subscriptions/revoke-all', { method: 'POST' })).status).toBe(204);
  await expectError(await register(), 409, 'CONFLICT');
  expect(await db.select().from(sessions)).toHaveLength(2);
});

it('enforces origin-scoped discovery/inventory/delete and global endpoint ownership without transferring material', async () => {
  const local = await enrolled();
  const localSubscription = structuredClone(input.subscription);
  const foreign = await otherOriginDevice();
  const rows = await db.select().from(pushSubscriptions);
  expect(
    pushDeviceListSchema
      .parse(await (await req('/push/subscriptions')).json())
      .items.map((d) => d.id),
  ).toEqual([local.device.id]);
  await expectError(
    await req(`/push/subscriptions/${foreign.device.id}`, { method: 'DELETE' }),
    404,
    'NOT_FOUND',
  );
  input.subscription = localSubscription;
  vi.stubEnv('APP_URL', PUSH_OTHER_ORIGIN);
  await expectError(await register(), 409, 'CONFLICT');
  vi.stubEnv('APP_URL', PUSH_TEST_ORIGIN);
  input.revision = 0;
  await expectError(
    await apiRequest(app, '/push/subscriptions', {
      token: other.token,
      method: 'POST',
      data: input,
    }),
    409,
    'CONFLICT',
  );
  expect(await db.select().from(pushSubscriptions)).toEqual(rows);
});

it('account-wide disable rotates generations and cancels leased/pending work across origins; local DELETE cancels only its device', async () => {
  const local = await enrolled();
  const foreign = await otherOriginDevice();
  await seedWork(local.device.id);
  await seedWork(foreign.device.id, PUSH_OTHER_ORIGIN, 'task_assigned', 'pending');
  const unaffected = await seedWork(
    foreign.device.id,
    PUSH_OTHER_ORIGIN,
    'project_shared',
    'pending',
  );
  const [before] = await db
    .select()
    .from(notificationTypePreferences)
    .where(
      and(
        eq(notificationTypePreferences.userId, actor.id),
        eq(notificationTypePreferences.type, 'task_assigned'),
      ),
    );
  await patchPushPreferences(actor.id, { revision: 2, types: { task_assigned: false } });
  const work = await db.select().from(pushDeliveries);
  expect(
    work
      .filter((row) => row.id !== unaffected.id)
      .every(
        (row) =>
          row.state === 'cancelled' &&
          row.outcome === 'disabled' &&
          row.leaseToken === null &&
          row.leaseUntil === null,
      ),
  ).toBe(true);
  expect(work.find((row) => row.id === unaffected.id)!.state).toBe('pending');
  const [after] = await db
    .select()
    .from(notificationTypePreferences)
    .where(
      and(
        eq(notificationTypePreferences.userId, actor.id),
        eq(notificationTypePreferences.type, 'task_assigned'),
      ),
    );
  expect(after!.generation).not.toBe(before!.generation);
  expect(after!.enabledSince).toBeNull();
  await patchPushPreferences(actor.id, {
    revision: 3,
    pushEnabled: true,
    types: { task_assigned: true },
  });
  const [enabled] = await db.select().from(notificationPreferences);
  await patchPushPreferences(actor.id, { revision: 4, pushEnabled: false });
  const [disabled] = await db.select().from(notificationPreferences);
  expect(disabled!.generation).not.toBe(enabled!.generation);
  expect(disabled!.enabledSince).toBeNull();
  expect((await db.select().from(pushDeliveries)).every((row) => row.state === 'cancelled')).toBe(
    true,
  );
  expect((await db.select().from(pushSubscriptions)).every((row) => row.revokedAt === null)).toBe(
    true,
  );
});

it('single device revoke leaves other-origin work; revoke-all cancels and rotates all bindings across origins', async () => {
  const local = await enrolled();
  const foreign = await otherOriginDevice();
  await seedWork(local.device.id);
  const foreignWork = await seedWork(foreign.device.id, PUSH_OTHER_ORIGIN);
  expect((await req(`/push/subscriptions/${local.device.id}`, { method: 'DELETE' })).status).toBe(
    204,
  );
  expect(
    (await db.select().from(pushDeliveries).where(eq(pushDeliveries.id, foreignWork.id)))[0]!.state,
  ).toBe('leased');
  await revokeAllPushDevices(actor.id);
  expect(
    (await db.select().from(pushDeliveries)).every(
      (row) => row.state === 'cancelled' && !row.leaseToken,
    ),
  ).toBe(true);
  expect(
    (await db.select().from(pushSubscriptions)).every(
      (row) => row.revokedAt && ![local.bindingId, foreign.bindingId].includes(row.bindingId),
    ),
  ).toBe(true);
});

it.each([
  'http://provider.test.invalid/push',
  'https://provider.test.invalid:444/push',
  'https://user:pass@provider.test.invalid/push',
  'https://@provider.test.invalid/push',
  'https://provider.test.invalid/push#',
  'https://127.0.0.1/push',
  'https://unapproved.test.invalid/push',
  'https://provider.test.invalid.evil.invalid/push',
  'https://provider.test.invalid\\evil/push',
])('rejects unsafe endpoint before persistence: %s', async (endpoint) => {
  input.subscription.endpoint = endpoint;
  await expectError(await register(), 400, 'VALIDATION_ERROR');
  expect(await db.select().from(pushSubscriptions)).toEqual([]);
});

it('canonicalizes HTTPS default port/path before global uniqueness; validates full curve membership and expiry', async () => {
  input.subscription.endpoint = 'HTTPS://PROVIDER.test.invalid:443/a/../push';
  const first = await enrolled();
  expect((await db.select().from(pushSubscriptions))[0]!.endpoint).toBe(
    'https://provider.test.invalid/push',
  );
  input.subscription.endpoint = 'https://provider.test.invalid/push';
  expect((await enrolled()).device.id).toBe(first.device.id);
  input.subscription = browserSubscription();
  input.subscription.keys.p256dh = Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString(
    'base64url',
  );
  await expectError(await register(), 400, 'VALIDATION_ERROR');
  input.subscription = browserSubscription();
  input.subscription.expirationTime = Date.now() - 1;
  await expectError(await register(), 400, 'VALIDATION_ERROR');
});

it('refreshes with bounded browser expiry; rejects confirm after expiry/session/keys/key-id changes', async () => {
  input.subscription.expirationTime = Date.now() + 60_000;
  const first = await enrolled();
  expect(Date.parse(first.device.expiresAt)).toBe(input.subscription.expirationTime);
  input.intent = 'confirm';
  input.bindingId = first.bindingId;
  input.keyId = 'stale';
  await expectError(await register(), 409, 'CONFLICT');
  input.keyId = 'test-key';
  const saved = structuredClone(input.subscription.keys);
  input.subscription.keys = browserSubscription().keys;
  await expectError(await register(), 409, 'CONFLICT');
  input.subscription.keys = saved;
  await db
    .update(pushSubscriptions)
    .set({ expiresAt: new Date(Date.now() - 1) })
    .where(eq(pushSubscriptions.id, first.device.id));
  await expectError(await register(), 409, 'CONFLICT');
  expect(
    pushDeviceListSchema.parse(await (await req('/push/subscriptions')).json()).items[0]!.state,
  ).toBe('expired');
});

it('caps ten live devices per origin, permits confirmation/rebind, and rejects concurrent eleventh creation', async () => {
  const devices: PushRegistrationResult[] = [];
  for (let i = 0; i < 10; i++) {
    input.subscription = browserSubscription();
    devices.push(await enrolled());
  }
  input.subscription = browserSubscription();
  await expectError(await register(), 409, 'CONFLICT');
  vi.stubEnv('APP_URL', PUSH_OTHER_ORIGIN);
  await seedPushHeartbeat(PUSH_OTHER_ORIGIN);
  const foreign = await enrolled();
  expect(foreign.device.state).toBe('active');
  vi.stubEnv('APP_URL', PUSH_TEST_ORIGIN);
  expect(
    (await req(`/push/subscriptions/${devices[0]!.device.id}`, { method: 'DELETE' })).status,
  ).toBe(204);
  input.revision = (await pushPreferences(actor.id)).revision;
  const responses = await Promise.all(
    [browserSubscription(), browserSubscription()].map((subscription) =>
      req('/push/subscriptions', { method: 'POST', data: { ...input, subscription } }),
    ),
  );
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
});

it('revision exhaustion blocks new consent/enrollment but permits disabling, revoke and logout', async () => {
  const device = await enrolled();
  await db
    .update(notificationPreferences)
    .set({ revision: PUSH_REVISION_MAXIMUM })
    .where(eq(notificationPreferences.userId, actor.id));
  input.revision = PUSH_REVISION_MAXIMUM;
  await expectError(await register(), 409, 'CONFLICT');
  await expectError(
    await req('/push/preferences', {
      method: 'PATCH',
      data: { revision: PUSH_REVISION_MAXIMUM, pushEnabled: true },
    }),
    409,
    'CONFLICT',
  );
  expect(
    await patchPushPreferences(actor.id, {
      revision: PUSH_REVISION_MAXIMUM,
      types: { task_assigned: false },
    }),
  ).toMatchObject({ revision: PUSH_REVISION_MAXIMUM });
  expect((await req(`/push/subscriptions/${device.device.id}`, { method: 'DELETE' })).status).toBe(
    204,
  );
  expect((await req('/auth/logout', { method: 'POST' })).status).toBe(204);
});

it('enforces cookie-only device/config routes, bearer read/write scope, CSRF and mixed-auth envelopes', async () => {
  const rawToken = `pmg_${randomBytes(32).toString('base64url')}`;
  const [token] = await db
    .insert(apiTokens)
    .values({
      userId: actor.id,
      name: 'W2 fixture',
      prefix: rawToken.slice(0, 12),
      tokenHash: hashToken(rawToken),
      scope: 'read',
      expiresAt: new Date(Date.now() + 3600_000),
    })
    .returning();
  const bearer = { token: undefined, headers: { Authorization: `Bearer ${rawToken}` } };
  expect((await req('/push/preferences', bearer)).status).toBe(200);
  await expectError(
    await req('/push/preferences', {
      ...bearer,
      method: 'PATCH',
      data: { revision: 0, pushEnabled: true },
    }),
    403,
    'INSUFFICIENT_SCOPE',
  );
  for (const path of ['/push/config', '/push/subscriptions'])
    await expectError(await req(path, bearer), 403, 'FORBIDDEN');
  await db.update(apiTokens).set({ scope: 'write' }).where(eq(apiTokens.id, token!.id));
  expect(
    (
      await req('/push/preferences', {
        ...bearer,
        method: 'PATCH',
        data: { revision: 0, types: { task_assigned: false } },
      })
    ).status,
  ).toBe(200);
  for (const [path, method] of [
    ['/push/subscriptions', 'POST'],
    ['/push/subscriptions/revoke-all', 'POST'],
    [`/push/subscriptions/${randomUUID()}`, 'DELETE'],
  ])
    await expectError(await req(path!, { ...bearer, method }), 403, 'FORBIDDEN');
  await expectError(
    await req('/push/preferences', { headers: bearer.headers }),
    400,
    'AMBIGUOUS_AUTH',
  );
  await expectError(
    await req('/push/subscriptions', { method: 'POST', data: input, csrf: false }),
    403,
    'FORBIDDEN',
  );
  await expectError(
    await req('/push/preferences', {
      method: 'PATCH',
      data: { revision: 1, pushEnabled: false },
      headers: { Origin: PUSH_OTHER_ORIGIN },
    }),
    403,
    'FORBIDDEN',
  );
  await expectError(await req('/push/preferences', { token: undefined }), 401, 'UNAUTHENTICATED');
  await expectError(
    await req(`/push/subscriptions/${randomUUID()}`, { method: 'DELETE' }),
    404,
    'NOT_FOUND',
  );
  await expectError(await registerWithOversize(), 400, 'VALIDATION_ERROR');
});
function registerWithOversize() {
  return req('/push/subscriptions', {
    method: 'POST',
    data: { ...input, label: 'x'.repeat(4096) },
  });
}

it('single-session logout cancels that session across origins, preserving other sessions/devices', async () => {
  const local = await enrolled();
  const foreign = await otherOriginDevice();
  const token = randomBytes(32).toString('hex');
  await db
    .insert(sessions)
    .values({ id: hashToken(token), userId: actor.id, expiresAt: new Date(Date.now() + 3600_000) });
  input.subscription = browserSubscription();
  const otherDevice = await registerPushDevice(actor.id, hashToken(token), input);
  await seedWork(local.device.id);
  await seedWork(foreign.device.id, PUSH_OTHER_ORIGIN);
  const keep = await seedWork(otherDevice.device.id);
  expect((await req('/auth/logout', { method: 'POST' })).status).toBe(204);
  const work = await db.select().from(pushDeliveries);
  expect(
    work
      .filter((row) => row.id !== keep.id)
      .every((row) => row.state === 'cancelled' && !row.leaseToken),
  ).toBe(true);
  expect(work.find((row) => row.id === keep.id)!.state).toBe('leased');
  expect(
    (
      await db
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.id, otherDevice.device.id))
    )[0]!.revokedAt,
  ).toBeNull();
});

it.each([{ disabled: true }, { isAdmin: true }, { password: 'Test-only-password-123!' }])(
  'admin lifecycle revokes account-wide before session deletion: %o',
  async (change) => {
    const admin = await createActor({ isAdmin: true });
    const local = await enrolled();
    const foreign = await otherOriginDevice();
    await seedWork(local.device.id);
    await seedWork(foreign.device.id, PUSH_OTHER_ORIGIN);
    await updateUser(admin.id, actor.id, change);
    expect(
      (await db.select().from(pushSubscriptions)).every(
        (row) => row.revokedAt && row.sessionId === null,
      ),
    ).toBe(true);
    expect(
      (await db.select().from(pushDeliveries)).every(
        (row) => row.state === 'cancelled' && !row.leaseToken,
      ),
    ).toBe(true);
    expect(await pushPreferences(actor.id)).toMatchObject({ revision: 3 });
  },
);

it('lifecycle revocation rolls back with session deletion on transaction failure', async () => {
  const local = await enrolled();
  const delivery = await seedWork(local.device.id);
  await expect(
    db.transaction(async (tx) => {
      await revokePush(tx, actor.id);
      await tx.delete(sessions).where(eq(sessions.userId, actor.id));
      throw new Error('rollback fixture');
    }),
  ).rejects.toThrow('rollback fixture');
  expect((await db.select().from(pushSubscriptions))[0]!.revokedAt).toBeNull();
  expect(
    (await db.select().from(pushDeliveries).where(eq(pushDeliveries.id, delivery.id)))[0]!.state,
  ).toBe('leased');
  expect(await pushPreferences(actor.id)).toMatchObject({ revision: 1 });
});

it('concurrent cross-owner endpoint registration has one winner and one generic collision without transfer', async () => {
  const results = await Promise.all(
    [actor, other].map((owner) =>
      apiRequest(app, '/push/subscriptions', { token: owner.token, method: 'POST', data: input }),
    ),
  );
  expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
  const loser = results.find((response) => response.status === 409)!;
  expect(await loser.json()).toEqual({ error: { code: 'CONFLICT' } });
  const devices = await db.select().from(pushSubscriptions);
  expect(devices).toHaveLength(1);
  const winner = results[0]!.status === 200 ? actor : other;
  expect(devices[0]!.userId).toBe(winner.id);
});

it('does not log endpoint/keys/secrets from unexpected enrollment storage errors', async () => {
  vi.spyOn(dbClient, 'getDb').mockReturnValue(db);
  const sensitive = [
    input.subscription.endpoint,
    input.subscription.keys.auth,
    input.subscription.keys.p256dh,
    process.env.WEB_PUSH_VAPID_PRIVATE_KEY!,
    process.env.CRON_SECRET!,
  ];
  vi.spyOn(db, 'transaction').mockRejectedValue(new Error(sensitive.join(' ')));
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const response = await register();
  const payload = await expectError(await response, 500, 'INTERNAL_ERROR');
  const output = JSON.stringify([payload, log.mock.calls]);
  expect(output).toContain('Push enrollment storage failed');
  for (const value of sensitive) expect(output).not.toContain(value);
});

it('shell password reset uses the same account-wide atomic push revocation seam', async () => {
  const local = await enrolled();
  const foreign = await otherOriginDevice();
  await seedWork(local.device.id);
  await seedWork(foreign.device.id, PUSH_OTHER_ORIGIN);
  const output = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'server/src/db/set-password.ts', actor.email],
    {
      cwd: fileURLToPath(new URL('../../../', import.meta.url)),
      env: {
        ...process.env,
        DATABASE_URL: process.env.DATABASE_URL_TEST,
        PRISMAGE_NEW_PASSWORD: 'W2-test-password-only-123!',
      },
      encoding: 'utf8',
      stdio: 'pipe',
    },
  );
  expect(output).toBe('Password set.\n');
  expect(
    (await db.select().from(pushSubscriptions)).every(
      (row) => row.revokedAt && row.sessionId === null,
    ),
  ).toBe(true);
  expect(
    (await db.select().from(pushDeliveries)).every(
      (row) => row.state === 'cancelled' && !row.leaseToken,
    ),
  ).toBe(true);
}, 30_000);

it('stored missing types stay off; cross-origin preference writes remain one account-wide CAS', async () => {
  await patchPushPreferences(actor.id, { revision: 0, types: { task_status_changed: true } });
  await db
    .delete(notificationTypePreferences)
    .where(
      and(
        eq(notificationTypePreferences.userId, actor.id),
        eq(notificationTypePreferences.type, 'task_assigned'),
      ),
    );
  expect(await pushPreferences(actor.id)).toMatchObject({
    revision: 1,
    types: { task_assigned: false },
  });
  vi.stubEnv('APP_URL', PUSH_OTHER_ORIGIN);
  expect(
    await patchPushPreferences(actor.id, { revision: 1, types: { task_assigned: true } }),
  ).toMatchObject({ revision: 2 });
  vi.stubEnv('APP_URL', PUSH_TEST_ORIGIN);
  expect(await pushPreferences(actor.id)).toMatchObject({
    revision: 2,
    types: { task_assigned: true },
  });
});

it('requires explicit Enable to rebind to another live session; cancels old leases and rejects stale acknowledgement', async () => {
  const first = await enrolled();
  const work = await seedWork(first.device.id);
  const token = randomBytes(32).toString('hex');
  await db
    .insert(sessions)
    .values({ id: hashToken(token), userId: actor.id, expiresAt: new Date(Date.now() + 3600_000) });
  input.intent = 'confirm';
  input.bindingId = first.bindingId;
  await expect(registerPushDevice(actor.id, hashToken(token), input)).rejects.toMatchObject({
    code: 'CONFLICT',
  });
  input.intent = 'enable';
  input.bindingId = null;
  const rebound = await registerPushDevice(actor.id, hashToken(token), input);
  expect(rebound.device.id).toBe(first.device.id);
  expect(rebound.bindingId).not.toBe(first.bindingId);
  expect(rebound.preferencesRevision).toBe(2);
  const staleAck = await db
    .update(pushDeliveries)
    .set({ state: 'accepted', leaseToken: null, leaseUntil: null, outcome: 'accepted' })
    .where(and(eq(pushDeliveries.id, work.id), eq(pushDeliveries.leaseToken, work.leaseToken!)))
    .returning();
  expect(staleAck).toEqual([]);
  expect((await db.select().from(pushDeliveries))[0]!.state).toBe('cancelled');
  input.revision = 2;
  input.intent = 'confirm';
  input.bindingId = rebound.bindingId;
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
  await expect(registerPushDevice(actor.id, hashToken(token), input)).rejects.toMatchObject({
    code: 'UNAUTHENTICATED',
  });
});

it('inventory caps at 200, orders active first, never trusts a foreign-owner session, and exposes no credentials', async () => {
  const first = await enrolled();
  const [source] = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.id, first.device.id));
  const old = new Date(Date.now() - 86_400_000);
  await db.insert(pushSubscriptions).values(
    Array.from({ length: 204 }, (_, index) => ({
      ...source!,
      id: randomUUID(),
      endpointHash: randomBytes(32).toString('hex'),
      createdAt: old,
      revokedAt: index === 0 ? null : old,
      sessionId: index === 0 ? hashToken(other.token) : source!.sessionId,
    })),
  );
  const response = pushDeviceListSchema.parse(await (await req('/push/subscriptions')).json());
  expect(response.items).toHaveLength(200);
  expect(response.items[0]!.id).toBe(first.device.id);
  expect(response.items.slice(1).every((row) => row.state !== 'active')).toBe(true);
});

it('late uncommitted work cannot regain consent after account/type off-on; snapshots and cutoffs remain invalid', async () => {
  await patchPushPreferences(actor.id, { revision: 0, pushEnabled: true });
  input.revision = 1;
  const device = await enrolled();
  const snapshot = await seedWork(device.device.id, PUSH_TEST_ORIGIN, 'task_assigned', 'pending');
  await db.delete(pushDeliveries).where(eq(pushDeliveries.id, snapshot.id));
  const held = await holdTransaction(
    (sql) => sql`insert into push_deliveries
    (id,user_id,notification_id,subscription_id,origin,channel_generation,type_generation,binding_id,expires_at)
    values (${snapshot.id},${actor.id},${snapshot.notificationId},${device.device.id},${PUSH_TEST_ORIGIN},${snapshot.channelGeneration},${snapshot.typeGeneration},${snapshot.bindingId},${snapshot.expiresAt})`,
  );
  try {
    await patchPushPreferences(actor.id, {
      revision: 2,
      pushEnabled: false,
      types: { task_assigned: false },
    });
    await patchPushPreferences(actor.id, {
      revision: 3,
      pushEnabled: true,
      types: { task_assigned: true },
    });
  } finally {
    await held.release();
  }
  const [late] = await db.select().from(pushDeliveries);
  const [account] = await db.select().from(notificationPreferences);
  const [type] = await db
    .select()
    .from(notificationTypePreferences)
    .where(eq(notificationTypePreferences.type, 'task_assigned'));
  const [event] = await db
    .select()
    .from(notifications)
    .where(eq(notifications.id, snapshot.notificationId));
  expect(late!.state).toBe('pending'); // Eager cancellation cannot see an uncommitted insert.
  expect(late!.channelGeneration).not.toBe(account!.generation);
  expect(late!.typeGeneration).not.toBe(type!.generation);
  expect(account!.enabledSince!.getTime()).toBeGreaterThan(event!.createdAt.getTime());
  expect(type!.enabledSince!.getTime()).toBeGreaterThan(event!.createdAt.getTime());
});

it('an enrollment waiting behind lifecycle revocation cannot rebind a deleted session', async () => {
  await enrolled();
  let release!: () => void;
  let locked!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const lifecycle = db.transaction(async (tx) => {
    await revokePush(tx, actor.id, hashToken(actor.token));
    locked();
    await gate;
    await tx.delete(sessions).where(eq(sessions.id, hashToken(actor.token)));
  });
  await ready;
  const waiting = register();
  try {
    await waitForBlocked(1);
  } finally {
    release();
  }
  await lifecycle;
  await expectError(await waiting, 409, 'CONFLICT');
  expect(
    (await db.select().from(pushSubscriptions)).every(
      (row) => row.revokedAt && row.sessionId === null,
    ),
  ).toBe(true);
});
