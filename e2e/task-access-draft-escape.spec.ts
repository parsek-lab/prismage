import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import postgres from 'postgres';

// B1: Escape on the read-only assignee confirmation closes only that confirmation. The draft sheet
// stays open with its values, nothing is created, and a later explicit save creates exactly one task.
const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A prismage_test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(3).toString('hex');
const writerId = randomUUID();
const targetId = randomUUID();
const projectId = randomUUID();
const projectName = `Access drafts ${suffix}`;
const writerTeam = randomUUID();
const readerTeam = randomUUID();
const parentId = randomUUID();
const parentTitle = `Parent ${suffix}`;
const targetName = `Reader ${suffix}`;
const token = randomBytes(32).toString('hex');
/** The propagation race is timing-dependent, so every entry point is exercised repeatedly. */
const REPEATS = 10;

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  for (const [id, name] of [
    [writerId, `Writer ${suffix}`],
    [targetId, targetName],
  ] as const)
    await sql`insert into users (id, email, name, status, last_login_at)
      values (${id}, ${`${id}@example.invalid`}, ${name}, 'active', now())`;
  await sql`insert into sessions (id, user_id, expires_at)
    values (${createHash('sha256').update(token).digest('hex')}, ${writerId}, ${new Date(Date.now() + 86_400_000)})`;
  await sql`insert into projects (id, name) values (${projectId}, ${projectName})`;
  await sql`insert into teams (id, name) values (${writerTeam}, ${`Writers ${suffix}`}), (${readerTeam}, ${`Readers ${suffix}`})`;
  await sql`insert into team_members (team_id, user_id) values (${writerTeam}, ${writerId}), (${readerTeam}, ${targetId})`;
  await sql`insert into project_teams (project_id, team_id, level)
    values (${projectId}, ${writerTeam}, 'write'), (${projectId}, ${readerTeam}, 'read')`;
  await sql`insert into tasks (id, project_id, title, created_by) values (${parentId}, ${projectId}, ${parentTitle}, ${writerId})`;
});
test.afterAll(async () => {
  await sql.end();
});

async function signIn(context: BrowserContext, origin: string) {
  await context.addCookies([
    { name: 'prismage_session', value: token, url: origin, httpOnly: true, sameSite: 'Lax' },
  ]);
}
const stored = async (title: string) =>
  (
    await sql<{ parent_id: string | null }[]>`select parent_id from tasks where title = ${title}`
  ).map((row) => row.parent_id);
const accessDialog = (page: Page) =>
  page.getByRole('alertdialog', { name: 'Make the task editable?' });

async function pickReader(page: Page, sheet: Locator) {
  await sheet.locator('#task-assignee').click();
  await page.getByRole('option', { name: targetName }).click();
  await expect(sheet.locator('#task-assignee')).toContainText(targetName);
}

/** Save, Escape on the access dialog (at once or after a pause), then check that only it closed. */
async function escapeKeepsDraft(page: Page, sheet: Locator, title: string, immediate: boolean) {
  await sheet.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(accessDialog(page)).toBeVisible();
  if (!immediate) await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await expect(accessDialog(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(sheet).toBeVisible();
  await expect(sheet.getByLabel('Title', { exact: true })).toHaveValue(title);
  await expect(sheet.locator('#task-assignee')).toContainText(targetName);
  expect(await stored(title)).toEqual([]);
}

/** An explicit save answered No creates the task exactly once. */
async function saveOnce(page: Page, sheet: Locator, title: string) {
  await sheet.getByRole('button', { name: 'Create task', exact: true }).click();
  await accessDialog(page).getByRole('button', { name: 'No', exact: true }).click();
  await expect(accessDialog(page)).toHaveCount(0);
  await expect.poll(async () => (await stored(title)).length).toBe(1);
  await page.waitForTimeout(200);
  return stored(title);
}

for (let i = 0; i < REPEATS; i++) {
  const immediate = i % 2 === 0;

  test(`plain draft from the dashboard keeps its values on Escape (#${i})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await signIn(context, baseURL!);
    await page.goto('/');
    await page.getByRole('combobox', { name: 'Project for the new task' }).click();
    await page.getByRole('option', { name: projectName }).click();
    const title = `Plain ${suffix} ${i}`;
    await page.getByLabel('New task title').fill(title);
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByLabel('Title', { exact: true })).toHaveValue(title);
    await pickReader(page, sheet);
    await escapeKeepsDraft(page, sheet, title, immediate);
    expect(await saveOnce(page, sheet, title)).toEqual([null]);
  });

  test(`quick-add draft keeps its edits on Escape (#${i})`, async ({ page, context, baseURL }) => {
    await signIn(context, baseURL!);
    await page.goto(`/projects/${projectId}?tab=tasks`);
    await page.getByLabel('New task title').fill(`Quick ${suffix} ${i}`);
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    const sheet = page.getByRole('dialog');
    const title = `Quick ${suffix} ${i} edited`;
    await sheet.getByLabel('Title', { exact: true }).fill(title);
    await sheet.getByLabel('Description (Markdown)').fill(`Body ${i}`);
    await pickReader(page, sheet);
    await escapeKeepsDraft(page, sheet, title, immediate);
    await expect(sheet.getByLabel('Description (Markdown)')).toHaveValue(`Body ${i}`);
    expect(await saveOnce(page, sheet, title)).toEqual([null]);
  });

  test(`subtask draft keeps its values and parent on Escape (#${i})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await signIn(context, baseURL!);
    await page.goto(`/projects/${projectId}?tab=tasks&task=${parentId}`);
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByLabel('Title', { exact: true })).toHaveValue(parentTitle);
    await sheet.getByRole('button', { name: 'Add subtask', exact: true }).click();
    const title = `Sub ${suffix} ${i}`;
    await sheet.getByLabel('Title', { exact: true }).fill(title);
    await pickReader(page, sheet);
    await escapeKeepsDraft(page, sheet, title, immediate);
    await expect(sheet.getByText('New subtask')).toBeVisible();
    await expect(sheet.getByText(parentTitle)).toBeVisible();
    expect(await saveOnce(page, sheet, title)).toEqual([parentId]);
  });
}

test('Cancel and the dialog overlay keep a quick-add draft, then Yes creates it once', async ({
  page,
  context,
  baseURL,
}) => {
  await signIn(context, baseURL!);
  await page.goto(`/projects/${projectId}?tab=tasks`);
  const title = `Overlay ${suffix}`;
  await page.getByLabel('New task title').fill(title);
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await pickReader(page, sheet);
  const save = sheet.getByRole('button', { name: 'Create task', exact: true });
  await save.click();
  await expect(accessDialog(page)).toBeVisible();
  // Outside the dialog box, on its overlay: an alert dialog ignores it and the sheet stays open.
  await page.mouse.click(5, 5);
  await page.waitForTimeout(300);
  await expect(accessDialog(page)).toBeVisible();
  await accessDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(accessDialog(page)).toHaveCount(0);
  await expect(sheet.getByLabel('Title', { exact: true })).toHaveValue(title);
  expect(await stored(title)).toEqual([]);
  await save.click();
  await accessDialog(page).getByRole('button', { name: 'Yes', exact: true }).click();
  await expect.poll(async () => (await stored(title)).length).toBe(1);
  const [row] = await sql<{ id: string }[]>`select id from tasks where title = ${title}`;
  const grants = await sql<
    { level: string }[]
  >`select level from item_teams where resource_id = ${row!.id}`;
  expect(grants.map((grant) => grant.level).sort()).toEqual(['write', 'write']);
});
