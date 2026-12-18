import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A prismage_test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const adminId = randomUUID();
const otherId = randomUUID();
const adminName = `Admin ${suffix}`;
const otherName = `Other ${suffix}`;

test.beforeAll(async () => {
  for (const [id, name, isAdmin] of [
    [adminId, adminName, true],
    [otherId, otherName, false],
  ] as const)
    await sql`insert into users (id, email, name, is_admin, status, last_login_at) values (${id}, ${`${id}@private-e2e.invalid`}, ${name}, ${isAdmin}, 'active', now())`;
});
test.afterAll(async () => {
  await sql`delete from audit_log where actor_id = ${adminId}`;
  await sql`delete from sessions where user_id = ${adminId}`;
  await sql`delete from users where id in (${adminId}, ${otherId})`;
  await sql.end();
});

test('Admin → Teams names each private team’s owner and offers no edit actions for it', async ({
  page,
  context,
  baseURL,
}) => {
  const token = randomBytes(32).toString('hex');
  await sql`insert into sessions (id, user_id, expires_at) values (${createHash('sha256').update(token).digest('hex')}, ${adminId}, ${new Date(Date.now() + 86400_000)})`;
  await context.addCookies([
    { name: 'prismage_session', value: token, url: baseURL!, httpOnly: true, sameSite: 'Lax' },
  ]);
  await page.goto('/');
  await page.getByRole('button', { name: adminName }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Admin mode' }).click();
  await page.goto('/admin/teams');
  const row = page.getByRole('row').filter({ hasText: otherName });
  await expect(row).toContainText('Private team');
  await expect(row).toContainText('Private');
  await expect(row.getByRole('button', { name: 'Edit members' })).toHaveCount(0);
  await row.getByRole('button', { name: /Actions for/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Copy ID' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.screenshot({ path: test.info().outputPath(`teams-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  await page.goto('/admin/users');
  await page.getByRole('button', { name: otherName, exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Private team' })).toHaveCount(0);
});
