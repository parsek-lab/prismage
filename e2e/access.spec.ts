import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import postgres from 'postgres';

const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A prismage_test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const adminId = randomUUID();
const writerId = randomUUID();
const readerId = randomUUID();
const orphanId = randomUUID();
const projectId = randomUUID();
const orphanName = `Orphan ${suffix}`;
const adminName = `Admin ${suffix}`;
const tokens = new Map<string, string>();
async function signIn(context: BrowserContext, origin: string, id: string) {
  await context.clearCookies();
  await context.addCookies([
    {
      name: 'prismage_session',
      value: tokens.get(id)!,
      url: origin,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
}
const adminTeam = randomUUID();
const writerTeam = randomUUID();
const readerTeam = randomUUID();
const adminTeamName = `Admins ${suffix}`;
async function enableAdminMode(page: Page) {
  await page.getByRole('button', { name: adminName }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Admin mode' }).click();
  await expect(page.getByRole('region', { name: 'Admin mode' })).toBeVisible();
}
test.beforeAll(async () => {
  for (const [id, name, isAdmin] of [
    [adminId, adminName, true],
    [writerId, `Writer ${suffix}`, false],
    [readerId, `Reader ${suffix}`, false],
  ] as const) {
    await sql`insert into users (id, email, name, is_admin, status, last_login_at) values (${id}, ${`${id}@access-e2e.invalid`}, ${name}, ${isAdmin}, 'active', now())`;
    const token = randomBytes(32).toString('hex');
    tokens.set(id, token);
    await sql`insert into sessions (id, user_id, expires_at) values (${createHash('sha256').update(token).digest('hex')}, ${id}, ${new Date(Date.now() + 86400_000)})`;
  }
  await sql`insert into projects (id, name) values (${orphanId}, ${orphanName}), (${projectId}, ${`Shared ${suffix}`})`;
  await sql`insert into teams (id, name) values (${adminTeam}, ${adminTeamName}), (${writerTeam}, ${`Writers ${suffix}`}), (${readerTeam}, ${`Readers ${suffix}`})`;
  await sql`insert into team_members (team_id, user_id) values (${adminTeam}, ${adminId}), (${writerTeam}, ${writerId}), (${readerTeam}, ${readerId})`;
  await sql`insert into project_teams (project_id, team_id, level) values (${projectId}, ${writerTeam}, 'write'), (${projectId}, ${readerTeam}, 'read')`;
  await sql`insert into notes (project_id, body, team_override, created_by) values (${orphanId}, 'Private access regression secret', true, ${writerId})`;
});
test.afterAll(async () => {
  await sql`delete from projects where id in (${projectId}, ${orphanId})`;
  await sql`delete from teams where id in (${adminTeam}, ${writerTeam}, ${readerTeam})`;
  await sql`delete from audit_log where actor_id in (${adminId}, ${writerId}, ${readerId})`;
  await sql`delete from sessions where user_id in (${adminId}, ${writerId}, ${readerId})`;
  await sql`delete from users where id in (${adminId}, ${writerId}, ${readerId})`;
  await sql.end();
});

test('admin mode gates UI, persists, restores orphan access and never bypasses private items', async ({
  page,
  context,
  baseURL,
}) => {
  await signIn(context, baseURL!, adminId);
  await page.goto('/admin/projects');
  await expect(page).toHaveURL(`${baseURL}/`);
  await expect(page.getByRole('button', { name: 'Admin', exact: true })).toHaveCount(0);
  expect((await page.request.get(`/api/projects/${orphanId}`)).status()).toBe(404);
  expect((await page.request.get('/api/admin/projects')).status()).toBe(200);
  await enableAdminMode(page);
  await page.goto('/admin/projects');
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: orphanName });
  await expect(row).toContainText('No teams');
  await row.getByRole('button', { name: 'Edit access' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: adminTeamName }).click();
  await expect(dialog.getByRole('combobox', { name: `Access for ${adminTeamName}` })).toContainText(
    'Can edit',
  );
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect((await page.request.get(`/api/projects/${orphanId}`)).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Admin mode' })).toBeVisible();
  await page.goto(`/projects/${orphanId}`);
  await expect(page.getByRole('button', { name: 'Delete project', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Notes', exact: true }).click();
  await expect(page.getByText('Private access regression secret')).toHaveCount(0);
  await page.getByRole('button', { name: 'Exit admin mode' }).click();
  // Deleting depends on the admin flag only, not on the admin mode preference.
  await expect(page.getByRole('button', { name: 'Delete project', exact: true })).toBeVisible();
  await page.goto('/admin/users');
  await expect(page).toHaveURL(`${baseURL}/`);
  expect(await page.evaluate(() => localStorage.getItem('prismage.adminMode'))).toBe('false');
});

test('normal users retain write/read permissions and cannot enable stored admin mode', async ({
  page,
  context,
  baseURL,
}) => {
  await signIn(context, baseURL!, writerId);
  await page.goto(`/projects/${projectId}`);
  await page.evaluate(() => localStorage.setItem('prismage.adminMode', 'true'));
  await page.reload();
  await expect(page.getByRole('button', { name: /^Edit project / })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete project', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: `Writer ${suffix}` }).click();
  await expect(page.getByRole('menuitem', { name: 'API tokens' })).toBeVisible();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Admin mode' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.goto('/admin/projects');
  await expect(page).toHaveURL(`${baseURL}/`);
  expect((await page.request.get('/api/admin/projects')).status()).toBe(403);
  await signIn(context, baseURL!, readerId);
  await page.goto(`/projects/${projectId}`);
  await expect(page.getByRole('heading', { name: `Shared ${suffix}` })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Edit project / })).toHaveCount(0);
});

test('admin inventory and banner reflow in both themes at 320, 375, 768 and 1280px', async ({
  page,
  context,
  baseURL,
}, info) => {
  await signIn(context, baseURL!, adminId);
  await page.goto('/');
  await enableAdminMode(page);
  await page.goto('/admin/projects');
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width, height: 812 });
      await expect(page.getByRole('region', { name: 'Admin mode' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Exit admin mode' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: info.outputPath(`admin-projects-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
});
