import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const userId = randomUUID();
const parentId = randomUUID();
const childId = randomUUID();
const otherId = randomUUID();
const teamId = randomUUID();
const taskId = randomUUID();
const taskTitle = `Child task ${suffix}`;
const noteBody = `Child note ${suffix}`;
const assetName = `Child asset ${suffix}`;
const taskAssetName = `Task asset ${suffix}`;
const parentName = `Parent ${suffix}`;
const childName = `Child ${suffix}`;
const otherName = `Other ${suffix}`;
const propertyKey = `key-${suffix}`;
const token = randomBytes(32).toString('hex');

test.beforeAll(async () => {
  await sql`insert into users (id, email, name, status, last_login_at) values (${userId}, ${`${userId}@nested-e2e.invalid`}, 'Nested writer', 'active', now())`;
  await sql`insert into sessions (id, user_id, expires_at) values (${createHash('sha256').update(token).digest('hex')}, ${userId}, ${new Date(Date.now() + 86_400_000)})`;
  await sql`insert into teams (id, name) values (${teamId}, ${`Nested ${suffix}`})`;
  await sql`insert into team_members (team_id, user_id) values (${teamId}, ${userId})`;
  await sql`insert into projects (id, name, status) values (${parentId}, ${parentName}, 'active'), (${otherId}, ${otherName}, 'active')`;
  await sql`insert into projects (id, name, status, parent_id) values (${childId}, ${childName}, 'active', ${parentId})`;
  for (const project of [parentId, childId, otherId])
    await sql`insert into project_teams (project_id, team_id, level) values (${project}, ${teamId}, 'write')`;
  await sql`insert into tasks (id, project_id, title, created_by, assignee_id) values (${taskId}, ${childId}, ${taskTitle}, ${userId}, ${userId})`;
  await sql`insert into notes (project_id, body, created_by) values (${childId}, ${noteBody}, ${userId})`;
  await sql`insert into properties (project_id, key, value, created_by) values (${childId}, ${propertyKey}, 'from child', ${userId}), (${otherId}, ${propertyKey}, 'already here', ${userId})`;
  const assetId = randomUUID();
  await sql`insert into assets (id, kind, status, name, url, uploaded_by) values (${assetId}, 'link', 'ready', ${assetName}, 'https://example.com/doc', ${userId})`;
  await sql`insert into project_assets (project_id, asset_id, created_by) values (${childId}, ${assetId}, ${userId})`;
  const taskAssetId = randomUUID();
  await sql`insert into assets (id, kind, status, name, url, uploaded_by) values (${taskAssetId}, 'link', 'ready', ${taskAssetName}, 'https://example.com/task', ${userId})`;
  await sql`insert into project_assets (task_id, asset_id, created_by) values (${taskId}, ${taskAssetId}, ${userId})`;
});
test.afterAll(async () => {
  // A moved task gives its assets an owner project, whose foreign key restricts project deletion.
  await sql`delete from assets where uploaded_by = ${userId}`;
  await sql`delete from projects where id in (${parentId}, ${childId}, ${otherId})`;
  await sql`delete from teams where id = ${teamId}`;
  await sql`delete from audit_log where actor_id = ${userId}`;
  await sql`delete from sessions where user_id = ${userId}`;
  await sql`delete from users where id = ${userId}`;
  await sql.end();
});
test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([
    { name: 'prismage_session', value: token, url: baseURL!, httpOnly: true, sameSite: 'Lax' },
  ]);
});

test('indents children under their parent in the list', async ({ page }) => {
  await page.goto('/projects');
  // The list groups children under their parent and indents them instead of naming the parent.
  await expect(page.getByText(`Part of ${parentName}`)).toHaveCount(0);
  const rows = page.getByRole('row');
  const parentRow = rows.filter({ hasText: parentName }).first();
  const childRow = rows.filter({ hasText: childName }).first();
  // Indentation is padding inside the name cell, so compare computed padding, not cell positions.
  const padding = (row: typeof parentRow) =>
    row
      .locator('td')
      .nth(1)
      .evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingLeft));
  await expect(childRow.getByRole('link', { name: childName, exact: true })).toBeVisible();
  expect(await padding(childRow)).toBeGreaterThan(await padding(parentRow));
});

test('one switch shows or hides child items and is kept in the URL', async ({ page }) => {
  await page.goto(`/projects/${parentId}?tab=notes`);
  const toggle = page.getByRole('switch', { name: 'Include child projects' });
  await expect(toggle).toBeChecked();
  await expect(page.getByText(noteBody)).toBeVisible();
  // The child's note links its project inside the Notes panel; the switch label names it too.
  const notes = page.getByRole('tabpanel', { name: 'Notes' });
  await expect(notes.getByRole('link', { name: childName, exact: true })).toBeVisible();
  await toggle.click();
  await expect(page).toHaveURL(/children=off/);
  await expect(page.getByText(noteBody)).toHaveCount(0);
  await expect(notes.getByRole('link', { name: childName, exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Assets' }).click();
  await expect(page.getByText(assetName)).toHaveCount(0);
  await expect(page).toHaveURL(/children=off/);
  await page.getByRole('switch', { name: 'Include child projects' }).click();
  await expect(page.getByText(assetName)).toBeVisible();
});

test('lets deleting a task choose what happens to its assets and moves them with the task', async ({
  page,
}) => {
  await page.goto(`/projects/${childId}?tab=assets`);
  await expect(page.getByRole('link', { name: taskTitle })).toBeVisible();
  await page.getByRole('button', { name: assetName, exact: true }).click();
  const details = page.getByRole('dialog', { name: assetName, exact: true });
  await expect(
    details.getByRole('combobox', { name: `Access for Nested ${suffix}`, exact: true }),
  ).toBeVisible();
  await expect(
    details.getByRole('combobox', { name: 'Destination project', exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.goto(`/projects/${childId}?tab=tasks`);
  await page.getByRole('button', { name: `Actions for ${taskTitle}` }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  // Task deletion lists its assets and asks what happens to them instead of deleting them.
  const remove = page.getByRole('alertdialog');
  await expect(remove.getByRole('list', { name: 'Assets of this task' })).toContainText(
    taskAssetName,
  );
  await expect(remove.getByRole('button', { name: 'Leave them in the project' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: `Actions for ${taskTitle}` }).click();
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  const move = page.getByRole('dialog');
  await expect(move).toContainText('team overrides are cleared');
  await expect(move).toContainText('Its notes, assets and all of its subtasks move with it.');
  await move.getByRole('combobox', { name: 'Destination project' }).click();
  await page.getByRole('option', { name: otherName, exact: true }).click();
  await expect(move).toContainText(
    `Move task and assets to ${otherName}? Assets will inherit its permissions.`,
  );
  await move.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(page.getByRole('button', { name: taskTitle, exact: true })).toHaveCount(0);
  await page.goto(`/projects/${otherId}?tab=tasks`);
  await expect(page.getByRole('button', { name: taskTitle, exact: true })).toBeVisible();
  await page.goto(`/projects/${otherId}?tab=tasks&task=${taskId}`);
  await expect(page.getByRole('dialog').getByText(taskTitle).first()).toBeVisible();
  await page
    .getByRole('dialog')
    .getByRole('tab', { name: /^Assets \(/ })
    .click();
  await expect(page.getByRole('dialog').getByText(taskAssetName)).toBeVisible();
  await page.goto(`/projects/${childId}?tab=assets`);
  await expect(page.getByText(assetName).first()).toBeVisible();
  await expect(page.getByText(taskAssetName)).toHaveCount(0);
});

test('asks before repeating a property key at the destination', async ({ page }) => {
  await page.goto(`/projects/${childId}?tab=properties`);
  await page
    .getByRole('button', { name: `Actions for ${propertyKey}` })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  const move = page.getByRole('dialog');
  await move.getByRole('combobox', { name: 'Destination project' }).click();
  await page.getByRole('option', { name: otherName, exact: true }).click();
  await move.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(move).toContainText('Moving it will repeat the key there');
  await move.getByRole('button', { name: 'Move anyway' }).click();
  await expect(move).toHaveCount(0);
  await page.goto(`/projects/${otherId}?tab=properties`);
  await expect(page.getByRole('button', { name: `Actions for ${propertyKey}` })).toHaveCount(2);
});
