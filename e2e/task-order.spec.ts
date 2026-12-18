import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import postgres from 'postgres';

const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const userId = randomUUID();
const projectId = randomUUID();
const team = randomUUID();
const token = randomBytes(32).toString('hex');
const title = (name: string) => `${name} ${suffix}`;
const tasks = ['A', 'B', 'C'];

test.beforeAll(async () => {
  await sql`insert into users (id, email, name, status, last_login_at) values (${userId}, ${`${userId}@order-e2e.invalid`}, ${`Orderer ${suffix}`}, 'active', now())`;
  await sql`insert into sessions (id, user_id, expires_at) values (${createHash('sha256').update(token).digest('hex')}, ${userId}, ${new Date(Date.now() + 86_400_000)})`;
  await sql`insert into projects (id, name) values (${projectId}, ${`Order project ${suffix}`})`;
  await sql`insert into teams (id, name) values (${team}, ${`Orderers ${suffix}`})`;
  await sql`insert into team_members (team_id, user_id) values (${team}, ${userId})`;
  await sql`insert into project_teams (project_id, team_id, level) values (${projectId}, ${team}, 'read')`;
  // B is not assigned to the user, so the "assigned to me" filter hides it.
  for (const [index, name] of tasks.entries())
    await sql`insert into tasks (project_id, title, created_by, assignee_id, created_at) values (${projectId}, ${title(name)}, ${userId}, ${name === 'B' ? null : userId}, now() - ${(3 - index) * 60} * interval '1 second')`;
  await sql`insert into tasks (project_id, title, created_by, assignee_id, due_date) values (${projectId}, ${title('D')}, ${userId}, ${userId}, '2030-01-01')`;
});
test.afterAll(async () => {
  await sql`delete from projects where id = ${projectId}`;
  await sql`delete from teams where id = ${team}`;
  await sql`delete from sessions where user_id = ${userId}`;
  await sql`delete from users where id = ${userId}`;
  await sql.end();
});

const order = (page: Page) =>
  page
    .getByRole('button', { name: /^Reorder / })
    .evaluateAll(
      (els, tail) => els.map((el) => el.getAttribute('aria-label')!.slice(8, -tail)),
      suffix.length + 1,
    );
async function keyboardMove(page: Page, name: string, key: 'ArrowUp' | 'ArrowDown') {
  await page.getByRole('button', { name: `Reorder ${title(name)}` }).focus();
  // dnd-kit measures the rows between key presses; pressing too fast drops the move.
  await page.keyboard.press('Space');
  await page.waitForTimeout(200);
  await page.keyboard.press(key);
  await page.waitForTimeout(200);
  await page.keyboard.press('Space');
}

test('personal order of undated tasks is shared by every view and survives filters', async ({
  page,
  context,
  baseURL,
}: {
  page: Page;
  context: BrowserContext;
  baseURL?: string;
}) => {
  await context.addCookies([
    { name: 'prismage_session', value: token, url: baseURL!, httpOnly: true, sameSite: 'Lax' },
  ]);
  await page.goto(`/projects/${projectId}?tab=tasks`);
  // The dated task is listed on its own and has no handle.
  await expect(page.getByRole('heading', { name: 'With a due date' })).toBeVisible();
  await expect(page.getByRole('button', { name: `Reorder ${title('D')}` })).toHaveCount(0);
  // Unranked tasks are listed newest first.
  await expect.poll(() => order(page)).toEqual(['C', 'A']);

  await keyboardMove(page, 'A', 'ArrowUp');
  await expect.poll(() => order(page)).toEqual(['A', 'C']);

  await page.goto(`/projects/${projectId}?tab=tasks&assignee=all`);
  await expect.poll(() => order(page)).toEqual(['A', 'C', 'B']);
  await keyboardMove(page, 'B', 'ArrowUp');
  await expect.poll(() => order(page)).toEqual(['A', 'B', 'C']);

  // Another view and a reload show the same relative order.
  await page.goto('/tasks?assignee=all');
  await expect.poll(() => order(page)).toEqual(['A', 'B', 'C']);
  await page.goto(`/projects/${projectId}?tab=tasks`);
  await expect.poll(() => order(page)).toEqual(['A', 'C']);

  // Pointer drag works too.
  await page.goto(`/projects/${projectId}?tab=tasks&assignee=all`);
  const from = await page.getByRole('button', { name: `Reorder ${title('C')}` }).boundingBox();
  const to = await page.getByRole('button', { name: `Reorder ${title('A')}` }).boundingBox();
  await page.mouse.move(from!.x + 5, from!.y + 5);
  await page.mouse.down();
  await page.mouse.move(to!.x + 5, to!.y - 5, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(['C', 'A', 'B']);
});
