import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

// Browser-mocked only: the API runs with PUSH_ENABLED unset (shipping default), no provider
// is contacted and no real permission prompt or push subscription can occur.
const url = process.env.DATABASE_URL_TEST;
if (
  !url ||
  !['localhost', '127.0.0.1'].includes(new URL(url).hostname) ||
  !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname)
)
  throw new Error('This suite requires a disposable local test database');
if (process.env.PUSH_ENABLED === 'true')
  throw new Error('This suite verifies the disabled default');
const sql = postgres(url, { max: 2 });
const readerId = randomUUID();
const writerId = randomUUID();
const projectId = randomUUID();
const noteId = randomUUID();
const ownId = randomUUID();
const foreignId = randomUUID();
const readerTeam = randomUUID();
const writerTeam = randomUUID();
const token = randomBytes(32).toString('hex');

test.beforeAll(async () => {
  await sql`insert into users (id, email, name, status, last_login_at) values
    (${readerId}, ${`${readerId}@push-e2e.invalid`}, 'Push Reader', 'active', now()),
    (${writerId}, ${`${writerId}@push-e2e.invalid`}, 'Push Writer', 'active', now())`;
  await sql`insert into sessions (id, user_id, expires_at) values (${createHash('sha256').update(token).digest('hex')}, ${readerId}, ${new Date(Date.now() + 86_400_000)})`;
  await sql`insert into projects (id, name) values (${projectId}, ${`Push Project ${projectId.slice(0, 8)}`})`;
  await sql`insert into teams (id, name) values (${readerTeam}, ${`Push reader ${readerId}`}), (${writerTeam}, ${`Push writer ${writerId}`})`;
  await sql`insert into team_members (team_id, user_id) values (${readerTeam}, ${readerId}), (${writerTeam}, ${writerId})`;
  await sql`insert into project_teams (project_id, team_id, level) values (${projectId}, ${readerTeam}, 'write'), (${projectId}, ${writerTeam}, 'write')`;
  await sql`insert into notes (id, project_id, body, created_by) values (${noteId}, ${projectId}, 'Push deep link note', ${writerId})`;
  await sql`insert into notifications (id, user_id, actor_id, type, resource_type, resource_id, project_id) values
    (${ownId}, ${readerId}, ${writerId}, 'note_mentioned', 'note', ${noteId}, ${projectId}),
    (${foreignId}, ${writerId}, ${readerId}, 'note_mentioned', 'note', ${noteId}, ${projectId})`;
});
test.afterAll(async () => {
  await sql`delete from notifications where user_id in (${readerId}, ${writerId})`;
  await sql`delete from projects where id = ${projectId}`;
  await sql`delete from teams where id in (${readerTeam}, ${writerTeam})`;
  await sql`delete from audit_log where actor_id in (${readerId}, ${writerId})`;
  await sql`delete from sessions where user_id = ${readerId}`;
  await sql`delete from users where id in (${readerId}, ${writerId})`;
  await sql.end();
});

test.describe('signed in', () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await context.addCookies([
      { name: 'prismage_session', value: token, url: baseURL!, httpOnly: true, sameSite: 'Lax' },
    ]);
    // Count any attempt to prompt or subscribe; the shipped default must make none.
    await context.addInitScript(() => {
      const w = window as unknown as { __push: { prompts: number; subscribes: number } };
      w.__push = { prompts: 0, subscribes: 0 };
      if ('Notification' in window)
        Notification.requestPermission = () => {
          w.__push.prompts += 1;
          return Promise.resolve('denied');
        };
      if ('PushManager' in window)
        PushManager.prototype.subscribe = () => {
          w.__push.subscribes += 1;
          return Promise.reject(new Error('blocked by test'));
        };
    });
  });

  test('settings stay unavailable by default, never prompt, and type saves persist', async ({
    page,
  }) => {
    await page.goto('/settings/notifications');
    await expect(page.getByRole('heading', { name: 'Notification settings' })).toBeVisible();
    await expect(page.getByText('Push delivery is not enabled on this server.')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Enable on this device' }).and(page.locator(':enabled')),
    ).toHaveCount(0);
    const status = page.getByRole('switch', { name: /Task status changes/ });
    await expect(status).not.toBeChecked();
    await status.click();
    await expect(status).toBeChecked();
    await page.reload();
    await expect(page.getByRole('switch', { name: /Task status changes/ })).toBeChecked();
    // Consent for one type changes no account consent and no browser state.
    const preferences = await page.request.get('/api/push/preferences');
    expect(preferences.headers()['cache-control']).toBe('no-store');
    expect(await preferences.json()).toMatchObject({
      pushEnabled: false,
      types: { task_status_changed: true, task_assigned: true },
    });
    expect(await page.evaluate(() => (window as never as { __push: unknown }).__push)).toEqual({
      prompts: 0,
      subscribes: 0,
    });
  });

  test('API reports push unavailable and exposes no enrollment material', async ({ page }) => {
    const config = await page.request.get('/api/push/config');
    expect(config.headers()['cache-control']).toBe('no-store');
    expect(await config.json()).toMatchObject({
      ready: false,
      reason: 'disabled',
      publicKey: null,
      keyId: null,
    });
    const registration = await page.request.post('/api/push/subscriptions', {
      headers: { 'X-Requested-With': 'prismage' },
      data: {},
    });
    expect([400, 503]).toContain(registration.status());
  });

  test('the dispatcher accepts only its scheduler secret, never a session or user token', async ({
    page,
    request,
  }) => {
    expect((await request.get('/api/internal/push/dispatch')).status()).toBe(401);
    expect(
      (
        await request.get('/api/internal/push/dispatch', {
          headers: { Authorization: `Bearer pmg_${'a'.repeat(43)}` },
        })
      ).status(),
    ).toBe(401);
    // The signed-in browser context carries a session cookie, which the route rejects outright.
    expect((await page.request.get('/api/internal/push/dispatch')).status()).toBe(403);
  });

  test('serves the worker and manifest as root files', async ({ page }) => {
    const worker = await page.request.get('/push-sw.js');
    expect(worker.status()).toBe(200);
    expect(worker.headers()['content-type']).toMatch(/javascript/);
    expect(await worker.text()).not.toMatch(/addEventListener\(\s*'fetch'/);
    const manifest = await page.request.get('/manifest.webmanifest');
    expect(manifest.headers()['content-type']).toMatch(/manifest\+json|application\/json/);
    expect(await manifest.json()).toMatchObject({ id: '/', scope: '/', display: 'standalone' });
  });

  test('a notification link resolves only the reader’s own notification and does not mark it read', async ({
    page,
  }) => {
    await page.goto(`/?notification=${ownId}`);
    await expect(page.getByText('This notification is no longer available.')).toHaveCount(0);
    await expect(page.getByText('Push deep link note').first()).toBeVisible();
    expect((await page.request.get(`/api/notifications/${ownId}`)).status()).toBe(200);
    const [own] = await sql`select read_at from notifications where id = ${ownId}`;
    expect(own?.read_at).toBeNull();

    await page.goto(`/?notification=${foreignId}`);
    await expect(page.getByText('This notification is no longer available.')).toBeVisible();
    const foreign = await page.request.get(`/api/notifications/${foreignId}`);
    expect(foreign.status()).toBe(404);
    expect(await foreign.text()).not.toContain('Push deep link note');
    const [other] = await sql`select read_at from notifications where id = ${foreignId}`;
    expect(other?.read_at).toBeNull();
    expect(await page.evaluate(() => (window as never as { __push: unknown }).__push)).toEqual({
      prompts: 0,
      subscribes: 0,
    });
  });
});

test('a signed-out notification link keeps only its canonical target through login', async ({
  page,
}) => {
  await page.goto(`/?notification=${ownId}`);
  await expect(page).toHaveURL(/\/login\?next=/);
  const google = page.locator('a[href^="/api/auth/google"]');
  const href = (await google.getAttribute('href'))!;
  expect(new URL(href, 'http://x').searchParams.get('next')).toBe(`/?notification=${ownId}`);

  await page.goto(
    `/login?next=${encodeURIComponent(`https://evil.invalid/?notification=${ownId}`)}`,
  );
  const unsafe = (await page.locator('a[href^="/api/auth/google"]').getAttribute('href'))!;
  expect(unsafe).toBe('/api/auth/google');
});
