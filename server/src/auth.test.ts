import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminUsersSchema, meSchema, memberUsersSchema, userSchema } from 'shared';

const oauth = vi.hoisted(() => ({
  validate: vi.fn(),
  decode: vi.fn(),
  authorize: vi.fn(),
  constructor: vi.fn(),
}));
vi.mock('arctic', async (original) => {
  const actual = await original<typeof import('arctic')>();
  return {
    ...actual,
    decodeIdToken: oauth.decode,
    Google: class {
      constructor(...args: unknown[]) {
        oauth.constructor(...args);
      }
      createAuthorizationURL(...args: unknown[]) {
        oauth.authorize(...args);
        return new URL('https://accounts.google.com/mock');
      }
      validateAuthorizationCode(...args: unknown[]) {
        return oauth.validate(...args);
      }
    },
  };
});

import { createApp } from './app';
import { getDb, getSql } from './db/client';
import { auditLog, sessions, users } from './db/schema';
import * as auditModule from './lib/audit';
import { hashToken } from './lib/session';
import { apiRequest, createActor, expectError as expectCode } from './test/http';
import { assertEmptyDb, resetDb } from './test/db';

const db = getDb();
const app = createApp();
const origin = 'http://localhost:5174';
const adminEmail = 'bootstrap@auth-test.invalid';
const flowCookie = 'prismage_oauth_state=state-value; prismage_oauth_verifier=verifier-value';
const claims = () => ({
  iss: 'https://accounts.google.com',
  aud: 'mock-client-id',
  exp: Date.now() / 1000 + 600,
  sub: 'google-subject',
  email: 'login@auth-test.invalid',
  email_verified: true,
  name: 'Test User',
  picture: 'https://example.invalid/avatar',
});
let identity: ReturnType<typeof claims>;

const fixture = (isAdmin = true, status: 'active' | 'invited' | 'disabled' = 'active') =>
  createActor({
    isAdmin,
    status,
    values: {
      name: isAdmin ? 'Admin user' : 'Normal user',
      lastLoginAt: status === 'invited' ? null : new Date(),
    },
  });
const request = (
  path: string,
  method = 'GET',
  token?: string,
  data?: unknown,
  headers: Record<string, string> = {},
) =>
  apiRequest(app, path, { method, token, data, headers, csrf: !['GET', 'HEAD'].includes(method) });
async function callback(query = 'state=state-value&code=secret-code', cookie = flowCookie) {
  return app.request(`/api/auth/google/callback?${query}`, { headers: { Cookie: cookie } });
}
function sessionFrom(response: Response): string {
  const token = /prismage_session=([a-f0-9]{64})/.exec(
    response.headers.get('set-cookie') ?? '',
  )?.[1];
  if (!token) throw new Error('Missing session cookie');
  return token;
}
async function inviteForLogin(
  isAdmin = false,
  status: 'invited' | 'active' | 'disabled' = 'invited',
) {
  const [row] = await db
    .insert(users)
    .values({ email: identity.email.trim().toLowerCase(), isAdmin, status })
    .returning();
  if (!row) throw new Error('Fixture insert failed');
  return row;
}

beforeAll(async () => {
  await assertEmptyDb();
});
beforeEach(() => {
  vi.stubEnv('APP_URL', origin);
  vi.stubEnv('GOOGLE_CLIENT_ID', 'mock-client-id');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'mock-client-secret');
  vi.stubEnv('INITIAL_ADMIN_EMAIL', adminEmail);
  identity = claims();
  oauth.validate.mockResolvedValue({ idToken: () => 'mock-id-token' });
  oauth.decode.mockImplementation(() => identity);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  oauth.validate.mockReset();
  oauth.decode.mockReset();
  oauth.authorize.mockReset();
  oauth.constructor.mockReset();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

describe('OAuth flow (arctic boundary mocked)', () => {
  it('starts PKCE with the fixed callback origin and flow cookie flags', async () => {
    const response = await request('/auth/google');
    expect(response.status).toBe(302);
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(3);
    for (const cookie of cookies) {
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Path=/');
      expect(cookie).toContain('Max-Age=600');
      expect(cookie).not.toContain('Domain=');
      expect(cookie).not.toContain('Secure');
    }
    expect(oauth.authorize).toHaveBeenCalledWith(expect.any(String), expect.any(String), [
      'openid',
      'email',
      'profile',
    ]);
    expect(oauth.constructor).toHaveBeenCalledWith(
      'mock-client-id',
      'mock-client-secret',
      `${origin}/api/auth/google/callback`,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('denies uninvited accounts and records a secret-free failed event', async () => {
    const response = await callback();
    expect(response.headers.get('location')).toBe('/login?error=not_invited');
    expect(await db.select().from(users)).toHaveLength(0);
    const [event] = await db.select().from(auditLog);
    expect(event).toMatchObject({
      actorId: null,
      action: 'auth.login',
      resourceId: null,
      meta: {},
    });
  });
  it('activates an invited member, normalizes email, fills profile and stores only a hash', async () => {
    identity.email = '  LOGIN@auth-test.invalid  ';
    const user = await inviteForLogin();
    const response = await callback();
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/');
    const token = sessionFrom(response);
    const [updated] = await db.select().from(users).where(eq(users.id, user.id));
    expect(updated).toMatchObject({
      status: 'active',
      googleSub: identity.sub,
      name: identity.name,
      avatarUrl: identity.picture,
    });
    expect(updated?.lastLoginAt).toBeInstanceOf(Date);
    const [session] = await db.select().from(sessions);
    expect(session?.id).toBe(hashToken(token));
    expect(session?.id).not.toBe(token);
    expect(oauth.validate).toHaveBeenCalledWith('secret-code', 'verifier-value');
    expect(oauth.decode).toHaveBeenCalledWith('mock-id-token');
    const cookies = response.headers.getSetCookie();
    expect(cookies.filter((s) => s.includes('Max-Age=0'))).toHaveLength(2);
    expect(cookies.find((s) => s.startsWith('prismage_session='))).toContain('Max-Age=2592000');
    const me = await request('/auth/me', 'GET', token);
    expect(me.status).toBe(200);
    expect(Object.keys(meSchema.parse(await me.json())).sort()).toEqual(
      ['id', 'email', 'name', 'avatarUrl', 'isAdmin', 'locale', 'theme'].sort(),
    );
  });
  it('keeps a self-edited name and uploaded avatar on later Google logins', async () => {
    const user = await inviteForLogin(false, 'active');
    const own = { name: 'Own name', avatarUrl: `/api/users/${user.id}/avatar/x.png` };
    await db
      .update(users)
      .set({ ...own, lastLoginAt: new Date() })
      .where(eq(users.id, user.id));
    expect((await callback()).status).toBe(302);
    const [updated] = await db.select().from(users).where(eq(users.id, user.id));
    expect(updated).toMatchObject({ ...own, googleSub: identity.sub });
  });
  it('preserves only a local CLI activation target through OAuth', async () => {
    await inviteForLogin();
    const target = '/cli/activate?code=BCDF-GHJK&scope=read&days=90';
    const response = await callback(
      'state=state-value&code=secret-code',
      `${flowCookie}; prismage_oauth_return=${encodeURIComponent(target)}`,
    );
    expect(response.headers.get('location')).toBe(target);
    const external = await callback(
      'state=state-value&code=secret-code',
      `${flowCookie}; prismage_oauth_return=${encodeURIComponent('https://evil.invalid')}`,
    );
    expect(external.headers.get('location')).toBe('/');
  });
  const notificationId = '3f2b8c1e-9d4a-4e7b-8a61-5c0d2e9f7a14';
  const notificationTarget = `/?notification=${notificationId}`;
  it.each([
    ['root', '/', '/'],
    ['notification deep link', notificationTarget, notificationTarget],
    ['external origin', `https://evil.invalid${notificationTarget}`, '/'],
    ['protocol-relative', `//evil.invalid${notificationTarget}`, '/'],
    ['extra query', `${notificationTarget}&next=https://evil.invalid`, '/'],
    ['leading extra query', `/?x=1&notification=${notificationId}`, '/'],
    ['fragment', `${notificationTarget}#x`, '/'],
    [
      'uppercase UUID',
      notificationTarget.toUpperCase().replace('?NOTIFICATION', '?notification'),
      '/',
    ],
    ['non-UUID', '/?notification=abc', '/'],
    ['nil-shaped invalid UUID', '/?notification=00000000-0000-0000-0000-00000000000g', '/'],
    ['encoded ID', `/?notification=${notificationId.replaceAll('-', '%2d')}`, '/'],
    ['path suffix', `/x${notificationTarget}`, '/'],
    ['trailing slash path', `//?notification=${notificationId}`, '/'],
    ['backslash', `/\\?notification=${notificationId}`, '/'],
    ['control character', `${notificationTarget}\r\nSet-Cookie: x=1`, '/'],
    ['trailing space', `${notificationTarget} `, '/'],
    ['other app path', '/admin/users', '/'],
  ])(
    'only returns to %s through the OAuth cookie when allowed',
    async (_name, target, expected) => {
      await inviteForLogin();
      const response = await callback(
        'state=state-value&code=secret-code',
        `${flowCookie}; prismage_oauth_return=${encodeURIComponent(target)}`,
      );
      expect(response.headers.get('location')).toBe(expected);
    },
  );
  it('stores only an allowed notification deep link when the OAuth flow starts', async () => {
    const stored = async (next: string) => {
      const response = await request(`/auth/google?next=${encodeURIComponent(next)}`);
      const cookie = response.headers
        .getSetCookie()
        .find((value) => value.startsWith('prismage_oauth_return='));
      return decodeURIComponent(/^prismage_oauth_return=([^;]*)/.exec(cookie ?? '')![1]!);
    };
    expect(await stored(notificationTarget)).toBe(notificationTarget);
    expect(await stored('/cli/activate?code=BCDF-GHJK')).toBe('/cli/activate?code=BCDF-GHJK');
    expect(await stored(`${notificationTarget}&x=1`)).toBe('/');
    expect(await stored(`https://evil.invalid${notificationTarget}`)).toBe('/');
  });
  it('keeps the deep link across a failed login without widening it', async () => {
    const failed = await callback(
      'state=state-value&code=secret-code',
      `${flowCookie}; prismage_oauth_return=${encodeURIComponent(notificationTarget)}`,
    );
    expect(failed.headers.get('location')).toBe(
      `/login?error=not_invited&next=${encodeURIComponent(notificationTarget)}`,
    );
    const widened = await callback(
      'state=state-value&code=secret-code',
      `${flowCookie}; prismage_oauth_return=${encodeURIComponent(`${notificationTarget}&x=1`)}`,
    );
    expect(widened.headers.get('location')).toBe('/login?error=not_invited');
  });
  it('activates invited users without implicit project access', async () => {
    await inviteForLogin(false);
    const token = sessionFrom(await callback());
    expect(await (await request('/projects', 'GET', token)).json()).toEqual({ items: [] });
  });
  it.each([
    ['email_verified', false],
    ['iss', 'https://evil.invalid'],
    ['iss', ['accounts.google.com']],
    ['aud', 'foreign-client'],
    ['exp', 0],
    ['exp', '99999999999'],
    ['sub', null],
    ['email', null],
  ])('rejects invalid claim %s=%s', async (key, value) => {
    Object.assign(identity, { [key]: value });
    const response = await callback();
    expect(response.headers.get('location')).toBe('/login?error=invalid_token');
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect(response.headers.getSetCookie().filter((s) => s.includes('Max-Age=0'))).toHaveLength(2);
  });
  it.each([
    ['state=wrong&code=x', flowCookie],
    ['code=x', flowCookie],
    ['state=state-value', flowCookie],
    ['state=state-value&code=x&code=y', flowCookie],
    ['state=state-value&state=state-value&code=x', flowCookie],
    ['state=&code=x', flowCookie],
    ['state=state-value&code=', flowCookie],
    ['state=state-value&code=x', 'prismage_oauth_state=state-value'],
    ['state=state-value&code=x', 'prismage_oauth_verifier=verifier-value'],
  ])('rejects missing/duplicate/mismatched flow data: %s, %s', async (query, cookie) => {
    const response = await callback(query, cookie);
    expect(response.headers.get('location')).toBe('/login?error=invalid_callback');
    expect(oauth.validate).not.toHaveBeenCalled();
    expect(response.headers.getSetCookie().filter((s) => s.includes('Max-Age=0'))).toHaveLength(2);
    expect(await db.select().from(auditLog)).toEqual([]);
  });
  it('maps provider failures without reflecting messages', async () => {
    oauth.validate.mockRejectedValue(new Error('secret provider error'));
    const response = await callback();
    expect(response.headers.get('location')).toBe('/login?error=provider_error');
    expect(await response.text()).not.toContain('secret');
    expect(await db.select().from(auditLog)).toEqual([]);
  });
  it('rejects account sub mismatches and disabled accounts', async () => {
    const user = await inviteForLogin();
    await db.update(users).set({ googleSub: 'previous-subject' }).where(eq(users.id, user.id));
    expect((await callback()).headers.get('location')).toBe('/login?error=account_mismatch');
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
    expect((await callback()).headers.get('location')).toBe('/login?error=disabled');
  });
  it('bootstraps only the matching admin on an empty table', async () => {
    identity.email = adminEmail;
    identity.iss = 'accounts.google.com';
    const response = await callback();
    const token = sessionFrom(response);
    const [user] = await db.select().from(users);
    expect(user).toMatchObject({ email: adminEmail, isAdmin: true, status: 'active' });
    expect((await request('/auth/me', 'GET', token)).status).toBe(200);
  });
  it('does not bootstrap once any user exists', async () => {
    await fixture(false);
    identity.email = adminEmail;
    expect((await callback()).headers.get('location')).toBe('/login?error=not_invited');
    expect(await db.select().from(users).where(eq(users.email, adminEmail))).toHaveLength(0);
  });
  it('rotates sessions at each login', async () => {
    await inviteForLogin();
    const first = sessionFrom(await callback());
    const second = sessionFrom(await callback());
    expect(first).not.toBe(second);
  });
  it('uses secure cookies on https without trusting request headers', async () => {
    vi.stubEnv('APP_URL', 'https://prismage.example');
    const start = await app.request('/api/auth/google', {
      headers: { Host: 'evil.invalid', 'X-Forwarded-Host': 'evil.invalid' },
    });
    expect(start.headers.getSetCookie().every((s) => s.includes('Secure'))).toBe(true);
    expect(oauth.constructor).toHaveBeenCalledWith(
      'mock-client-id',
      'mock-client-secret',
      'https://prismage.example/api/auth/google/callback',
    );
    await inviteForLogin();
    const response = await callback();
    expect(response.headers.getSetCookie().find((s) => s.startsWith('prismage_session='))).toMatch(
      /HttpOnly.*Secure.*SameSite=Lax/,
    );
  });
});

describe('sessions and CSRF', () => {
  it('rejects expired sessions and currently disabled users', async () => {
    const user = await fixture();
    await db
      .update(sessions)
      .set({ expiresAt: new Date(0) })
      .where(eq(sessions.userId, user.id));
    await expectCode(await request('/auth/me', 'GET', user.token), 401, 'UNAUTHENTICATED');
    await db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() + 60000) })
      .where(eq(sessions.userId, user.id));
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
    await expectCode(await request('/auth/me', 'GET', user.token), 401, 'UNAUTHENTICATED');
  });
  it('refreshes DB expiry and cookie together, at most once per hour', async () => {
    const user = await fixture();
    expect((await request('/auth/me', 'GET', user.token)).headers.get('set-cookie')).toBeNull();
    await db
      .update(sessions)
      .set({ lastSeenAt: new Date(Date.now() - 3600_001) })
      .where(eq(sessions.userId, user.id));
    const response = await request('/auth/me', 'GET', user.token);
    expect(response.headers.get('set-cookie')).toContain('Max-Age=2592000');
    const [session] = await db.select().from(sessions).where(eq(sessions.userId, user.id));
    expect(session!.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 86400_000);
    expect((await request('/auth/me', 'GET', user.token)).headers.get('set-cookie')).toBeNull();
  });
  it('logout invalidates the session and clears its cookie', async () => {
    const user = await fixture();
    const response = await request('/auth/logout', 'POST', user.token);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    await expectCode(await request('/auth/me', 'GET', user.token), 401, 'UNAUTHENTICATED');
    expect(await db.select().from(auditLog)).toMatchObject([
      { action: 'auth.logout', actorId: user.id, meta: {} },
    ]);
  });
  it('requires CSRF header on every mutation, including anonymous and unknown paths', async () => {
    const user = await fixture();
    for (const path of ['/api/auth/logout', '/api/users/me', '/api/unknown']) {
      const response = await app.request(path, {
        method: 'POST',
        headers: { Cookie: `prismage_session=${user.token}` },
      });
      await expectCode(response, 403, 'FORBIDDEN');
    }
    await expectCode(
      await request(
        '/users/me',
        'PATCH',
        user.token,
        { name: 'New name' },
        { Origin: 'https://evil.invalid' },
      ),
      403,
      'FORBIDDEN',
    );
    await expectCode(
      await request(
        '/users/me',
        'PATCH',
        user.token,
        { name: 'New name' },
        { Origin: `${origin}/` },
      ),
      403,
      'FORBIDDEN',
    );
    expect((await request('/users/me', 'PATCH', user.token, { name: 'New name' })).status).toBe(
      200,
    );
    expect(
      (await request('/users/me', 'PATCH', user.token, { locale: 'en' }, { Origin: origin }))
        .status,
    ).toBe(200);
    expect(
      (await request('/users/me', 'PATCH', user.token, { locale: 'it' }, { Origin: origin }))
        .status,
    ).toBe(200);
  });
});

const matrix = [
  ['GET', '/auth/google', undefined, [302, 302, 302, 302]],
  ['GET', '/auth/google/callback', undefined, [302, 302, 302, 302]],
  ['GET', '/auth/me', undefined, [200, 200, 200, 401]],
  ['POST', '/auth/logout', undefined, [204, 204, 204, 401]],
  ['GET', '/users', undefined, [200, 200, 200, 401]],
  ['GET', '/admin/users', undefined, [200, 403, 403, 401]],
  ['POST', '/users', { email: 'invite@auth-test.invalid', isAdmin: false }, [201, 403, 403, 401]],
  ['PATCH', '/users/me', { name: 'Updated' }, [200, 200, 200, 401]],
  ['PATCH', '/users/:user', { name: 'Updated' }, [200, 403, 403, 401]],
] as const;
for (const [index, kind] of (['admin', 'user', 'otherUser', 'anonymous'] as const).entries()) {
  describe(`endpoint authorization: ${kind}`, () => {
    it.each(matrix)('%s %s', async (method, path, data, statuses) => {
      const actor = kind === 'anonymous' ? null : await fixture(kind === 'admin');
      const target = await fixture(false);
      const response = await request(path.replace(':user', target.id), method, actor?.token, data);
      expect(response.status).toBe(statuses[index]);
      if (actor) expect(response.headers.get('cache-control')).toBe('no-store');
      if (response.status >= 400)
        expect(await response.json()).toMatchObject({
          error: { code: kind === 'anonymous' ? 'UNAUTHENTICATED' : 'FORBIDDEN' },
        });
    });
  });
}

describe('users, invariants and audit', () => {
  it('whitelists directory DTOs and filters member users in SQL', async () => {
    const admin = await fixture();
    const member = await fixture(false);
    await fixture(false, 'invited');
    await fixture(false, 'disabled');
    const all = adminUsersSchema.parse(await (await request('/users', 'GET', admin.token)).json());
    expect(all.items).toHaveLength(4);
    expect(Object.keys(all.items[0]!).sort()).toEqual(
      [
        'id',
        'email',
        'googleSub',
        'name',
        'avatarUrl',
        'isAdmin',
        'status',
        'locale',
        'theme',
        'createdAt',
        'updatedAt',
        'lastLoginAt',
      ].sort(),
    );
    const visible = memberUsersSchema.parse(
      await (await request('/users', 'GET', member.token)).json(),
    );
    expect(visible.items).toHaveLength(2);
    expect(Object.keys(visible.items[0]!).sort()).toEqual(
      ['id', 'name', 'email', 'avatarUrl', 'isAdmin'].sort(),
    );
  });
  it('no longer serves the removed agent routes', async () => {
    const admin = await fixture();
    expect((await request('/admin/agents', 'POST', admin.token, { name: 'Bot' })).status).toBe(404);
  });
  it('normalizes invites, rejects duplicates and strict profile escalation', async () => {
    const admin = await fixture();
    expect(
      (
        await request('/users', 'POST', admin.token, {
          email: '  INVITE@auth-test.invalid ',
          isAdmin: false,
        })
      ).status,
    ).toBe(201);
    await expectCode(
      await request('/users', 'POST', admin.token, {
        email: 'invite@auth-test.invalid',
        isAdmin: false,
      }),
      409,
      'CONFLICT',
    );
    for (const input of [
      { isAdmin: true },
      { role: 'admin' },
      { status: 'active' },
      { email: 'other@example.com' },
      { locale: 'unknown' },
    ])
      await expectCode(
        await request('/users/me', 'PATCH', admin.token, input),
        400,
        'VALIDATION_ERROR',
      );
    await expectCode(
      await request(`/users/${admin.id}`, 'PATCH', admin.token, { status: 'active' }),
      400,
      'VALIDATION_ERROR',
    );
    await expectCode(
      await request('/users/not-a-uuid', 'PATCH', admin.token, { name: 'Name' }),
      400,
      'VALIDATION_ERROR',
    );
  });
  it('saves the theme on the caller profile only and does not audit a preference', async () => {
    const member = await fixture(false);
    const other = await fixture(false);
    const patched = meSchema.parse(
      await (await request('/users/me', 'PATCH', member.token, { theme: 'dark' })).json(),
    );
    expect(patched).toMatchObject({ id: member.id, theme: 'dark' });
    const sgajo = meSchema.parse(
      await (await request('/users/me', 'PATCH', member.token, { theme: 'sgajo' })).json(),
    );
    expect(sgajo.theme).toBe('sgajo');
    await request('/users/me', 'PATCH', member.token, { theme: 'dark' });
    const me = meSchema.parse(await (await request('/auth/me', 'GET', member.token)).json());
    expect(me.theme).toBe('dark');
    const [untouched] = await db.select().from(users).where(eq(users.id, other.id));
    expect(untouched?.theme).toBe('system');
    expect(await db.select().from(auditLog)).toHaveLength(0);
    await expectCode(
      await request('/users/me', 'PATCH', member.token, { theme: 'neon' }),
      400,
      'VALIDATION_ERROR',
    );
    expect(
      (await request('/users/me', 'PATCH', member.token, { name: 'Named', theme: 'light' })).status,
    ).toBe(200);
    expect((await db.select().from(auditLog)).map((event) => event.meta)).toEqual([
      { fields: ['name'] },
    ]);
  });
  it('guards the last active admin and permits demotion only after another admin exists', async () => {
    const admin = await fixture();
    await expectCode(
      await request(`/users/${admin.id}`, 'PATCH', admin.token, { isAdmin: false }),
      409,
      'LAST_ADMIN',
    );
    await expectCode(
      await request(`/users/${admin.id}`, 'PATCH', admin.token, { disabled: true }),
      409,
      'LAST_ADMIN',
    );
    await fixture(true, 'invited');
    await fixture(true, 'disabled');
    await expectCode(
      await request(`/users/${admin.id}`, 'PATCH', admin.token, { disabled: true }),
      409,
      'LAST_ADMIN',
    );
    const other = await fixture();
    expect(
      (await request(`/users/${admin.id}`, 'PATCH', other.token, { isAdmin: false })).status,
    ).toBe(200);
    await expectCode(await request('/auth/me', 'GET', admin.token), 401, 'UNAUTHENTICATED');
  });
  it('invalidates sessions on admin-flag changes without granting project access', async () => {
    const admin = await fixture();
    const target = await fixture(false);
    expect(
      (await request(`/users/${target.id}`, 'PATCH', admin.token, { isAdmin: true })).status,
    ).toBe(200);
    await expectCode(await request('/auth/me', 'GET', target.token), 401, 'UNAUTHENTICATED');
    expect(
      (await request(`/users/${target.id}`, 'PATCH', admin.token, { isAdmin: false })).status,
    ).toBe(200);
  });
  it('disables with session revocation; enables to invited or active based on last login', async () => {
    const admin = await fixture();
    const target = await fixture(false);
    expect(
      (await request(`/users/${target.id}`, 'PATCH', admin.token, { disabled: true })).status,
    ).toBe(200);
    expect(await db.select().from(sessions).where(eq(sessions.userId, target.id))).toHaveLength(0);
    expect(
      userSchema.parse(
        await (
          await request(`/users/${target.id}`, 'PATCH', admin.token, { disabled: false })
        ).json(),
      ).status,
    ).toBe('active');
    const invited = await fixture(false, 'invited');
    await request(`/users/${invited.id}`, 'PATCH', admin.token, { disabled: true });
    expect(
      userSchema.parse(
        await (
          await request(`/users/${invited.id}`, 'PATCH', admin.token, { disabled: false })
        ).json(),
      ).status,
    ).toBe('invited');
  });
  it('writes each required audit action with metadata limited to ids and field names', async () => {
    const admin = await fixture();
    const invited = userSchema.parse(
      await (
        await request('/users', 'POST', admin.token, {
          email: 'audit@auth-test.invalid',
          isAdmin: false,
        })
      ).json(),
    );
    identity.email = invited.email;
    await callback();
    await request('/auth/logout', 'POST', sessionFrom(await callback()));
    await request(`/users/${invited.id}`, 'PATCH', admin.token, {
      isAdmin: true,
      name: 'Private value',
      disabled: true,
    });
    await request(`/users/${invited.id}`, 'PATCH', admin.token, { disabled: false });
    const events = await db.select().from(auditLog);
    expect(new Set(events.map((e) => e.action))).toEqual(
      new Set([
        'auth.login',
        'auth.logout',
        'user.invite',
        'user.update',
        'user.admin_change',
        'user.disable',
        'user.enable',
      ]),
    );
    for (const event of events) {
      expect(Object.keys(event.meta).every((k) => k === 'ids' || k === 'fields')).toBe(true);
      expect(JSON.stringify(event.meta)).not.toMatch(
        /Private|secret|mock|auth-test|https|prismage/,
      );
    }
  });
  it('rolls back a mutation when the audit insert fails', async () => {
    const admin = await fixture();
    vi.spyOn(auditModule, 'audit').mockRejectedValueOnce(new Error('audit unavailable'));
    await expectCode(
      await request('/users', 'POST', admin.token, {
        email: 'rollback@auth-test.invalid',
        isAdmin: false,
      }),
      500,
      'INTERNAL_ERROR',
    );
    expect(
      await db.select().from(users).where(eq(users.email, 'rollback@auth-test.invalid')),
    ).toHaveLength(0);
  });
  it.each(['group.members', 'user.role_change'])(
    'rejects legacy action %s for new audit writes',
    async (action) => {
      const admin = await fixture();
      await expect(
        db.transaction((tx) =>
          auditModule.audit(tx, {
            actorId: admin.id,
            action: action as never,
            resourceType: 'group',
            resourceId: admin.id,
            meta: {},
          }),
        ),
      ).rejects.toThrow();
      expect(await db.select().from(auditLog)).toHaveLength(0);
    },
  );
  it('refuses secret-bearing audit metadata before any insert', async () => {
    const admin = await fixture();
    await expect(
      db.transaction((tx) =>
        auditModule.audit(tx, {
          actorId: admin.id,
          action: 'user.update',
          resourceType: 'user',
          resourceId: admin.id,
          meta: { token: 'secret-token' } as never,
        }),
      ),
    ).rejects.toThrow();
    expect(
      await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.actorId, admin.id), eq(auditLog.action, 'user.update'))),
    ).toHaveLength(0);
  });
});
