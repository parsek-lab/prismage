import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext } from '@playwright/test';
import postgres from 'postgres';

const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const writerId = randomUUID();
const readerId = randomUUID();
const projectId = randomUUID();
const taskId = randomUUID();
const otherId = randomUUID();
const writerName = `Task writer ${suffix}`;
const readerName = `Task reader ${suffix}`;
const taskTitle = `Public task ${suffix}`;
const otherTitle = `Other task ${suffix}`;
const tokens = new Map<string, string>();
async function signIn(context: BrowserContext, origin: string, userId: string) {
  await context.clearCookies();
  await context.addCookies([
    {
      name: 'prismage_session',
      value: tokens.get(userId)!,
      url: origin,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
}
const writerTeam = randomUUID();
const readerTeam = randomUUID();
test.beforeAll(async () => {
  for (const [id, name] of [
    [writerId, writerName],
    [readerId, readerName],
  ]) {
    await sql`insert into users (id, email, name, status, last_login_at) values (${id!}, ${`${id}@tasks-e2e.invalid`}, ${name!}, 'active', now())`;
    const token = randomBytes(32).toString('hex');
    tokens.set(id!, token);
    await sql`insert into sessions (id, user_id, expires_at) values (${createHash('sha256').update(token).digest('hex')}, ${id!}, ${new Date(Date.now() + 86_400_000)})`;
  }
  await sql`insert into projects (id, name) values (${projectId}, ${`Task project ${suffix}`})`;
  await sql`insert into teams (id, name) values (${writerTeam}, ${`Writers ${suffix}`}), (${readerTeam}, ${`Readers ${suffix}`})`;
  await sql`insert into team_members (team_id, user_id) values (${writerTeam}, ${writerId}), (${readerTeam}, ${readerId})`;
  await sql`insert into project_teams (project_id, team_id, level) values (${projectId}, ${writerTeam}, 'write'), (${projectId}, ${readerTeam}, 'read')`;
  await sql`insert into tasks (id, project_id, title, created_by, assignee_id) values (${taskId}, ${projectId}, ${taskTitle}, ${writerId}, ${readerId}), (${otherId}, ${projectId}, ${otherTitle}, ${writerId}, null)`;
  await sql`insert into task_subscribers (task_id, user_id) values (${taskId}, ${writerId}), (${taskId}, ${readerId}), (${otherId}, ${writerId})`;
});
test.afterAll(async () => {
  // An asset added from a task is owned by its project, whose foreign key restricts deletion.
  await sql`delete from assets where uploaded_by in (${writerId}, ${readerId})`;
  await sql`delete from projects where id = ${projectId}`;
  await sql`delete from teams where id in (${writerTeam}, ${readerTeam})`;
  await sql`delete from audit_log where actor_id in (${writerId}, ${readerId})`;
  await sql`delete from sessions where user_id in (${writerId}, ${readerId})`;
  await sql`delete from users where id in (${writerId}, ${readerId})`;
  await sql.end();
});

test('reader filter defaults to me, deep-links outside the filter and manages self subscription', async ({
  page,
  context,
  baseURL,
}) => {
  await signIn(context, baseURL!, readerId);
  await page.goto(`/projects/${projectId}?tab=tasks`);
  // Assigned to me is the default: its chip is active and the assignee filter selects it.
  const meChip = page
    .getByRole('group', { name: 'Active filters' })
    .getByLabel('Remove filter: Assignee Me');
  await expect(meChip).toBeVisible();
  await expect(page.getByRole('button', { name: taskTitle, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: otherTitle, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /^Filters/ }).click();
  const assignee = page.getByRole('combobox', { name: 'Filter by assignee' });
  await expect(assignee).toHaveText('Assigned to me');
  await assignee.click();
  await page.getByRole('option', { name: 'All assignees', exact: true }).click();
  await expect(page).toHaveURL(/assignee=all/);
  await expect(assignee).toHaveText('All assignees');
  await page.keyboard.press('Escape');
  await expect(meChip).toHaveCount(0);
  await expect(page.getByRole('button', { name: otherTitle, exact: true })).toBeVisible();
  await page.goto(`/projects/${projectId}?tab=tasks&assignee=me&task=${otherId}`);
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByLabel('Title', { exact: true })).toHaveValue(otherTitle);
  await expect(sheet.getByLabel('Title', { exact: true })).toBeDisabled();
  await expect(sheet.getByLabel('Visibility')).toHaveCount(0);
  const subscribers = sheet.getByRole('region', { name: 'Subscribers' });
  await subscribers.getByRole('button', { name: 'Subscribe', exact: true }).click();
  await expect(subscribers.getByText(readerName, { exact: true })).toBeVisible();
  await expect(subscribers.getByRole('button', { name: /^Add subscriber / })).toHaveCount(0);
  await subscribers.getByRole('button', { name: 'Unsubscribe', exact: true }).click();
  await expect(subscribers.getByText(readerName, { exact: true })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).not.toHaveURL(/&task=/);
  await expect(page.getByRole('button', { name: otherTitle, exact: true })).toHaveCount(0);
});

test('writer edits status, adds a public asset, manages subscribers and notifies the web bell', async ({
  page,
  context,
  baseURL,
}) => {
  await signIn(context, baseURL!, writerId);
  await page.goto(`/projects/${projectId}?tab=tasks&task=${taskId}`);
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByLabel('Title', { exact: true })).toHaveValue(taskTitle);
  const subscribers = sheet.getByRole('region', { name: 'Subscribers' });
  await expect(subscribers.getByText(readerName, { exact: true })).toBeVisible();
  const removeReader = subscribers.getByRole('button', {
    name: `Remove ${readerName} from subscribers`,
  });
  await removeReader.click();
  await expect(removeReader).toHaveCount(0);
  await subscribers.getByRole('button', { name: `Add subscriber ${readerName}` }).click();
  await expect(removeReader).toBeVisible();
  await sheet.getByRole('combobox', { name: 'Status', exact: true }).click();
  await page.getByRole('option', { name: 'Doing', exact: true }).click();
  await sheet.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await page.goto(`/projects/${projectId}?tab=tasks&task=${taskId}`);
  await expect(sheet.getByRole('combobox', { name: 'Status', exact: true })).toContainText('Doing');
  // The sheet lists its assets, with their add controls, under the Assets tab.
  await sheet.getByRole('tab', { name: /^Assets \(/ }).click();
  const attached = sheet.getByRole('tabpanel', { name: /^Assets \(/ });
  await attached.getByRole('button', { name: 'Add external URL', exact: true }).click();
  const add = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Add external URL', exact: true }) });
  await add.getByLabel('Name', { exact: true }).fill(`Document ${suffix}`);
  await add.getByLabel('URL', { exact: true }).fill('https://example.com/release');
  await add.getByRole('button', { name: 'Add external URL', exact: true }).click();
  await expect(add).toHaveCount(0);
  await expect(attached.getByText(`Document ${suffix}`, { exact: true })).toBeVisible();
  // Detaching is a task-context action: the writer can remove the asset from this task here.
  await attached.getByRole('button', { name: `Document ${suffix}`, exact: true }).click();
  const details = page.getByRole('dialog', { name: `Document ${suffix}` });
  await expect(
    details.getByRole('button', { name: 'Detach from task', exact: true }),
  ).toBeVisible();
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  // The details layer is gone once the task sheet is the only dialog again.
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page
    .getByRole('dialog', { name: taskTitle })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await page.getByRole('tab', { name: 'Assets', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: `Document ${suffix}` });
  await expect(row.getByRole('link', { name: taskTitle, exact: true })).toBeVisible();
  await row.getByRole('button', { name: `Document ${suffix}`, exact: true }).click();
  // The project listing shows the task link, but detaching is not offered outside the task.
  await expect(details).toBeVisible();
  await expect(details.getByRole('button', { name: /^Remove from (task|project)$/ })).toHaveCount(
    0,
  );
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await signIn(context, baseURL!, readerId);
  await page.goto('/');
  // The unread count sits on the Dashboard nav item and the dashboard lists the notification.
  await expect(
    page.getByRole('link', { name: /^Dashboard, \d+ unread notifications?$/ }),
  ).toBeVisible();
  const notification = page.getByRole('button', {
    name: new RegExp(`^Preview .*changed ${taskTitle} from To do to Doing`),
  });
  await expect(notification).toBeVisible();
  await notification.click();
  await page.getByRole('link', { name: 'Open task', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`task=${taskId}`));
  await expect(page.getByRole('dialog').getByLabel('Title', { exact: true })).toHaveValue(
    taskTitle,
  );
});
