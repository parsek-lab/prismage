import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

// L1: on the chain "Complete subtasks too?" → Complete all → "Make the task editable?", ONE Escape
// closes the access question. The dirty edit stays in the open sheet and nothing is committed; the
// next save asks again and its single answer commits once, with the subtask flag.
const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A prismage_test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(3).toString('hex');
const [writerId, readerId, projectId, writerTeam, readerTeam] = Array.from({ length: 5 }, () =>
  randomUUID(),
);
const readerName = `Chain reader ${suffix}`;
const token = randomBytes(32).toString('hex');
/**
 * Escape is lost only when it lands in the few milliseconds after the access question appears and
 * before its Escape listener replaces the closing subtasks dialog's, so the chain repeats.
 */
const REPEATS = 16;

test.beforeAll(async () => {
  for (const [id, name] of [
    [writerId, `Chain writer ${suffix}`],
    [readerId, readerName],
  ] as const)
    await sql`insert into users (id, email, name, status, last_login_at)
      values (${id}, ${`${id}@example.invalid`}, ${name}, 'active', now())`;
  await sql`insert into sessions (id, user_id, expires_at)
    values (${createHash('sha256').update(token).digest('hex')}, ${writerId}, ${new Date(Date.now() + 86_400_000)})`;
  await sql`insert into projects (id, name) values (${projectId}, ${`Chain ${suffix}`})`;
  await sql`insert into teams (id, name) values (${writerTeam}, ${`Chain writers ${suffix}`}), (${readerTeam}, ${`Chain readers ${suffix}`})`;
  await sql`insert into team_members (team_id, user_id) values (${writerTeam}, ${writerId}), (${readerTeam}, ${readerId})`;
  await sql`insert into project_teams (project_id, team_id, level)
    values (${projectId}, ${writerTeam}, 'write'), (${projectId}, ${readerTeam}, 'read')`;
});
test.afterAll(async () => {
  await sql.end();
});

/** Completed task PATCHes with their real response status, plus failed requests and page errors. */
function record(page: Page) {
  const done: { status: number; body: string }[] = [];
  const failed: string[] = [];
  page.on('requestfinished', async (request) => {
    if (request.method() !== 'PATCH' || !request.url().includes('/api/tasks/')) return;
    const response = await request.response();
    done.push({ status: response?.status() ?? -1, body: request.postData() ?? '' });
  });
  page.on('requestfailed', (request) => failed.push(`${request.method()} ${request.url()}`));
  page.on('pageerror', (error) => failed.push(`pageerror ${error.message}`));
  return { done, failed };
}
/** Committed rows of the parent and its child, and every side effect recorded for them. */
async function committed(parentId: string, childId: string) {
  const rows = await sql<
    { id: string; title: string; status: string; assignee_id: string | null }[]
  >`
    select id, title, status, assignee_id from tasks where id in (${parentId}, ${childId})`;
  const show = (row?: (typeof rows)[number]) =>
    row &&
    `${row.title}/${row.status}/${row.assignee_id === readerId ? 'reader' : row.assignee_id}`;
  const audits = await sql<{ action: string; resource_id: string }[]>`
    select action, resource_id from audit_log where resource_id in (${parentId}, ${childId})`;
  const notifications = await sql<{ user_id: string; type: string; resource_id: string }[]>`
    select user_id, type, resource_id from notifications where resource_id in (${parentId}, ${childId})`;
  const grants = await sql<{ level: string }[]>`
    select level from item_teams where resource_id = ${parentId} order by level`;
  return {
    parent: show(rows.find((row) => row.id === parentId)),
    child: show(rows.find((row) => row.id === childId)),
    audits: audits
      .map((row) => `${row.action}:${row.resource_id === parentId ? 'parent' : 'child'}`)
      .sort(),
    notifications: notifications
      .map(
        (row) =>
          `${row.type}:${row.user_id === readerId ? 'reader' : row.user_id}:${row.resource_id === parentId ? 'parent' : 'child'}`,
      )
      .sort(),
    grants: grants.map((row) => row.level),
  };
}

for (let i = 0; i < REPEATS; i++) {
  const answer = i % 2 === 0 ? 'No' : 'Yes';

  test(`one Escape closes the chained access question, then ${answer} commits once (#${i})`, async ({
    page,
    baseURL,
  }) => {
    await page
      .context()
      .addCookies([
        { name: 'prismage_session', value: token, url: baseURL!, httpOnly: true, sameSite: 'Lax' },
      ]);
    const run = `${suffix} ${test.info().repeatEachIndex}.${i}`;
    const [parentId, childId] = [randomUUID(), randomUUID()];
    const title = `Chain parent ${run}`;
    await sql`insert into tasks (id, project_id, title, created_by)
      values (${parentId}, ${projectId}, ${title}, ${writerId})`;
    await sql`insert into tasks (id, project_id, title, created_by, parent_id)
      values (${childId}, ${projectId}, ${`Chain child ${run}`}, ${writerId}, ${parentId})`;
    const before = await committed(parentId, childId);
    const io = record(page);
    await page.goto(`/projects/${projectId}?tab=tasks&task=${parentId}`);
    const sheet = page.locator('[data-slot="sheet-content"]');
    await expect(sheet.getByLabel('Title', { exact: true })).toHaveValue(title);
    const edited = `${title} edited`;
    await sheet.getByLabel('Title', { exact: true }).fill(edited);
    await sheet.getByRole('combobox', { name: 'Status', exact: true }).click();
    await page.getByRole('option', { name: 'Done', exact: true }).click();
    await sheet.locator('#task-assignee').click();
    await page.getByRole('option', { name: readerName }).click();
    const subtasks = page.getByRole('alertdialog', { name: 'Complete subtasks too?' });
    const access = page.getByRole('alertdialog', { name: 'Make the task editable?' });
    const chainToAccess = async () => {
      await sheet.getByRole('button', { name: 'Save changes', exact: true }).click();
      await subtasks.getByRole('button', { name: 'Complete all', exact: true }).click();
      await expect(access).toBeVisible();
    };

    await chainToAccess();
    await page.keyboard.press('Escape');
    // Exactly one Escape: no second press, no fallback.
    await expect(access).toHaveCount(0);
    await expect.poll(() => io.done.length).toBe(2);
    await expect(subtasks).toHaveCount(0);
    await expect(sheet).toHaveCount(1);
    await expect(sheet.getByLabel('Title', { exact: true })).toHaveValue(edited);
    await expect(sheet.getByRole('combobox', { name: 'Status', exact: true })).toContainText(
      'Done',
    );
    await expect(sheet.locator('#task-assignee')).toContainText(readerName);
    expect(io.done.map((exchange) => exchange.status)).toEqual([409, 409]);
    expect(await committed(parentId, childId)).toEqual(before);

    await chainToAccess();
    await expect.poll(() => io.done.length).toBe(4);
    const decision = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' &&
        (response.request().postData() ?? '').includes('"assigneeAccess"'),
    );
    await access.getByRole('button', { name: answer, exact: true }).click();
    expect((await decision).status()).toBe(200);
    // The server answers after its commit, so the committed rows are final here.
    const after = await committed(parentId, childId);
    expect(after).toMatchObject({
      parent: `${edited}/done/reader`,
      child: `Chain child ${run}/done/null`,
    });
    expect(after.grants).toEqual(answer === 'Yes' ? ['write', 'write'] : []);
    expect(new Set(after.notifications).size).toBe(after.notifications.length);
    expect(new Set(after.audits).size).toBe(after.audits.length);
    await expect(sheet).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    expect(io.failed).toEqual([]);
    expect(io.done.map((exchange) => exchange.status)).toEqual([409, 409, 409, 409, 200]);
    const decisions = io.done.filter((exchange) => exchange.body.includes('"assigneeAccess"'));
    expect(decisions).toHaveLength(1);
    expect(JSON.parse(decisions[0]!.body)).toMatchObject({
      title: edited,
      status: 'done',
      assigneeId: readerId,
      completeSubtasks: true,
      assigneeAccess: answer === 'Yes' ? 'make-editable' : 'read-only',
      accessPrecondition: expect.stringMatching(/^v1:/),
    });
    expect(await committed(parentId, childId)).toEqual(after);
  });
}
