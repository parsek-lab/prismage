import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AVATAR_MAX_BYTES } from 'shared';

vi.mock('./lib/files', async (original) => ({
  ...(await original<typeof import('./lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), put: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
import { createApp } from './app';
import { getDb, getSql } from './db/client';
import { apiTokens, auditLog, sessions, users } from './db/schema';
import { fileStore } from './lib/files';
import { hashPassword, verifyPassword } from './lib/password';
import { hashToken } from './lib/session';
import { resetPasswordLoginLimits } from './services/password-login';
import { createToken } from './services/tokens';
import { apiRequest, createActor, expectError } from './test/http';
import { assertEmptyDb, resetDb } from './test/db';

const db = getDb();
const app = createApp();
const OLD = 'old-password-1';
const NEW = 'new-password-1';
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  randomBytes(32),
]);

type Actor = Awaited<ReturnType<typeof createActor>>;
const person = async (passwordHash: string | null = null) =>
  createActor({ values: { name: 'Person', lastLoginAt: new Date(), passwordHash } });
const changePassword = (who: Actor, data: unknown, headers: Record<string, string> = {}) =>
  apiRequest(app, '/users/me/password', { method: 'POST', token: who.token, data, headers });
const login = (email: string, password: string) =>
  apiRequest(app, '/auth/password', {
    method: 'POST',
    data: { email, password },
    headers: { 'X-Forwarded-For': `10.9.${randomBytes(1)[0]}.${randomBytes(1)[0]}` },
  });
const upload = (who: { token: string }, bytes: Buffer, headers: Record<string, string> = {}) =>
  app.request('/api/users/me/avatar', {
    method: 'PUT',
    headers: {
      Cookie: `prismage_session=${who.token}`,
      'X-Requested-With': 'prismage',
      'Content-Type': 'image/png',
      ...headers,
    },
    body: bytes,
  });
const removeAvatar = (who: { token: string }) =>
  apiRequest(app, '/users/me/avatar', { method: 'DELETE', token: who.token });
const userRow = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;
async function bearer(userId: string) {
  return (
    await db.transaction((tx) =>
      createToken(tx, userId, { name: 'cli', scope: 'write', expiresInDays: 1 }),
    )
  ).token;
}

beforeAll(async () => {
  await assertEmptyDb();
});
beforeEach(() => {
  vi.stubEnv('APP_URL', 'http://localhost:5174');
  vi.stubEnv('PASSWORD_LOGIN_ENABLED', 'true');
  vi.stubEnv('INITIAL_ADMIN_EMAIL', 'bootstrap@self-test.invalid');
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'test-token');
  resetPasswordLoginLimits();
  vi.mocked(fileStore.put).mockReset().mockResolvedValue(undefined);
  vi.mocked(fileStore.del).mockReset().mockResolvedValue(undefined);
  vi.mocked(fileStore.get).mockReset();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

describe('own password change', () => {
  it('needs the current password, keeps this session and ends every other credential', async () => {
    const me = await person(await hashPassword(OLD));
    const other = randomBytes(32).toString('hex');
    await db.insert(sessions).values({
      id: hashToken(other),
      userId: me.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    await bearer(me.id);
    const response = await changePassword(me, { currentPassword: OLD, newPassword: NEW });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(await verifyPassword(NEW, (await userRow(me.id)).passwordHash)).toBe(true);
    const left = await db.select().from(sessions).where(eq(sessions.userId, me.id));
    expect(left.map((s) => s.id)).toEqual([hashToken(me.token)]);
    const [token] = await db.select().from(apiTokens).where(eq(apiTokens.userId, me.id));
    expect(token?.revokedAt).toBeInstanceOf(Date);
    const events = await db.select().from(auditLog).where(eq(auditLog.action, 'user.update'));
    expect(events).toMatchObject([
      { actorId: me.id, resourceId: me.id, meta: { fields: ['password'] } },
    ]);
    expect((await apiRequest(app, '/auth/me', { token: me.token })).status).toBe(200);
    expect((await login(me.email, NEW)).status).toBe(204);
  });

  it('refuses a wrong current password and shares the login rate limit', async () => {
    const me = await person(await hashPassword(OLD));
    for (let attempt = 0; attempt < 5; attempt++)
      await expectError(
        await changePassword(me, { currentPassword: 'wrong-password', newPassword: NEW }),
        403,
        'FORBIDDEN',
      );
    await expectError(
      await changePassword(me, { currentPassword: OLD, newPassword: NEW }),
      429,
      'RATE_LIMITED',
    );
    expect((await login(me.email, OLD)).status).toBe(429);
    expect(await verifyPassword(OLD, (await userRow(me.id)).passwordHash)).toBe(true);
  });

  it('clears the account login failures once the password changed', async () => {
    const me = await person(await hashPassword(OLD));
    for (let attempt = 0; attempt < 4; attempt++) await login(me.email, 'wrong-password');
    expect((await changePassword(me, { currentPassword: OLD, newPassword: NEW })).status).toBe(204);
    for (let attempt = 0; attempt < 4; attempt++) await login(me.email, 'wrong-password');
    expect((await login(me.email, NEW)).status).toBe(204);
  });

  it('refuses an SSO-only account: an admin sets the first password', async () => {
    const me = await person(null);
    await expectError(
      await changePassword(me, { currentPassword: 'anything', newPassword: NEW }),
      409,
      'CONFLICT',
    );
    expect((await userRow(me.id)).passwordHash).toBeNull();
  });

  it.each([
    [{ currentPassword: OLD, newPassword: 'short' }],
    [{ currentPassword: OLD, newPassword: 'x'.repeat(257) }],
    [{ currentPassword: '', newPassword: NEW }],
    [{ newPassword: NEW }],
    [{ currentPassword: OLD, newPassword: NEW, userId: '00000000-0000-4000-8000-000000000000' }],
  ])('validates the body %#', async (data) => {
    const me = await person(await hashPassword(OLD));
    await expectError(await changePassword(me, data), 400, 'VALIDATION_ERROR');
    expect(await verifyPassword(OLD, (await userRow(me.id)).passwordHash)).toBe(true);
  });

  it('is cookie-only and absent without password login', async () => {
    const me = await person(await hashPassword(OLD));
    const token = await bearer(me.id);
    const viaToken = await apiRequest(app, '/users/me/password', {
      method: 'POST',
      csrf: false,
      data: { currentPassword: OLD, newPassword: NEW },
      headers: { Authorization: `Bearer ${token}` },
    });
    await expectError(viaToken, 403, 'FORBIDDEN');
    vi.stubEnv('PASSWORD_LOGIN_ENABLED', 'false');
    await expectError(
      await changePassword(me, { currentPassword: OLD, newPassword: NEW }),
      404,
      'NOT_FOUND',
    );
    expect(await verifyPassword(OLD, (await userRow(me.id)).passwordHash)).toBe(true);
  });
});

describe('own name', () => {
  it('uses the admin limits and only changes the caller', async () => {
    const me = await person();
    const other = await person();
    const patch = (data: unknown) =>
      apiRequest(app, '/users/me', { method: 'PATCH', token: me.token, data });
    await expectError(await patch({ name: 'x'.repeat(101) }), 400, 'VALIDATION_ERROR');
    await expectError(await patch({ name: '   ' }), 400, 'VALIDATION_ERROR');
    await expectError(await patch({ name: 'X', id: other.id }), 400, 'VALIDATION_ERROR');
    expect(await (await patch({ name: '  New name ' })).json()).toMatchObject({ name: 'New name' });
    expect((await userRow(other.id)).name).toBe('Person');
  });
});

describe('own avatar', () => {
  it('stores the sniffed image privately and serves it to signed-in users', async () => {
    const me = await person();
    const viewer = await person();
    const response = await upload(me, PNG, { 'Content-Type': 'image/gif' });
    expect(response.status).toBe(200);
    const { avatarUrl } = (await response.json()) as { avatarUrl: string };
    expect(avatarUrl).toMatch(new RegExp(`^/api/users/${me.id}/avatar/[0-9a-f-]{36}\\.png$`));
    const pathname = `avatars/${me.id}/${avatarUrl.split('/').at(-1)}`;
    expect(fileStore.put).toHaveBeenCalledWith(pathname, PNG, 'image/png');
    expect((await userRow(me.id)).avatarUrl).toBe(avatarUrl);
    const [event] = await db.select().from(auditLog).where(eq(auditLog.action, 'user.update'));
    expect(event).toMatchObject({ actorId: me.id, meta: { fields: ['avatarUrl'] } });

    vi.mocked(fileStore.get).mockResolvedValue(new Blob([PNG]).stream());
    const served = await app.request(avatarUrl, {
      headers: { Cookie: `prismage_session=${viewer.token}` },
    });
    expect(served.status).toBe(200);
    expect(served.headers.get('Content-Type')).toBe('image/png');
    expect(served.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(Buffer.from(await served.arrayBuffer())).toEqual(PNG);
    expect(fileStore.get).toHaveBeenCalledWith(pathname, { access: 'private' });
    expect((await app.request(avatarUrl)).status).toBe(401);
  });

  it('replaces and removes the avatar, deleting the previous upload only', async () => {
    const me = await person();
    const first = ((await (await upload(me, PNG)).json()) as { avatarUrl: string }).avatarUrl;
    const second = ((await (await upload(me, PNG)).json()) as { avatarUrl: string }).avatarUrl;
    expect(second).not.toBe(first);
    expect(fileStore.del).toHaveBeenCalledWith(`avatars/${me.id}/${first.split('/').at(-1)}`);
    const old = await app.request(first, { headers: { Cookie: `prismage_session=${me.token}` } });
    await expectError(old, 404, 'NOT_FOUND');
    vi.mocked(fileStore.del).mockClear();
    expect(await (await removeAvatar(me)).json()).toMatchObject({ avatarUrl: null });
    expect(fileStore.del).toHaveBeenCalledWith(`avatars/${me.id}/${second.split('/').at(-1)}`);
    expect((await userRow(me.id)).avatarUrl).toBeNull();
  });

  it('removes an external avatar without touching the store', async () => {
    const me = await createActor({
      values: { avatarUrl: 'https://lh3.googleusercontent.com/a/x', lastLoginAt: new Date() },
    });
    expect(await (await removeAvatar(me)).json()).toMatchObject({ avatarUrl: null });
    expect(fileStore.del).not.toHaveBeenCalled();
  });

  it.each([
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['text', Buffer.from('hello')],
    ['empty', Buffer.alloc(0)],
  ])('refuses a non-image body (%s)', async (_, bytes) => {
    const me = await person();
    await expectError(await upload(me, bytes), 400, 'VALIDATION_ERROR');
    expect(fileStore.put).not.toHaveBeenCalled();
    expect((await userRow(me.id)).avatarUrl).toBeNull();
  });

  it('refuses an image above the size limit', async () => {
    const me = await person();
    const big = Buffer.concat([PNG, Buffer.alloc(AVATAR_MAX_BYTES)]);
    expect((await upload(me, big)).status).toBe(413);
    expect(fileStore.put).not.toHaveBeenCalled();
  });

  it('is cookie-only and never serves someone else’s file under another id', async () => {
    const me = await person();
    const other = await person();
    const token = await bearer(me.id);
    const viaToken = await app.request('/api/users/me/avatar', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    await expectError(viaToken, 403, 'FORBIDDEN');
    const url = ((await (await upload(me, PNG)).json()) as { avatarUrl: string }).avatarUrl;
    const swapped = url.replace(me.id, other.id);
    const response = await app.request(swapped, {
      headers: { Cookie: `prismage_session=${other.token}` },
    });
    await expectError(response, 404, 'NOT_FOUND');
    expect(fileStore.get).not.toHaveBeenCalled();
  });

  it('removes the uploaded blob when the row cannot be saved', async () => {
    const me = await person();
    // The session check passed before the upload; the account is gone when the row is written.
    vi.mocked(fileStore.put).mockImplementation(async () => {
      await db.delete(users).where(eq(users.id, me.id));
    });
    await expectError(await upload(me, PNG), 404, 'NOT_FOUND');
    const pathname = vi.mocked(fileStore.put).mock.calls[0]?.[0];
    expect(fileStore.del).toHaveBeenCalledWith(pathname);
  });
});
