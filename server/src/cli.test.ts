import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLI_VERSION,
  apiTokensSchema,
  createdTokenSchema,
  deviceStartedSchema,
  deviceTokenSchema,
} from 'shared';

import { createApp } from './app';
import { getDb, getSql } from './db/client';
import { apiTokens, auditLog, cliDeviceRequests, sessions, users } from './db/schema';
import { hashToken } from './lib/session';
import { seedTeam } from './test/project-access';
import * as auditModule from './lib/audit';
import { apiRequest, createActor, expectError as code } from './test/http';
import { assertEmptyDb, resetDb } from './test/db';

const db = getDb();
const app = createApp();
const origin = 'http://localhost:5174';
type Actor = { id: string; cookie: string };
const actor = (isAdmin = false): Promise<Actor> =>
  createActor({ isAdmin, values: { lastLoginAt: new Date() } });
const request = (
  path: string,
  method = 'GET',
  data?: unknown,
  auth?: Actor | string,
  headers: Record<string, string> = {},
) =>
  typeof auth === 'string'
    ? apiRequest(app, path, {
        method,
        data,
        csrf: false,
        headers: { ...headers, Authorization: `Bearer ${auth}` },
      })
    : apiRequest(app, path, {
        method,
        data,
        csrf: auth !== undefined && method !== 'GET',
        headers: auth ? { ...headers, Cookie: auth.cookie } : headers,
      });
async function token(owner: Actor, scope: 'read' | 'write' = 'read') {
  const response = await request('/tokens', 'POST', { name: 'Test token', scope }, owner);
  expect(response.status).toBe(201);
  return createdTokenSchema.parse(await response.json());
}
async function device() {
  const response = await request('/cli/device', 'POST', { clientName: 'Test machine' });
  expect(response.status).toBe(201);
  const started = deviceStartedSchema.parse(await response.json());
  return started;
}
it('prunes expired device requests when a new one starts', async () => {
  const stale = await device();
  const fresh = await device();
  await db
    .update(cliDeviceRequests)
    .set({ expiresAt: new Date(Date.now() - 1) })
    .where(eq(cliDeviceRequests.deviceCodeHash, hashToken(stale.deviceCode)));
  await device();
  const hashes = (await db.select().from(cliDeviceRequests)).map((r) => r.deviceCodeHash);
  expect(hashes).toHaveLength(2);
  expect(hashes).toContain(hashToken(fresh.deviceCode));
  expect(hashes).not.toContain(hashToken(stale.deviceCode));
});
async function agePoll(secret: string) {
  await db
    .update(cliDeviceRequests)
    .set({ lastPolledAt: new Date(Date.now() - 6000) })
    .where(eq(cliDeviceRequests.deviceCodeHash, hashToken(secret)));
}
beforeAll(assertEmptyDb);
beforeEach(() => {
  vi.stubEnv('APP_URL', origin);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await resetDb();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await getSql().end();
});

describe('personal tokens and bearer boundary', () => {
  it('creates hashes only, lists whitelisted own tokens, and revokes with secret-free audit', async () => {
    const owner = await actor();
    const other = await actor();
    const created = await token(owner);
    expect(created.token).toMatch(/^pmg_[A-Za-z0-9_-]{43}$/);
    expect(created.prefix).toBe(created.token.slice(4, 12));
    expect(new Date(created.expiresAt).getTime() - Date.now()).toBeGreaterThan(89 * 86400_000);
    const [stored] = await db.select().from(apiTokens).where(eq(apiTokens.id, created.id));
    expect(stored!.tokenHash).toBe(hashToken(created.token));
    expect(JSON.stringify(stored)).not.toContain(created.token);
    const list = apiTokensSchema.parse(
      await (await request('/tokens', 'GET', undefined, owner)).json(),
    );
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).not.toHaveProperty('tokenHash');
    expect(
      apiTokensSchema.parse(await (await request('/tokens', 'GET', undefined, other)).json()).items,
    ).toEqual([]);
    await code(
      await request(`/tokens/${created.id}`, 'DELETE', undefined, other),
      404,
      'NOT_FOUND',
    );
    expect((await request(`/tokens/${created.id}`, 'DELETE', undefined, owner)).status).toBe(204);
    await code(await request('/auth/me', 'GET', undefined, created.token), 401, 'UNAUTHENTICATED');
    const logs = await db.select().from(auditLog).where(eq(auditLog.actorId, owner.id));
    expect(logs.map((r) => r.action)).toEqual(['auth.token_create', 'auth.token_revoke']);
    expect(logs[0]!.meta).toMatchObject({
      tokenId: created.id,
      scope: 'read',
      expiresAt: created.expiresAt,
    });
    expect(JSON.stringify(logs)).not.toContain(created.token);
  });
  it('enforces expiry bounds and unknown fields without echoing secrets', async () => {
    const owner = await actor();
    for (const expiresInDays of [0, 366, 1.5])
      await code(
        await request('/tokens', 'POST', { name: 'test', scope: 'read', expiresInDays }, owner),
        400,
        'VALIDATION_ERROR',
      );
    await code(
      await request(
        '/tokens',
        'POST',
        { name: 'test', scope: 'read', secret: 'not echoed' },
        owner,
      ),
      400,
      'VALIDATION_ERROR',
    );
    expect(
      (await request('/tokens', 'POST', { name: 'max', scope: 'write', expiresInDays: 365 }, owner))
        .status,
    ).toBe(201);
  });
  it('uses current user and permissions, scopes mutations, and throttles last_used_at', async () => {
    const owner = await actor();
    await seedTeam([owner]);
    const read = await token(owner);
    const write = await token(owner, 'write');
    expect((await request('/projects', 'GET', undefined, read.token)).status).toBe(200);
    const [first] = await db.select().from(apiTokens).where(eq(apiTokens.id, read.id));
    expect(first!.lastUsedAt).not.toBeNull();
    await request('/auth/me', 'GET', undefined, read.token);
    const [second] = await db.select().from(apiTokens).where(eq(apiTokens.id, read.id));
    expect(second!.lastUsedAt).toEqual(first!.lastUsedAt);
    await db
      .update(apiTokens)
      .set({ lastUsedAt: new Date(Date.now() - 3601_000) })
      .where(eq(apiTokens.id, read.id));
    await request('/auth/me', 'GET', undefined, read.token);
    const [third] = await db.select().from(apiTokens).where(eq(apiTokens.id, read.id));
    expect(third!.lastUsedAt!.getTime()).toBeGreaterThan(Date.now() - 1000);
    await code(
      await request('/projects', 'POST', { name: 'No' }, read.token),
      403,
      'INSUFFICIENT_SCOPE',
    );
    await code(
      await request('/cli/device', 'POST', { clientName: 'No' }, read.token),
      403,
      'INSUFFICIENT_SCOPE',
    );
    const created = await request('/projects', 'POST', { name: 'CLI project' }, write.token);
    expect(created.status).toBe(201);
    const cookieList = await (await request('/projects', 'GET', undefined, owner)).json();
    expect(await (await request('/projects', 'GET', undefined, read.token)).json()).toEqual(
      cookieList,
    );
    expect((await request('/projects', 'HEAD', undefined, read.token)).status).toBe(200);
  });
  it('returns 401 for expired, revoked, disabled and malformed bearer credentials', async () => {
    const owner = await actor();
    const created = await token(owner);
    await db
      .update(apiTokens)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(apiTokens.id, created.id));
    await code(await request('/projects', 'GET', undefined, created.token), 401, 'UNAUTHENTICATED');
    await db
      .update(apiTokens)
      .set({ expiresAt: new Date(Date.now() + 10000), revokedAt: new Date() })
      .where(eq(apiTokens.id, created.id));
    await code(await request('/projects', 'GET', undefined, created.token), 401, 'UNAUTHENTICATED');
    await db.update(apiTokens).set({ revokedAt: null }).where(eq(apiTokens.id, created.id));
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, owner.id));
    await code(await request('/projects', 'GET', undefined, created.token), 401, 'UNAUTHENTICATED');
    await db.update(users).set({ status: 'active' }).where(eq(users.id, owner.id));
    expect((await request('/projects', 'GET', undefined, created.token)).status).toBe(200);
    await code(await request('/projects', 'GET', undefined, 'pmg_invalid'), 401, 'UNAUTHENTICATED');
  });
  it('rejects ambiguity, bearer token administration/OAuth and keeps cookie CSRF', async () => {
    const owner = await actor();
    const created = await token(owner, 'write');
    await code(
      await request('/projects', 'GET', undefined, created.token, { Cookie: owner.cookie }),
      400,
      'AMBIGUOUS_AUTH',
    );
    for (const path of [
      '/tokens',
      `/tokens/${created.id}`,
      `/users/${owner.id}/tokens`,
      `/users/${owner.id}/tokens/${created.id}`,
      '/auth/google',
      '/auth/google/callback',
    ])
      await code(await request(path, 'GET', undefined, created.token), 403, 'FORBIDDEN');
    await code(
      await request('/tokens', 'POST', { name: 'no', scope: 'write' }, created.token),
      403,
      'FORBIDDEN',
    );
    await code(
      await request('/tokens', 'POST', { name: 'no', scope: 'read' }, owner, {
        'X-Requested-With': '',
      }),
      403,
      'FORBIDDEN',
    );
    await code(
      await request('/tokens', 'POST', { name: 'no', scope: 'read' }, owner, {
        Origin: 'https://evil.invalid',
      }),
      403,
      'FORBIDDEN',
    );
    await code(
      await request(
        '/cli/device/approve',
        'POST',
        { userCode: 'BCDF-GHJK', scope: 'write' },
        created.token,
      ),
      403,
      'FORBIDDEN',
    );
  });
  it('allows normal users to list/create tokens and approve a CLI device', async () => {
    const user = await actor();
    expect((await request('/tokens', 'GET', undefined, user)).status).toBe(200);
    await token(user);
    const started = await device();
    expect(
      (await request(`/cli/device?userCode=${started.userCode}`, 'GET', undefined, user)).status,
    ).toBe(200);
    expect(
      (
        await request(
          '/cli/device/approve',
          'POST',
          { userCode: started.userCode, scope: 'read' },
          user,
        )
      ).status,
    ).toBe(204);
  });
  it('limits listing and revocation of other users to admins', async () => {
    const owner = await actor();
    const other = await actor();
    const admin = await actor(true);
    const created = await token(owner);
    await code(
      await request(`/users/${owner.id}/tokens`, 'GET', undefined, other),
      403,
      'FORBIDDEN',
    );
    await code(
      await request(`/users/${owner.id}/tokens/${created.id}`, 'DELETE', undefined, other),
      403,
      'FORBIDDEN',
    );
    expect(
      apiTokensSchema.parse(
        await (await request(`/users/${owner.id}/tokens`, 'GET', undefined, admin)).json(),
      ).items[0]!.id,
    ).toBe(created.id);
    expect(
      (await request(`/users/${owner.id}/tokens/${created.id}`, 'DELETE', undefined, admin)).status,
    ).toBe(204);
  });
  it.each([{ isAdmin: true }, { disabled: true }])(
    'revokes tokens and sessions transactionally on lifecycle changes: %j',
    async (change) => {
      const admin = await actor(true);
      const owner = await actor();
      const created = await token(owner);
      expect((await request(`/users/${owner.id}`, 'PATCH', change, admin)).status).toBe(200);
      const [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, created.id));
      expect(row!.revokedAt).not.toBeNull();
      expect(await db.select().from(sessions).where(eq(sessions.userId, owner.id))).toEqual([]);
      await code(
        await request('/auth/me', 'GET', undefined, created.token),
        401,
        'UNAUTHENTICATED',
      );
    },
  );
  it('rolls back creation, revocation and admin changes if audit fails', async () => {
    const owner = await actor();
    const admin = await actor(true);
    const created = await token(owner);
    vi.spyOn(auditModule, 'audit').mockRejectedValue(new Error('Audit unavailable'));
    await code(
      await request('/tokens', 'POST', { name: 'rolled back', scope: 'read' }, owner),
      500,
      'INTERNAL_ERROR',
    );
    await code(
      await request(`/tokens/${created.id}`, 'DELETE', undefined, owner),
      500,
      'INTERNAL_ERROR',
    );
    await code(
      await request(`/users/${owner.id}`, 'PATCH', { isAdmin: true }, admin),
      500,
      'INTERNAL_ERROR',
    );
    expect(await db.select().from(apiTokens).where(eq(apiTokens.userId, owner.id))).toHaveLength(1);
    expect(
      (await db.select().from(apiTokens).where(eq(apiTokens.id, created.id)))[0]!.revokedAt,
    ).toBeNull();
    expect((await db.select().from(users).where(eq(users.id, owner.id)))[0]!.isAdmin).toBe(false);
  });
  it.each(['read', 'write'] as const)(
    'self-revokes exactly the presented %s token with no body/cookie',
    async (scope) => {
      const owner = await actor();
      const created = await token(owner, scope);
      const other = await token(owner);
      await code(await request('/cli/logout', 'POST', {}, created.token), 400, 'VALIDATION_ERROR');
      await code(await request('/cli/logout', 'POST', undefined, owner), 401, 'UNAUTHENTICATED');
      await code(
        await request('/cli/logout', 'POST', undefined, created.token, { Cookie: 'other=value' }),
        401,
        'UNAUTHENTICATED',
      );
      expect((await request('/cli/logout', 'POST', undefined, created.token)).status).toBe(204);
      await code(
        await request('/auth/me', 'GET', undefined, created.token),
        401,
        'UNAUTHENTICATED',
      );
      expect((await request('/auth/me', 'GET', undefined, other.token)).status).toBe(200);
      expect(
        await db
          .select()
          .from(auditLog)
          .where(
            and(eq(auditLog.action, 'auth.token_revoke'), eq(auditLog.resourceId, created.id)),
          ),
      ).toHaveLength(1);
    },
  );
});

describe('device login', () => {
  it('previews, approves case-insensitively, consumes once and audits without codes', async () => {
    const owner = await actor();
    const started = await device();
    expect(started.verificationUriComplete).toBe(`${origin}/cli/activate?code=${started.userCode}`);
    expect(
      (
        await request(
          `/cli/device?userCode=${started.userCode.toLowerCase()}`,
          'GET',
          undefined,
          owner,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await request(
          '/cli/device/approve',
          'POST',
          {
            userCode: started.userCode.replace('-', '').toLowerCase(),
            scope: 'write',
            expiresInDays: 30,
          },
          owner,
        )
      ).status,
    ).toBe(204);
    const response = deviceTokenSchema.parse(
      await (await request('/cli/token', 'POST', { deviceCode: started.deviceCode })).json(),
    );
    expect(response.scope).toBe('write');
    expect(response.user.email).toContain('@test.invalid');
    expect((await request('/auth/me', 'GET', undefined, response.token)).status).toBe(200);
    await code(
      await request('/cli/token', 'POST', { deviceCode: started.deviceCode }),
      400,
      'expired_token',
    );
    const logs = await db.select().from(auditLog).where(eq(auditLog.actorId, owner.id));
    expect(logs.map((r) => r.action)).toEqual(['auth.device_approve', 'auth.token_create']);
    const serialized = JSON.stringify(logs);
    for (const secret of [
      started.deviceCode,
      started.userCode,
      started.userCode.replace('-', ''),
      response.token,
    ])
      expect(serialized).not.toContain(secret);
    expect((await db.select().from(apiTokens).where(eq(apiTokens.userId, owner.id)))[0]!.name).toBe(
      'CLI on Test machine',
    );
  });
  it('returns pending and persists poll timestamps for slow_down', async () => {
    const started = await device();
    await code(
      await request('/cli/token', 'POST', { deviceCode: started.deviceCode }),
      400,
      'authorization_pending',
    );
    await code(
      await request('/cli/token', 'POST', { deviceCode: started.deviceCode }),
      400,
      'slow_down',
    );
    await agePoll(started.deviceCode);
    await code(
      await request('/cli/token', 'POST', { deviceCode: started.deviceCode }),
      400,
      'authorization_pending',
    );
  });
  it('denies, expires and masks unknown codes', async () => {
    const owner = await actor();
    const started = await device();
    expect(
      (await request('/cli/device/deny', 'POST', { userCode: started.userCode }, owner)).status,
    ).toBe(204);
    await code(
      await request('/cli/token', 'POST', { deviceCode: started.deviceCode }),
      400,
      'access_denied',
    );
    await db
      .update(cliDeviceRequests)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(cliDeviceRequests.deviceCodeHash, hashToken(started.deviceCode)));
    const expired = await request('/cli/token', 'POST', { deviceCode: started.deviceCode });
    const unknown = await request('/cli/token', 'POST', { deviceCode: 'not-a-real-code' });
    expect(expired.status).toBe(unknown.status);
    expect(await expired.json()).toEqual(await unknown.json());
    const expiredPreview = await request(
      `/cli/device?userCode=${started.userCode}`,
      'GET',
      undefined,
      owner,
    );
    const unknownPreview = await request('/cli/device?userCode=BCDF-GHJK', 'GET', undefined, owner);
    expect(await expiredPreview.json()).toEqual(await unknownPreview.json());
  });
  it('requires session and CSRF for decisions, never approves twice, and rejects a disabled user at redemption', async () => {
    const owner = await actor();
    const started = await device();
    const input = { userCode: started.userCode, scope: 'read' };
    await code(
      await request('/cli/device/approve', 'POST', input, owner, { 'X-Requested-With': '' }),
      403,
      'FORBIDDEN',
    );
    expect((await request('/cli/device/approve', 'POST', input, owner)).status).toBe(204);
    await code(await request('/cli/device/approve', 'POST', input, owner), 400, 'expired_token');
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, owner.id));
    await code(
      await request('/cli/token', 'POST', { deviceCode: started.deviceCode }),
      400,
      'access_denied',
    );
  });
  it('rolls back device approval and redemption when audit fails', async () => {
    const owner = await actor();
    const started = await device();
    const input = { userCode: started.userCode, scope: 'read' };
    const failure = vi
      .spyOn(auditModule, 'audit')
      .mockRejectedValue(new Error('Audit unavailable'));
    await code(await request('/cli/device/approve', 'POST', input, owner), 500, 'INTERNAL_ERROR');
    expect(
      (
        await db
          .select()
          .from(cliDeviceRequests)
          .where(eq(cliDeviceRequests.deviceCodeHash, hashToken(started.deviceCode)))
      )[0]!.status,
    ).toBe('pending');
    failure.mockRestore();
    expect((await request('/cli/device/approve', 'POST', input, owner)).status).toBe(204);
    vi.spyOn(auditModule, 'audit').mockRejectedValue(new Error('Audit unavailable'));
    await code(
      await request('/cli/token', 'POST', { deviceCode: started.deviceCode }),
      500,
      'INTERNAL_ERROR',
    );
    expect(
      (
        await db
          .select()
          .from(cliDeviceRequests)
          .where(eq(cliDeviceRequests.deviceCodeHash, hashToken(started.deviceCode)))
      )[0]!.status,
    ).toBe('approved');
    expect(await db.select().from(apiTokens).where(eq(apiTokens.userId, owner.id))).toEqual([]);
  });
  it('returns public version without credentials', async () => {
    expect(await (await request('/cli/version')).json()).toEqual({ version: CLI_VERSION });
  });
});
