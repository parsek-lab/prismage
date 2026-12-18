import { eq, like } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { pushCapabilitySchema } from 'shared';
import { getDb, getSql } from '../db/client';
import { settings } from '../db/schema';
import { assertEmptyDb, resetDb } from '../test/db';
import {
  PUSH_OTHER_ORIGIN,
  PUSH_TEST_ORIGIN,
  pushTestConfig,
  seedPushHeartbeat,
} from '../test/push';
import {
  pushCapability,
  pushOrigin,
  pushRuntimeKey,
  readPushConfig,
  validP256Point,
} from './push-config';

const db = getDb();
beforeAll(assertEmptyDb);
beforeEach(() => {
  pushTestConfig();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await resetDb();
  await db.delete(settings).where(like(settings.key, 'push.runtime.v1%'));
});
afterAll(async () => {
  await getSql().end();
});

it('disabled/default config fails closed without any DB query or public credentials', async () => {
  const invalidDb = new Proxy(
    {},
    {
      get: () => {
        throw new Error('must not query');
      },
    },
  ) as typeof db;
  const capability = await pushCapability(invalidDb, {});
  expect(capability).toEqual({
    ready: false,
    reason: 'disabled',
    publicKey: null,
    keyId: null,
    scheduler: { mode: 'disabled', expectedIntervalSeconds: null, lastCompletedAt: null },
  });
  expect(await pushCapability(invalidDb, { PUSH_ENABLED: 'true' })).toMatchObject({
    reason: 'configuration',
    publicKey: null,
  });
  expect(readPushConfig({ PUSH_ENABLED: 'TRUE' })).toBeNull();
});

it('reads only current-origin observed completion; absent/manual/stale/future heartbeat never becomes ready', async () => {
  expect((await pushCapability()).reason).toBe('scheduler_unverified');
  await seedPushHeartbeat(PUSH_OTHER_ORIGIN);
  expect((await pushCapability()).reason).toBe('scheduler_unverified');
  await db
    .insert(settings)
    .values({ key: 'push.runtime.v1', value: { lastCompletedAt: new Date().toISOString() } });
  expect((await pushCapability()).reason).toBe('scheduler_unverified');
  const now = new Date();
  await seedPushHeartbeat(PUSH_TEST_ORIGIN, now);
  const ready = pushCapabilitySchema.parse(await pushCapability(db, process.env, now));
  expect(ready).toMatchObject({
    ready: true,
    reason: null,
    publicKey: process.env.WEB_PUSH_VAPID_PUBLIC_KEY,
    keyId: 'test-key',
  });
  expect(JSON.stringify(ready)).not.toContain(process.env.WEB_PUSH_VAPID_PRIVATE_KEY);
  expect(JSON.stringify(ready)).not.toContain(process.env.CRON_SECRET);
  expect((await pushCapability(db, process.env, new Date(now.getTime() + 180_001))).reason).toBe(
    'scheduler_stale',
  );
  expect((await pushCapability(db, process.env, new Date(now.getTime() - 1))).reason).toBe(
    'scheduler_stale',
  );
  vi.stubEnv('PUSH_SCHEDULER_MODE', 'manual');
  expect((await pushCapability()).reason).toBe('scheduler_unverified');
  vi.stubEnv('PUSH_SCHEDULER_MODE', 'scheduled');
  vi.stubEnv('APP_URL', PUSH_OTHER_ORIGIN);
  await db.delete(settings).where(eq(settings.key, pushRuntimeKey(PUSH_OTHER_ORIGIN)));
  expect((await pushCapability()).reason).toBe('scheduler_unverified');
});

it.each([
  [
    'WEB_PUSH_VAPID_PUBLIC_KEY',
    Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url'),
  ],
  ['WEB_PUSH_VAPID_PRIVATE_KEY', 'A'.repeat(43)],
  ['WEB_PUSH_VAPID_SUBJECT', 'http://example.invalid/contact'],
  ['WEB_PUSH_VAPID_SUBJECT', 'mailto:'],
  ['WEB_PUSH_VAPID_KEY_ID', 'bad key'],
  ['WEB_PUSH_ALLOWED_HOSTS', '*.example.invalid'],
  ['WEB_PUSH_ALLOWED_HOSTS', '127.0.0.1'],
  ['WEB_PUSH_ALLOWED_HOSTS', 'provider.test.invalid,'],
  ['WEB_PUSH_ALLOWED_HOSTS', 'provider.test.invalid,provider.test.invalid'],
  ['WEB_PUSH_ALLOWED_HOSTS', 'provider.test.invalid:443'],
  ['CRON_SECRET', 'pmg_' + 'x'.repeat(43)],
  ['CRON_SECRET', 'short'],
  ['PUSH_SCHEDULER_MODE', 'pretend'],
  ['PUSH_SCHEDULER_INTERVAL_SECONDS', '59'],
  ['PUSH_SCHEDULER_INTERVAL_SECONDS', '301'],
  ['PUSH_SCHEDULER_INTERVAL_SECONDS', '060'],
  ['APP_URL', 'http://public.test.invalid'],
  ['APP_URL', 'https://user:pass@example.invalid'],
])('invalid %s fails closed with sanitized capability', async (name, value) => {
  vi.stubEnv(name, value);
  expect(readPushConfig()).toBeNull();
  expect(await pushCapability()).toMatchObject({
    ready: false,
    reason: 'configuration',
    publicKey: null,
    keyId: null,
  });
});

it('validates matching keypair and full curve; canonical origin is independent of APP_URL path', () => {
  expect(validP256Point(process.env.WEB_PUSH_VAPID_PUBLIC_KEY!)).toBe(true);
  expect(
    validP256Point(Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url')),
  ).toBe(false);
  expect(validP256Point('malformed')).toBe(false);
  const previous = process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
  pushTestConfig();
  vi.stubEnv('WEB_PUSH_VAPID_PRIVATE_KEY', previous);
  expect(readPushConfig()).toBeNull();
  expect(pushOrigin({ APP_URL: 'https://EXAMPLE.invalid:443/path?q=1#x' })).toBe(
    'https://example.invalid',
  );
  expect(pushOrigin({ APP_URL: 'http://localhost:5274', NODE_ENV: 'test' })).toBe(
    'http://localhost:5274',
  );
  expect(() => pushOrigin({ APP_URL: 'http://localhost:5274', NODE_ENV: 'production' })).toThrow();
});
