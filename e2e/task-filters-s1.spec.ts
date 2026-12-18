import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import postgres from 'postgres';

const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const userId = randomUUID();
const atlas = randomUUID();
const nimbus = randomUUID();
const team = randomUUID();
const token = randomBytes(32).toString('hex');
const title = (name: string) => `${name} ${suffix}`;
// Optional: where the mockup-comparison screenshots go.
const shots = process.env.S1_SHOTS_DIR;

test.beforeAll(async () => {
  await sql`insert into users (id, email, name, status, last_login_at) values (${userId}, ${`${userId}@s1-e2e.invalid`}, ${`Mara ${suffix}`}, 'active', now())`;
  await sql`insert into sessions (id, user_id, expires_at) values (${createHash('sha256').update(token).digest('hex')}, ${userId}, ${new Date(Date.now() + 86_400_000)})`;
  await sql`insert into projects (id, name) values (${atlas}, ${`Atlas ${suffix}`}), (${nimbus}, ${`Nimbus ${suffix}`})`;
  await sql`insert into teams (id, name) values (${team}, ${`S1 ${suffix}`})`;
  await sql`insert into team_members (team_id, user_id) values (${team}, ${userId})`;
  await sql`insert into project_teams (project_id, team_id, level) values (${atlas}, ${team}, 'write'), (${nimbus}, ${team}, 'write')`;
  const rows: [string, string, string, string[]][] = [
    ['Todo frontend', 'todo', atlas, ['frontend']],
    ['Doing backend', 'doing', atlas, ['backend']],
    ['Done frontend', 'done', atlas, ['frontend']],
    ['Archived frontend', 'archived', nimbus, ['frontend']],
    ['Todo nimbus', 'todo', nimbus, []],
  ];
  for (const [name, status, project, tags] of rows)
    await sql`insert into tasks (project_id, title, status, tags, created_by, assignee_id) values (${project}, ${title(name)}, ${status}, ${tags}, ${userId}, ${userId})`;
});
test.afterAll(async () => {
  await sql`delete from projects where id in (${atlas}, ${nimbus})`;
  await sql`delete from teams where id = ${team}`;
  await sql`delete from sessions where user_id = ${userId}`;
  await sql`delete from users where id = ${userId}`;
  await sql.end();
});
test.beforeEach(async ({ context, baseURL }: { context: BrowserContext; baseURL?: string }) => {
  await context.addCookies([
    { name: 'prismage_session', value: token, url: baseURL!, httpOnly: true, sameSite: 'Lax' },
  ]);
});

const row = (page: Page, name: string) =>
  page.getByRole('button', { name: title(name), exact: true });
const status = (page: Page) => page.getByRole('button', { name: /^Status:/ });
const filters = (page: Page) => page.getByRole('button', { name: /^Filters/ });
const params = (page: Page) => new URL(page.url()).searchParams;
const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

for (const viewport of [
  { width: 1440, height: 1080 },
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  const mobile = viewport.width < 640;
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('default state, keyboard-only status selection, last-status guard and Clear', async ({
      page,
    }) => {
      await page.goto('/tasks');
      await expect(row(page, 'Todo frontend')).toBeVisible();
      await expect(status(page)).toHaveText(/Status:\s*To do, Doing, Blocked/);
      await expect(page.getByRole('button', { name: 'Remove filter: Assignee Me' })).toBeVisible();
      await expect(filters(page)).toContainText('1');
      await expect(row(page, 'Done frontend')).toHaveCount(0);
      await expect(row(page, 'Archived frontend')).toHaveCount(0);
      await expect(page.getByText('3 tasks shown')).toBeVisible();
      // One row for search + Status + Filters on desktop; two rows on a phone.
      const search = (await page.getByRole('searchbox', { name: 'Search tasks' }).boundingBox())!;
      const trigger = (await status(page).boundingBox())!;
      const panel = (await filters(page).boundingBox())!;
      if (mobile) {
        expect(trigger.y).toBeGreaterThan(search.y + search.height - 1);
        expect(Math.abs(trigger.y - panel.y)).toBeLessThan(2);
        for (const box of [search, trigger, panel]) expect(box.height).toBeGreaterThanOrEqual(44);
      } else {
        expect(Math.abs(search.y - trigger.y)).toBeLessThan(2);
        expect(trigger.x).toBeGreaterThan(search.x + search.width - 1);
        expect(panel.x).toBeGreaterThan(trigger.x + trigger.width - 1);
        expect(Math.round(trigger.width)).toBe(256);
        expect(Math.round(panel.width)).toBe(144);
      }
      expect(await noHorizontalScroll(page)).toBe(true);

      // Keyboard only: open, move to Archived, toggle; the menu stays open; Esc returns focus.
      await status(page).focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menuitemcheckbox')).toHaveCount(5);
      await page.keyboard.press('End');
      // Radix moves focus asynchronously: Space must hit the item End moved to.
      await expect(page.getByRole('menuitemcheckbox', { name: /^Archived/ })).toBeFocused();
      await page.keyboard.press('Space');
      await expect(page.getByRole('menuitemcheckbox', { name: /^Archived/ })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await expect(page.getByRole('menu')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(status(page)).toBeFocused();
      expect(params(page).get('statuses')).toBe('todo,doing,blocked,archived');
      await expect(row(page, 'Archived frontend')).toBeVisible();
      await expect(status(page)).toHaveClass(/border-primary/);

      // The last checked status cannot be unchecked.
      await page.goto('/tasks?statuses=done');
      await status(page).click();
      const done = page.getByRole('menuitemcheckbox', { name: /^Done/ });
      await expect(done).toHaveAttribute('aria-disabled', 'true');
      await expect(page.getByText('At least one status stays selected.')).toBeVisible();
      // aria-disabled items are refused by the app, but Playwright would wait for them.
      await done.click({ force: true });
      await expect(done).toHaveAttribute('aria-checked', 'true');
      expect(params(page).get('statuses')).toBe('done');
      await page.keyboard.press('Escape');

      // Clear filters: no chips, assignee=all, default statuses, focus in the search field.
      await page.getByRole('button', { name: 'Clear filters' }).click();
      await expect(page.getByRole('group', { name: 'Active filters' })).toHaveCount(0);
      expect(params(page).get('assignee')).toBe('all');
      expect(params(page).get('statuses')).toBeNull();
      await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toBeFocused();
      await expect(status(page)).toHaveText(/Status:\s*To do, Doing, Blocked/);
    });

    test('Filters popover, tag chip, reload, legacy link and project tab', async ({ page }) => {
      await page.goto('/tasks?assignee=all');
      await filters(page).click();
      const popover = page.getByRole('dialog');
      await popover.getByRole('checkbox', { name: 'frontend' }).click();
      await expect(page.getByRole('button', { name: 'Remove filter: Tag frontend' })).toBeVisible();
      await expect(filters(page)).toContainText('1');
      // Mobile: the popover stays inside the viewport.
      const box = (await popover.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      if (mobile) expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      await popover.getByRole('button', { name: 'Done' }).click();
      await expect(filters(page)).toBeFocused();
      await expect(row(page, 'Doing backend')).toHaveCount(0);
      await expect(row(page, 'Todo frontend')).toBeVisible();

      await page.reload();
      expect(params(page).get('tags')).toBe('frontend');
      await expect(page.getByRole('button', { name: 'Remove filter: Tag frontend' })).toBeVisible();
      await page.getByRole('button', { name: 'Remove filter: Tag frontend' }).click();
      await expect(row(page, 'Doing backend')).toBeVisible();
      await expect(filters(page)).toBeFocused();

      // Project select inside the popover keeps it open.
      await filters(page).click();
      await page.getByRole('combobox', { name: 'Filter by project' }).click();
      await page.getByRole('option', { name: `Nimbus ${suffix}` }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(
        page.getByRole('button', { name: `Remove filter: Project Nimbus ${suffix}` }),
      ).toBeVisible();
      await page.keyboard.press('Escape');

      // Legacy Show done link, migrated on the next change.
      await page.goto('/tasks?assignee=all&showDone=true');
      await expect(row(page, 'Done frontend')).toBeVisible();
      await expect(status(page)).toHaveText(/Status:\s*To do, Doing, Done/);
      await page.getByRole('searchbox', { name: 'Search tasks' }).fill('Todo');
      await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('Todo');
      await expect.poll(() => params(page).get('statuses')).toBe('todo,doing,done');
      expect(params(page).get('showDone')).toBeNull();

      // Project Tasks tab: same controls, no Project field without sub-projects.
      await page.goto(`/projects/${atlas}?tab=tasks&assignee=all`);
      await expect(status(page)).toBeVisible();
      await filters(page).click();
      await expect(page.getByRole('combobox', { name: 'Filter by assignee' })).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Filter by project' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      expect(await noHorizontalScroll(page)).toBe(true);
    });
  });
}

test('360px width has no horizontal scroll with the menu and popover open', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/tasks?assignee=all&tags=frontend');
  await expect(row(page, 'Todo frontend')).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await status(page).click();
  const menu = (await page.getByRole('menu').boundingBox())!;
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(360);
  for (const item of await page.getByRole('menuitemcheckbox').all())
    expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await noHorizontalScroll(page)).toBe(true);
});

// Popover and menu fade in: capture them settled.
async function shot(page: Page, name: string) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/${name}` });
}

test('mockup comparison screenshots', async ({ page }) => {
  test.skip(!shots, 'S1_SHOTS_DIR not set');
  mkdirSync(shots!, { recursive: true });
  // Mockup state: Assignee Me, tag frontend, To do + Doing + Archived, Status menu open on Done.
  const state = '/tasks?tags=frontend&statuses=todo,doing,archived';
  for (const [theme, scheme] of [
    ['dark', 'dark'],
    ['light', 'light'],
  ] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript((value) => localStorage.setItem('prismage-theme', value), theme);
    await page.setViewportSize({ width: 1440, height: 1080 });
    await page.goto(state);
    await expect(row(page, 'Todo frontend')).toBeVisible();
    await status(page).click();
    await page.getByRole('menuitemcheckbox', { name: /^Done/ }).focus();
    await shot(page, `${theme}-1440-status-menu.png`);
    await page.keyboard.press('Escape');
    await filters(page).click();
    await shot(page, `${theme}-1440-filters-popover.png`);
    await page.keyboard.press('Escape');
  }
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(state);
  await expect(row(page, 'Todo frontend')).toBeVisible();
  await shot(page, 'dark-390-default.png');
  await status(page).click();
  await shot(page, 'dark-390-status-menu.png');
  await page.keyboard.press('Escape');
  await filters(page).click();
  await shot(page, 'dark-390-filters-popover.png');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 1080 });
  await page.goto(`/projects/${atlas}?tab=tasks&assignee=all`);
  await expect(status(page)).toBeVisible();
  await shot(page, 'dark-1440-project-tab.png');
});
