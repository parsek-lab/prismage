import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { meSchema } from 'shared';

import { createApp } from './app';
import { getDb, getSql } from './db/client';
import { apiTokens, auditLog, sessions, users } from './db/schema';
import { hashPassword, verifyPassword } from './lib/password';

import { hashToken } from './lib/session';
import {
  MAX_KEYS,
  passwordLoginLimitKeys,
  recordPasswordLoginFailure,
  resetPasswordLoginLimits,
} from './services/password-login';
import { assertEmptyDb, resetDb } from './test/db';

// Lets a test run code while scrypt is verifying, i.e. between the read and the session start.
vi.mock('./lib/password', async (importOriginal) => {
  const original = await importOriginal<typeof import('./lib/password')>();
  return { ...original, verifyPassword: vi.fn(original.verifyPassword) };
});

const db = getDb();
const app = createApp();
const throwaway = 'throwaway-pass-1';

async function user(opts: { password?: string | null; status?: 'active' | 'disabled' } = {}) {
  const password = opts.password === undefined ? throwaway : opts.password;
  const [row] = await db
    .insert(users)
    .values({
      email: `${randomBytes(8).toString('hex')}@pw-test.invalid`,
      isAdmin: true,
      status: opts.status ?? 'active',
      passwordHash: password === null ? null : await hashPassword(password),
    })
    .returning();
  if (!row) throw new Error('Fixture insert failed');
  return row;
}
function post(
  data: unknown,
  { csrf = true, ip = '10.0.0.1' }: { csrf?: boolean; ip?: string } = {},
) {
  return app.request('/api/auth/password', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-For': ip,
      ...(csrf ? { 'X-Requested-With': 'prismage' } : {}),
    },
    body: JSON.stringify(data),
  });
}
const sessionOf = (response: Response) =>
  /prismage_session=([a-f0-9]{64})/.exec(response.headers.get('set-cookie') ?? '')?.[1];

beforeAll(async () => {
  await assertEmptyDb();
});
beforeEach(() => {
  vi.stubEnv('APP_URL', 'http://localhost:5174');
  vi.stubEnv('PASSWORD_LOGIN_ENABLED', 'true');
  resetPasswordLoginLimits();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

describe('password hashing', () => {
  it('uses a random salt and verifies only the right password', async () => {
    const [a, b] = [await hashPassword('secret-one'), await hashPassword('secret-one')];
    expect(a).not.toBe(b);
    expect(await verifyPassword('secret-one', a)).toBe(true);
    expect(await verifyPassword('secret-two', a)).toBe(false);
    expect(await verifyPassword('secret-one', null)).toBe(false);
    expect(await verifyPassword('secret-one', 'garbage')).toBe(false);
  });
});

describe('POST /api/auth/password', () => {
  it('answers 404 unless the flag is exactly "true"', async () => {
    const row = await user();
    for (const value of [undefined, '', 'false', 'TRUE', '1']) {
      if (value === undefined) vi.stubEnv('PASSWORD_LOGIN_ENABLED', undefined);
      else vi.stubEnv('PASSWORD_LOGIN_ENABLED', value);
      const response = await post({ email: row.email, password: throwaway });
      expect(response.status).toBe(404);
      expect(response.headers.get('set-cookie')).toBeNull();
      const config = await app.request('/api/auth/config');
      expect(await config.json()).toEqual({ passwordLogin: false });
    }
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('reports the flag on the public config endpoint', async () => {
    const config = await app.request('/api/auth/config');
    expect(await config.json()).toEqual({ passwordLogin: true });
  });

  it('creates a session, stamps the login and audits it', async () => {
    const row = await user();
    const response = await post({ email: ` ${row.email.toUpperCase()} `, password: throwaway });
    expect(response.status).toBe(204);
    const token = sessionOf(response);
    expect(token).toBeDefined();
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');
    const [session] = await db.select().from(sessions);
    expect(session).toMatchObject({ id: hashToken(token!), userId: row.id });
    const [updated] = await db.select().from(users).where(eq(users.id, row.id));
    expect(updated?.lastLoginAt).not.toBeNull();
    const [event] = await db.select().from(auditLog);
    expect(event).toMatchObject({ action: 'auth.login', actorId: row.id });
    const me = await app.request('/api/auth/me', {
      headers: { Cookie: `prismage_session=${token}` },
    });
    expect(meSchema.parse(await me.json()).id).toBe(row.id);
  });

  it('ignores any return target: password login never redirects', async () => {
    const row = await user();
    const response = await app.request(
      '/api/auth/password?next=https%3A%2F%2Fevil.invalid%2F%3Fnotification%3Dx',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'prismage' },
        body: JSON.stringify({ email: row.email, password: throwaway }),
      },
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('location')).toBeNull();
    const widened = await post({ email: row.email, password: throwaway, next: '/?x=1' });
    expect(widened.status).toBe(400);
    expect(widened.headers.get('location')).toBeNull();
  });

  it('gives the identical 401 for wrong password, unknown email, no hash and disabled user', async () => {
    const [ok, noHash, disabled] = [
      await user(),
      await user({ password: null }),
      await user({ status: 'disabled' }),
    ];
    const attempts = [
      { email: ok.email, password: 'wrong-password' },
      { email: 'nobody@pw-test.invalid', password: throwaway },
      { email: noHash.email, password: throwaway },
      { email: disabled.email, password: throwaway },
    ];
    const results: { status: number; body: string; cookie: string | null }[] = [];
    for (const [i, attempt] of attempts.entries()) {
      const response = await post(attempt, { ip: `10.0.1.${i}` });
      results.push({
        status: response.status,
        body: await response.text(),
        cookie: response.headers.get('set-cookie'),
      });
    }
    expect(results[0]).toEqual({
      status: 401,
      body: JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }),
      cookie: null,
    });
    for (const result of results) expect(result).toEqual(results[0]);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('does not re-enable a user disabled while the password is being verified', async () => {
    const row = await user();
    const real = vi.mocked(verifyPassword).getMockImplementation()!;
    vi.mocked(verifyPassword).mockImplementationOnce(async (...args) => {
      await db.update(users).set({ status: 'disabled' }).where(eq(users.id, row.id));
      return real(...args);
    });
    const response = await post({ email: row.email, password: throwaway });
    expect(response.status).toBe(401);
    expect(response.headers.get('set-cookie')).toBeNull();
    const [after] = await db.select().from(users).where(eq(users.id, row.id));
    expect(after).toMatchObject({ status: 'disabled', lastLoginAt: null });
    expect(await db.select().from(sessions)).toHaveLength(0);
    // Only the failed-login audit row (no actor); no successful login, no user.enable.
    const events = await db.select().from(auditLog);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'auth.login', actorId: null });
  });

  it('refuses a login whose password was replaced while it was being verified', async () => {
    const row = await user();
    const real = vi.mocked(verifyPassword).getMockImplementation()!;
    vi.mocked(verifyPassword).mockImplementationOnce(async (...args) => {
      await db
        .update(users)
        .set({ passwordHash: await hashPassword('replaced-pass-1') })
        .where(eq(users.id, row.id));
      return real(...args);
    });
    expect((await post({ email: row.email, password: throwaway })).status).toBe(401);
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect((await post({ email: row.email, password: 'replaced-pass-1' })).status).toBe(204);
  });

  it('still activates an invited user on the first password login', async () => {
    const row = await user();
    await db.update(users).set({ status: 'invited' }).where(eq(users.id, row.id));
    expect((await post({ email: row.email, password: throwaway })).status).toBe(204);
    const [after] = await db.select().from(users).where(eq(users.id, row.id));
    expect(after).toMatchObject({ status: 'active' });
    expect(after?.lastLoginAt).not.toBeNull();
    expect(await db.select().from(sessions)).toHaveLength(1);
  });

  it('audits failures without the email or the password', async () => {
    await post({ email: 'secret-person@pw-test.invalid', password: 'secret-guess-123' });
    const events = await db.select().from(auditLog);
    expect(events).toHaveLength(1);
    const text = JSON.stringify(events);
    expect(text).not.toContain('secret-person');
    expect(text).not.toContain('secret-guess-123');
  });

  it('rate limits per email and per IP, then answers 429', async () => {
    const row = await user();
    for (let i = 0; i < 5; i++)
      expect(
        (await post({ email: row.email, password: 'nope-nope' }, { ip: `10.1.0.${i}` })).status,
      ).toBe(401);
    // Email is locked even from a fresh IP and with the right password.
    const byEmail = await post({ email: row.email, password: throwaway }, { ip: '10.1.9.9' });
    expect(byEmail.status).toBe(429);
    expect(await byEmail.json()).toEqual({ error: { code: 'RATE_LIMITED' } });
    expect(await db.select().from(sessions)).toHaveLength(0);

    for (let i = 0; i < 5; i++)
      await post({ email: `x${i}@pw-test.invalid`, password: 'nope-nope' }, { ip: '10.2.0.1' });
    const other = await user();
    const byIp = await post({ email: other.email, password: throwaway }, { ip: '10.2.0.1' });
    expect(byIp.status).toBe(429);
    // A different email and IP is unaffected.
    expect(
      (await post({ email: other.email, password: throwaway }, { ip: '10.3.0.1' })).status,
    ).toBe(204);
  });

  it('limits on the last forwarded hop (the one nginx appends), not on the client-chosen first', async () => {
    const row = await user();
    // The client rotates the first hop; nginx always appends the real address.
    for (let i = 0; i < 5; i++)
      expect(
        (
          await post(
            { email: `y${i}@pw-test.invalid`, password: 'nope-nope' },
            { ip: `203.0.113.${i}, 198.51.100.7` },
          )
        ).status,
      ).toBe(401);
    const same = await post(
      { email: row.email, password: throwaway },
      { ip: '203.0.113.99, 198.51.100.7' },
    );
    expect(same.status).toBe(429);
    expect(await db.select().from(sessions)).toHaveLength(0);
    // Reusing the blocked client-chosen hop from another real address is not limited.
    expect(
      (await post({ email: row.email, password: throwaway }, { ip: '203.0.113.0, 198.51.100.8' }))
        .status,
    ).toBe(204);
  });

  it('keeps the limiter map bounded when keys rotate', async () => {
    for (let i = 0; i < MAX_KEYS + 50; i++) recordPasswordLoginFailure(`ip-${i}`);
    expect(passwordLoginLimitKeys().length).toBeLessThanOrEqual(MAX_KEYS);
    // Keys longer than any real address or email are cut.
    await post({ email: 'z@pw-test.invalid', password: 'nope-nope' }, { ip: 'a'.repeat(5000) });
    const keys = passwordLoginLimitKeys();
    expect(keys.length).toBeGreaterThan(0);
    expect(Math.max(...keys.map((key) => key.length))).toBeLessThanOrEqual(320);
  });

  it('requires the CSRF header and a valid body', async () => {
    const row = await user();
    expect((await post({ email: row.email, password: throwaway }, { csrf: false })).status).toBe(
      403,
    );
    expect((await post({ email: row.email })).status).toBe(400);
    expect((await post({ email: row.email, password: throwaway, extra: 1 })).status).toBe(400);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('never exposes the hash in user DTOs', async () => {
    const row = await user();
    const login = await post({ email: row.email, password: throwaway });
    const headers = { Cookie: `prismage_session=${sessionOf(login)}` };
    for (const path of ['/api/auth/me', '/api/users']) {
      const response = await app.request(path, { headers });
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(row.passwordHash!);
      expect(text.toLowerCase()).not.toContain('passwordhash');
    }
  });
});

describe('npm run user:set-password', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  function run(args: string[], password?: string) {
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: process.env.DATABASE_URL_TEST };
    delete env.PRISMAGE_NEW_PASSWORD;
    if (password !== undefined) env.PRISMAGE_NEW_PASSWORD = password;
    try {
      return {
        code: 0,
        out: execFileSync(
          process.execPath,
          ['--import', 'tsx', 'server/src/db/set-password.ts', ...args],
          {
            cwd: root,
            env,
            encoding: 'utf8',
            stdio: 'pipe',
          },
        ),
      };
    } catch (error) {
      const e = error as { status: number; stdout: string; stderr: string };
      return { code: e.status, out: e.stdout + e.stderr };
    }
  }

  it('sets a working password from the environment and prints no secret', async () => {
    const row = await user({ password: null });
    const result = run([row.email], 'script-pass-123');
    expect(result).toEqual({ code: 0, out: 'Password set.\n' });
    expect((await post({ email: row.email, password: 'script-pass-123' })).status).toBe(204);
  }, 30_000);

  it('ends the account sessions and tokens, leaves others alone, and audits without an actor', async () => {
    const [row, other] = [await user(), await user()];
    const expiresAt = new Date(Date.now() + 86_400_000);
    const token = (userId: string, n: string) => ({
      userId,
      name: n,
      tokenHash: randomBytes(32).toString('hex'),
      prefix: n,
      scope: 'read' as const,
      expiresAt,
    });
    for (const id of [row.id, other.id])
      await db
        .insert(sessions)
        .values({ id: randomBytes(32).toString('hex'), userId: id, expiresAt });
    const [revoked] = await db.insert(apiTokens).values(token(row.id, 'mine')).returning();
    await db.insert(apiTokens).values(token(other.id, 'theirs'));
    expect(run([row.email], 'script-pass-123').code).toBe(0);
    expect(await db.select().from(sessions)).toMatchObject([{ userId: other.id }]);
    const rows = await db.select().from(apiTokens);
    expect(rows.filter((t) => t.revokedAt).map((t) => t.id)).toEqual([revoked!.id]);
    const events = await db.select().from(auditLog);
    expect(events.map((e) => [e.action, e.actorId, e.resourceId]).sort()).toEqual(
      [
        ['auth.token_revoke', null, revoked!.id],
        ['user.update', null, row.id],
      ].sort(),
    );
    expect(events.find((e) => e.action === 'user.update')?.meta).toEqual({ fields: ['password'] });
    expect(JSON.stringify(events)).not.toContain('script-pass-123');
  }, 30_000);

  it('fails for an unknown user, a missing or short password and a missing email', async () => {
    const row = await user({ password: null });
    const results = [
      run(['nobody@pw-test.invalid'], 'script-pass-123'),
      run([row.email]),
      run([row.email], 'short'),
      run([], 'script-pass-123'),
    ];
    for (const result of results) {
      expect(result.code).toBe(1);
      expect(result.out).not.toContain('script-pass-123');
    }
    const [after] = await db.select().from(users).where(eq(users.id, row.id));
    expect(after?.passwordHash).toBeNull();
  }, 30_000);
});
