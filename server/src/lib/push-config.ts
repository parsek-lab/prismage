import { createHash, createECDH, ECDH, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { pushKeyIdSchema, type PushCapability, type PushScheduler } from 'shared';
import { getDb } from '../db/client';
import { settings } from '../db/schema';
import type { Db, Tx } from './audit';
import { ApiError } from './errors';

/** Server-only validated sender configuration. Never serialize this object. */
export type PushConfig = {
  origin: string;
  publicKey: string;
  privateKey: string;
  subject: string;
  keyId: string;
  allowedHosts: ReadonlySet<string>;
  cronSecret: string;
  scheduler: PushScheduler;
};

const dnsHost = (host: string) =>
  host.length <= 253 &&
  !isIP(host) &&
  !/^\d+(?:\.\d+)*$/.test(host) &&
  host.split('.').length >= 2 &&
  host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));

/** Full curve membership check, not just an encoding/length test. No network. */
export function validP256Point(value: string): boolean {
  try {
    const point = Buffer.from(value, 'base64url');
    return (
      point.length === 65 &&
      point[0] === 4 &&
      point.toString('base64url') === value &&
      ECDH.convertKey(point, 'prime256v1', undefined, undefined, 'uncompressed').equals(point)
    );
  } catch {
    return false;
  }
}

/** Origin authority is APP_URL only. HTTP loopback is restricted to isolated tests/dev. */
export function pushOrigin(env: NodeJS.ProcessEnv = process.env): string {
  try {
    const url = new URL(env.APP_URL!);
    const local =
      ['test', 'development'].includes(env.NODE_ENV ?? '') &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username ||
      url.password ||
      url.origin === 'null'
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new ApiError(503, 'PUSH_UNAVAILABLE');
  }
}

/** Namespaced heartbeat shared by capability/enqueue/dispatcher; never use the bare key. */
export function pushRuntimeKey(origin: string): string {
  return `push.runtime.v1:${createHash('sha256').update(origin).digest('hex')}`;
}

/** Dedicated bounded scheduler credential. Independent of sender readiness for correct 401/503. */
export function pushDispatchSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.CRON_SECRET;
  return value && /^[A-Za-z0-9_-]{43,128}$/.test(value) && !value.startsWith('pmg_') ? value : null;
}

export function authenticatePushDispatcher(
  authorization: string | undefined,
  cookie: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (cookie !== undefined) throw new ApiError(403, 'FORBIDDEN');
  const expected = pushDispatchSecret(env);
  const candidate =
    authorization !== undefined &&
    authorization.length <= 135 &&
    /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(authorization);
  if (
    !expected ||
    !candidate ||
    candidate[1]!.startsWith('pmg_') ||
    !timingSafeEqual(
      createHash('sha256').update(candidate[1]!).digest(),
      createHash('sha256').update(expected).digest(),
    )
  )
    throw new ApiError(401, 'UNAUTHENTICATED');
}

/** Static validation only. Invalid/disabled configuration is deliberately indistinguishable here. */
export function readPushConfig(env: NodeJS.ProcessEnv = process.env): PushConfig | null {
  if (env.PUSH_ENABLED !== 'true') return null;
  try {
    const origin = pushOrigin(env);
    const publicKey = env.WEB_PUSH_VAPID_PUBLIC_KEY!;
    const privateKey = env.WEB_PUSH_VAPID_PRIVATE_KEY!;
    if (!validP256Point(publicKey)) return null;
    if (!/^[A-Za-z0-9_-]{43}$/.test(privateKey)) return null;
    const bytes = Buffer.from(privateKey, 'base64url');
    if (bytes.length !== 32 || bytes.toString('base64url') !== privateKey) return null;
    const pair = createECDH('prime256v1');
    pair.setPrivateKey(bytes);
    if (!timingSafeEqual(pair.getPublicKey(), Buffer.from(publicKey, 'base64url'))) return null;
    const subject = env.WEB_PUSH_VAPID_SUBJECT!;
    const contact = new URL(subject);
    if (
      subject.length > 2048 ||
      !(
        (contact.protocol === 'mailto:' &&
          z.email().safeParse(contact.pathname).success &&
          !contact.search &&
          !contact.hash) ||
        (contact.protocol === 'https:' &&
          dnsHost(contact.hostname) &&
          !contact.username &&
          !contact.password &&
          !contact.hash)
      )
    )
      return null;
    const keyId = pushKeyIdSchema.parse(env.WEB_PUSH_VAPID_KEY_ID);
    const hosts = env.WEB_PUSH_ALLOWED_HOSTS?.split(',').map((host) => host.trim());
    if (
      !hosts?.length ||
      hosts.some((host) => !dnsHost(host)) ||
      new Set(hosts).size !== hosts.length
    )
      return null;
    const cronSecret = pushDispatchSecret(env);
    if (!cronSecret) return null;
    const mode = env.PUSH_SCHEDULER_MODE ?? 'disabled';
    if (!['disabled', 'manual', 'scheduled'].includes(mode)) return null;
    const interval = env.PUSH_SCHEDULER_INTERVAL_SECONDS;
    if (interval !== undefined && !/^(?:[6-9][0-9]|[12][0-9]{2}|300)$/.test(interval)) return null;
    if (mode === 'scheduled' && interval === undefined) return null;
    return {
      origin,
      publicKey,
      privateKey,
      subject,
      keyId,
      allowedHosts: new Set(hosts),
      cronSecret,
      scheduler: {
        mode: mode as PushScheduler['mode'],
        expectedIntervalSeconds: interval === undefined ? null : Number(interval),
        lastCompletedAt: null,
      },
    };
  } catch {
    return null;
  }
}

/** Public discovery only; no heartbeat writes or simulated scheduler success. */
export async function pushCapability(
  db: Db | Tx = getDb(),
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<PushCapability> {
  const config = readPushConfig(env);
  const scheduler: PushScheduler = config?.scheduler ?? {
    mode: 'disabled',
    expectedIntervalSeconds: null,
    lastCompletedAt: null,
  };
  let reason: PushCapability['reason'] =
    env.PUSH_ENABLED !== 'true' ? 'disabled' : !config ? 'configuration' : 'scheduler_unverified';
  if (config && config.scheduler.mode === 'scheduled') {
    const [row] = await db
      .select()
      .from(settings)
      .where(eq(settings.key, pushRuntimeKey(config.origin)));
    const parsed = z.strictObject({ lastCompletedAt: z.iso.datetime() }).safeParse(row?.value);
    if (parsed.success) {
      scheduler.lastCompletedAt = parsed.data.lastCompletedAt;
      const age = now.getTime() - Date.parse(parsed.data.lastCompletedAt);
      reason =
        age >= 0 && age <= config.scheduler.expectedIntervalSeconds! * 3000
          ? null
          : 'scheduler_stale';
    }
  }
  const ready = reason === null;
  return {
    ready,
    reason,
    publicKey: ready ? config!.publicKey : null,
    keyId: ready ? config!.keyId : null,
    scheduler,
  };
}

/** Canonical endpoint authority policy. DNS/pinned connection validation belongs to W3. */
export function canonicalPushEndpoint(endpoint: string, config: PushConfig): string {
  try {
    const url = new URL(endpoint);
    // Reject non-ASCII authorities rather than silently accepting IDNA transformations.
    const authority = /^https:\/\/([^/?#]+)/i.exec(endpoint)?.[1];
    if (
      !authority ||
      !/^[\x21-\x7e]+$/.test(endpoint) ||
      endpoint.length > 2048 ||
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      endpoint.includes('#') ||
      !dnsHost(url.hostname) ||
      !config.allowedHosts.has(url.hostname) ||
      authority.includes('@') ||
      authority.includes('\\') ||
      endpoint.includes('\\')
    )
      throw new Error();
    return url.href;
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR');
  }
}
