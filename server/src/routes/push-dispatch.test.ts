import { like } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createApp, MAX_BODY_BYTES } from '../app';
import { getDb, getSql } from '../db/client';
import { settings } from '../db/schema';
import { authenticatePushDispatcher, pushCapability } from '../lib/push-config';
import { assertEmptyDb, resetDb } from '../test/db';
import { pushTestConfig } from '../test/push';

const app = createApp();
const db = getDb();
const path = '/api/internal/push/dispatch';
const request = (headers: Record<string, string> = {}, suffix = '', method = 'GET') =>
  app.request(path + suffix, {
    method,
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}`, ...headers },
  });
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

it('exact GET authenticates dedicated secret before pmg_ parser, retains no-store and bootstraps only later readiness', async () => {
  expect((await pushCapability()).ready).toBe(false);
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({
    claimed: 0,
    accepted: 0,
    retried: 0,
    terminal: 0,
    budgetExhausted: false,
  });
  expect((await pushCapability()).ready).toBe(true);
});

it.each(['', 'prismage_session=anything', 'unrelated_cookie=anything'])(
  'rejects ANY Cookie header including %j before scheduler authentication',
  async (Cookie) => {
    const response = await request({ Cookie, Authorization: 'Bearer pmg_invalid' });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  },
);

it.each([
  '',
  'Basic anything',
  'Bearer wrong',
  'Bearer ' + 'x'.repeat(43),
  'Bearer pmg_' + 'x'.repeat(43),
  'Bearer ' + 'x'.repeat(10000),
  'bearer ' + 'x'.repeat(43),
])('rejects missing/wrong/unbounded/ordinary API token auth: %s', async (Authorization) => {
  const response = await request({ Authorization });
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
  expect((await pushCapability()).ready).toBe(false);
});

it('rejects absent or invalid configured scheduler secret, never falls back to ordinary token auth', async () => {
  expect(() => authenticatePushDispatcher(undefined, undefined, {})).toThrow();
  for (const secret of ['', 'short', 'pmg_' + 'x'.repeat(43)]) {
    vi.stubEnv('CRON_SECRET', secret);
    expect((await request()).status).toBe(401);
  }
});

it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'])(
  'other exact-path method %s returns 404, no user auth/CSRF bypass handler',
  async (method) => {
    expect((await request({ Cookie: 'any=thing' }, '', method)).status).toBe(404);
  },
);

it.each(['?a=1', '?', '?secret=hidden'])(
  'rejects query %s with authenticated empty-body contract',
  async (suffix) => {
    const response = await request({}, suffix);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  },
);

it('rejects declared body or transfer encoding; normal safe global size limit remains ahead of handler', async () => {
  expect((await request({ 'Content-Length': '1' })).status).toBe(400);
  expect((await request({ 'Transfer-Encoding': 'chunked' })).status).toBe(400);
  // Fetch GET has no body: declared bytes violate the empty-body contract, not actual size.
  expect((await request({ 'Content-Length': String(MAX_BODY_BYTES + 1) })).status).toBe(400);
  const oversized = await app.request(path, {
    method: 'POST',
    headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) },
    body: 'x',
  });
  expect(oversized.status).toBe(413);
});

it.each(['/child', '/', '-suffix'])(
  'does not exempt prefix lookalike %s from ordinary authentication/CSRF stack',
  async (suffix) => {
    expect((await request({}, suffix)).status).toBe(401);
    expect((await app.request(path + suffix, { method: 'POST' })).status).toBe(403);
  },
);

it('valid infrastructure auth with disabled/broken sender config returns safe 503, no heartbeat', async () => {
  vi.stubEnv('PUSH_ENABLED', 'false');
  const response = await request();
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: { code: 'PUSH_UNAVAILABLE' } });
  expect(
    await db.select().from(settings).where(like(settings.key, 'push.runtime.v1%')),
  ).toHaveLength(0);
});
