import { createECDH, randomBytes } from 'node:crypto';
import { vi } from 'vitest';
import { getDb } from '../db/client';
import { settings } from '../db/schema';
import { pushRuntimeKey } from '../lib/push-config';

export const PUSH_TEST_ORIGIN = 'https://push-w2.test.invalid';
export const PUSH_OTHER_ORIGIN = 'https://push-other.test.invalid';

/** Ephemeral test-only credentials; no provider request or production key material. */
export function pushTestConfig() {
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  const env = {
    PUSH_ENABLED: 'true',
    APP_URL: PUSH_TEST_ORIGIN,
    WEB_PUSH_VAPID_PUBLIC_KEY: pair.getPublicKey().toString('base64url'),
    WEB_PUSH_VAPID_PRIVATE_KEY: Buffer.from(
      pair.getPrivateKey().toString('hex').padStart(64, '0'),
      'hex',
    ).toString('base64url'),
    WEB_PUSH_VAPID_SUBJECT: 'mailto:push-test@example.invalid',
    WEB_PUSH_VAPID_KEY_ID: 'test-key',
    WEB_PUSH_ALLOWED_HOSTS: 'provider.test.invalid',
    CRON_SECRET: randomBytes(32).toString('base64url'),
    PUSH_SCHEDULER_MODE: 'scheduled',
    PUSH_SCHEDULER_INTERVAL_SECONDS: '60',
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  return env;
}

/** Explicit observed-heartbeat fixture, not an application heartbeat writer. */
export async function seedPushHeartbeat(origin = PUSH_TEST_ORIGIN, at = new Date()) {
  await getDb()
    .insert(settings)
    .values({ key: pushRuntimeKey(origin), value: { lastCompletedAt: at.toISOString() } })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: { lastCompletedAt: at.toISOString() } },
    });
}

export function browserSubscription(
  endpoint = `https://provider.test.invalid/${randomBytes(12).toString('hex')}`,
) {
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  return {
    endpoint,
    expirationTime: null,
    keys: {
      p256dh: pair.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  };
}
