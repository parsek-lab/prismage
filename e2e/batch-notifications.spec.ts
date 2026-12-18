import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext } from '@playwright/test';
import postgres from 'postgres';

const url = process.env.DATABASE_URL_TEST;
if (
  !url ||
  new URL(url).hostname !== 'localhost' ||
  !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname)
)
  throw new Error('This suite requires a disposable localhost test database');
const sql = postgres(url, { max: 2 });
const readerId = randomUUID();
const writerId = randomUUID();
const projectId = randomUUID();
const taskId = randomUUID();
const noteId = randomUUID();
const taskNoteId = randomUUID();
const readerTeam = randomUUID();
const writerTeam = randomUUID();
const token = randomBytes(32).toString('hex');
const readerName = `Notification Reader ${readerId.slice(0, 8)}`;
const projectName = `Notification Project ${projectId.slice(0, 8)}`;
const readerEmail = `${readerId}@notification-e2e.invalid`;
const signIn = async (context: BrowserContext, baseURL: string) =>
  context.addCookies([
    { name: 'prismage_session', value: token, url: baseURL, httpOnly: true, sameSite: 'Lax' },
  ]);

test.beforeAll(async () => {
  await sql`insert into users (id, email, name, status, last_login_at) values
    (${readerId}, ${readerEmail}, ${readerName}, 'active', now()),
    (${writerId}, ${`${writerId}@notification-e2e.invalid`}, 'Notification Writer', 'active', now())`;
  await sql`insert into sessions (id, user_id, expires_at) values (${createHash('sha256').update(token).digest('hex')}, ${readerId}, ${new Date(Date.now() + 86_400_000)})`;
  await sql`insert into projects (id, name) values (${projectId}, ${projectName})`;
  // Separate teams: the reader has no mentionable colleagues, and self is never in that directory.
  await sql`insert into teams (id, name) values (${readerTeam}, ${`Notification reader ${readerId}`}), (${writerTeam}, ${`Notification writer ${writerId}`})`;
  await sql`insert into team_members (team_id, user_id) values (${readerTeam}, ${readerId}), (${writerTeam}, ${writerId})`;
  await sql`insert into project_teams (project_id, team_id, level) values (${projectId}, ${readerTeam}, 'write'), (${projectId}, ${writerTeam}, 'write')`;
  await sql`insert into tasks (id, project_id, title, description, created_by, assignee_id) values (${taskId}, ${projectId}, 'Current notification task', ${`Review @${readerEmail.toUpperCase()}`}, ${writerId}, ${readerId})`;
  await sql`insert into notes (id, project_id, task_id, body, created_by) values
    (${noteId}, ${projectId}, null, ${`Project note for @${readerEmail.toUpperCase()}`}, ${writerId}),
    (${taskNoteId}, null, ${taskId}, ${`Task note for @${readerEmail}`}, ${writerId})`;
  for (const id of [noteId, taskNoteId])
    await sql`insert into notifications (user_id, actor_id, type, resource_type, resource_id, project_id) values (${readerId}, ${writerId}, 'note_mentioned', 'note', ${id}, ${projectId})`;
});
test.afterAll(async () => {
  await sql`delete from notifications where user_id = ${readerId}`;
  await sql`delete from projects where id = ${projectId}`;
  await sql`delete from teams where id in (${readerTeam}, ${writerTeam})`;
  await sql`delete from audit_log where actor_id in (${readerId}, ${writerId})`;
  await sql`delete from sessions where user_id = ${readerId}`;
  await sql`delete from users where id in (${readerId}, ${writerId})`;
  await sql.end();
});

test('project and task-note mentions navigate to Notes with keyboard activation and render self names', async ({
  page,
  context,
  baseURL,
}) => {
  await signIn(context, baseURL!);
  await page.goto(`/projects/${projectId}`);
  const bell = page.getByRole('button', { name: '2 unread notifications' });
  await bell.focus();
  await page.keyboard.press('Enter');
  const links = page.getByRole('menuitem', {
    name: new RegExp(`Notification Writer mentioned you in a note in ${projectName}`),
  });
  await expect(links).toHaveCount(2);
  for (const link of await links.all())
    await expect(link).toHaveAttribute('href', `/projects/${projectId}?tab=notes`);
  expect(
    (
      await sql`select count(*)::int as count from notifications where user_id = ${readerId} and read_at is null`
    )[0]!.count,
  ).toBe(2);
  await links.first().focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`${projectId}\\?tab=notes$`));
  await expect(page.locator('.mention')).toHaveCount(2);
  for (const mention of await page.locator('.mention').all())
    await expect(mention).toHaveText(`@${readerName}`);
  await expect
    .poll(
      async () =>
        (
          await sql`select count(*)::int as count from notifications where user_id = ${readerId} and read_at is null`
        )[0]!.count,
    )
    .toBe(1);
  await page.goto(`/projects/${projectId}?tab=tasks&task=${taskId}`);
  await expect(page.getByRole('dialog').locator('form .mention')).toHaveText(`@${readerName}`);
});

for (const width of [390, 820, 1440]) {
  test(`bell geometry and exact computed count names at ${width}px`, async ({
    page,
    context,
    baseURL,
  }) => {
    await signIn(context, baseURL!);
    await page.setViewportSize({ width, height: 900 });
    let count = 0;
    await page.route('**/api/notifications', async (route) =>
      route.fulfill({ json: { items: [], unreadCount: count } }),
    );
    for (const current of [0, 1, 9, 10, 99, 100, 1000]) {
      count = current;
      await page.goto(`/projects/${projectId}`);
      const bell = page.getByRole('button', {
        name: `${count} unread notification${count === 1 ? '' : 's'}`,
        exact: true,
      });
      await expect(bell).toBeVisible();
      const bounds = await bell.boundingBox();
      expect(bounds!.width).toBe(44);
      expect(bounds!.height).toBe(44);
      for (const neighbor of await page.locator('header').getByRole('button').all()) {
        if (
          !(await neighbor.isVisible()) ||
          (await neighbor.getAttribute('aria-label')) === (await bell.getAttribute('aria-label'))
        )
          continue;
        const other = await neighbor.boundingBox();
        expect(
          other!.x + other!.width <= bounds!.x ||
            other!.x >= bounds!.x + bounds!.width ||
            other!.y + other!.height <= bounds!.y ||
            other!.y >= bounds!.y + bounds!.height,
        ).toBe(true);
      }
      const icon = await bell.locator('svg').boundingBox();
      expect(icon!.width).toBe(20);
      const badge = bell.locator('span[aria-hidden="true"]');
      if (!count) {
        await expect(badge).toHaveCount(0);
        continue;
      }
      await expect(badge).toHaveText(count > 99 ? '99+' : String(count));
      const badgeBounds = await badge.boundingBox();
      expect(badgeBounds!.height).toBe(16);
      expect(badgeBounds!.x).toBeGreaterThanOrEqual(bounds!.x);
      expect(badgeBounds!.x + badgeBounds!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
      expect(badgeBounds!.y).toBeGreaterThanOrEqual(bounds!.y);
      expect(badgeBounds!.y + badgeBounds!.height).toBeLessThanOrEqual(icon!.y);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    }
    await page.screenshot({ path: `/tmp/prismage-batch-1108/notification-bell-${width}.png` });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    const darkBell = page.getByRole('button', { name: '1000 unread notifications', exact: true });
    await expect(darkBell).toBeVisible();
    expect(
      await darkBell.locator('svg').evaluate((element) => getComputedStyle(element).color),
    ).toBe(await page.getByRole('banner').evaluate((element) => getComputedStyle(element).color));
    await page.screenshot({ path: `/tmp/prismage-batch-1108/notification-bell-${width}-dark.png` });
  });
}
