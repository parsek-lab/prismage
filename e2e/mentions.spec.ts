import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const writerId = randomUUID();
const colleagueId = randomUUID();
const strangerId = randomUUID();
const projectId = randomUUID();
const taskId = randomUUID();
const sharedTeam = randomUUID();
const strangerTeam = randomUUID();
const colleagueName = `Mention colleague ${suffix}`;
const strangerName = `Mention stranger ${suffix}`;
const colleagueEmail = `${colleagueId}@mentions-e2e.invalid`;
const writerToken = randomBytes(32).toString('hex');

test.beforeAll(async () => {
  for (const [id, name] of [
    [writerId, `Mention writer ${suffix}`],
    [colleagueId, colleagueName],
    [strangerId, strangerName],
  ]) {
    await sql`insert into users (id, email, name, status, last_login_at) values (${id!}, ${`${id}@mentions-e2e.invalid`}, ${name!}, 'active', now())`;
  }
  await sql`insert into sessions (id, user_id, expires_at) values (${createHash('sha256').update(writerToken).digest('hex')}, ${writerId}, ${new Date(Date.now() + 86_400_000)})`;
  await sql`insert into projects (id, name) values (${projectId}, ${`Mention project ${suffix}`})`;
  await sql`insert into teams (id, name) values (${sharedTeam}, ${`Mention shared ${suffix}`}), (${strangerTeam}, ${`Mention other ${suffix}`})`;
  await sql`insert into team_members (team_id, user_id) values (${sharedTeam}, ${writerId}), (${sharedTeam}, ${colleagueId}), (${strangerTeam}, ${strangerId})`;
  await sql`insert into project_teams (project_id, team_id, level) values (${projectId}, ${sharedTeam}, 'write'), (${projectId}, ${strangerTeam}, 'write')`;
  await sql`insert into tasks (id, project_id, title, created_by) values (${taskId}, ${projectId}, ${`Mention task ${suffix}`}, ${writerId})`;
});
test.afterAll(async () => {
  await sql`delete from projects where id = ${projectId}`;
  await sql`delete from teams where id in (${sharedTeam}, ${strangerTeam})`;
  await sql`delete from audit_log where actor_id = ${writerId}`;
  await sql`delete from sessions where user_id = ${writerId}`;
  await sql`delete from users where id in (${writerId}, ${colleagueId}, ${strangerId})`;
  await sql.end();
});

test('@ in a task description picks a team colleague, who is subscribed on save', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([
    {
      name: 'prismage_session',
      value: writerToken,
      url: baseURL!,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await page.goto(`/projects/${projectId}?tab=tasks&task=${taskId}`);
  const sheet = page.getByRole('dialog');
  const description = sheet.getByRole('combobox', { name: 'Description' });
  await description.click();
  await description.pressSequentially('Please review @');
  const list = page.getByRole('listbox', { name: 'Mention a user' });
  await expect(list.getByRole('option', { name: new RegExp(colleagueName) })).toBeVisible();
  // A user outside every shared team is never offered.
  await expect(list.getByRole('option', { name: new RegExp(strangerName) })).toHaveCount(0);
  await description.press('Enter');
  await expect(description).toHaveValue(`Please review @${colleagueEmail} `);
  await expect(sheet.locator('.mention')).toHaveText(`@${colleagueName}`);
  expect(
    await sql`select 1 from task_subscribers where task_id = ${taskId} and user_id = ${colleagueId}`,
  ).toHaveLength(0);
  await sheet.getByRole('button', { name: 'Save changes' }).click();
  await expect(sheet).toBeHidden();
  await expect
    .poll(
      async () =>
        (
          await sql`select 1 from task_subscribers where task_id = ${taskId} and user_id = ${colleagueId}`
        ).length,
    )
    .toBe(1);
  const [{ count }] =
    await sql`select count(*)::int as count from notifications where user_id = ${colleagueId} and type = 'task_mentioned' and resource_id = ${taskId}`;
  expect(count).toBe(1);
});
