import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext } from '@playwright/test';
import postgres from 'postgres';

// Creates a project through the UI. The session is inserted
// directly into the test database; no session-minting route exists.

const databaseUrl = process.env.DATABASE_URL_TEST;
if (!databaseUrl || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(databaseUrl).pathname))
  throw new Error('A prismage_test database is required');

const sql = postgres(databaseUrl, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const projectName = `E2E Project ${suffix}`;
let token = '';
let userId = '';
let guestId = '';

async function signIn(context: BrowserContext, baseURL: string) {
  await context.addCookies([
    { name: 'prismage_session', value: token, url: baseURL, httpOnly: true, sameSite: 'Lax' },
  ]);
}

const firstTeam = randomUUID();
const secondTeam = randomUUID();
const guestTeam = randomUUID();
test.beforeAll(async () => {
  const inserted = await sql`
    insert into users (email, is_admin, status, name, last_login_at)
    values (${`e2e-${suffix}@example.invalid`}, false, 'active', 'E2E Creator', now())
    returning id`;
  userId = inserted[0]?.id as string;
  const guest =
    await sql`insert into users (email, is_admin, status, name) values (${`guest-${suffix}@example.invalid`}, false, 'active', 'E2E Guest') returning id`;
  guestId = guest[0]?.id as string;
  await sql`insert into teams (id, name) values (${firstTeam}, ${`First ${suffix}`}), (${secondTeam}, ${`Second ${suffix}`}), (${guestTeam}, ${`Guests ${suffix}`})`;
  await sql`insert into team_members (team_id, user_id) values (${firstTeam}, ${userId}), (${secondTeam}, ${userId}), (${guestTeam}, ${guestId})`;
  token = randomBytes(32).toString('hex');
  await sql`
    insert into sessions (id, user_id, expires_at)
    values (${createHash('sha256').update(token).digest('hex')}, ${userId},
            ${new Date(Date.now() + 86_400_000)})`;
});

test.afterAll(async () => {
  await sql`delete from projects where id in (
    select resource_id from audit_log where actor_id = ${userId} and action = 'project.create'
  )`;
  await sql`delete from teams where id in (${firstTeam}, ${secondTeam}, ${guestTeam})`;
  await sql`delete from audit_log where actor_id = ${userId}`;
  await sql`delete from sessions where user_id = ${userId}`;
  await sql`delete from users where id in (${userId}, ${guestId})`;
  await sql.end();
});

test('creates a project with team access and lists the project', async ({
  page,
  context,
  baseURL,
}) => {
  await signIn(context, baseURL ?? 'http://localhost:5174');

  await page.goto('/projects');
  await expect(page).toHaveURL(/\/projects$/);

  await expect(page.getByRole('link', { name: 'Clients' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Filter by client' })).toHaveCount(0);
  await page.getByRole('button', { name: 'New project' }).click();
  const projectDialog = page.getByRole('dialog');
  await projectDialog.getByLabel('Name').fill(projectName);
  await expect(projectDialog.getByText('Clients', { exact: true })).toHaveCount(0);
  await expect(projectDialog.getByRole('checkbox', { name: `First ${suffix}` })).not.toBeChecked();
  await expect(projectDialog.getByRole('checkbox', { name: `Second ${suffix}` })).not.toBeChecked();
  await expect(projectDialog.getByText('Select at least one team.')).toBeVisible();
  await expect(projectDialog.getByRole('button', { name: 'Create project' })).toBeDisabled();
  await projectDialog.getByRole('checkbox', { name: `First ${suffix}` }).click();
  await projectDialog.getByRole('checkbox', { name: `Second ${suffix}` }).click();
  await expect(
    projectDialog.getByRole('combobox', { name: `Access for Second ${suffix}` }),
  ).toContainText('Can edit');
  await expect(projectDialog.getByRole('checkbox', { name: `Guests ${suffix}` })).not.toBeChecked();
  await projectDialog.getByRole('button', { name: 'Create project' }).click();

  await expect(page.getByRole('link', { name: projectName, exact: true })).toBeVisible();
  await expect(page.getByRole('columnheader')).toHaveText([
    'Cover',
    'Name',
    'Status',
    'Updated',
    'Actions',
  ]);
  await page.getByRole('link', { name: projectName, exact: true }).click();
  await page.getByRole('button', { name: /^Edit project / }).click();
  const edit = page.getByRole('dialog');
  await expect(edit.getByRole('checkbox', { name: `First ${suffix}` })).toBeChecked();
  await expect(edit.getByRole('checkbox', { name: `Guests ${suffix}` })).not.toBeChecked();
  await edit.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Delete project' })).toHaveCount(0);

  for (const path of ['/clients', `/clients/${randomUUID()}`]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to Dashboard' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Clients' })).toHaveCount(0);
  }
});
