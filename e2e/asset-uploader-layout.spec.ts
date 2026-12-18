import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Locator } from '@playwright/test';
import postgres from 'postgres';

// B2 regression: actual React asset rows with a 255-character, unbroken uploader name/email
// must not widen the table beyond the short-value control, in the project and task contexts.
const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A prismage_test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const writerId = randomUUID();
const shortUploaderId = randomUUID();
const longNameUploaderId = randomUUID();
const longEmailUploaderId = randomUUID();
const teamId = randomUUID();
const shortProjectId = randomUUID();
const longProjectId = randomUUID();
const shortTaskId = randomUUID();
const longTaskId = randomUUID();
const shortProjectAsset = randomUUID();
const longNameProjectAsset = randomUUID();
const longEmailProjectAsset = randomUUID();
const shortTaskAsset = randomUUID();
const longTaskAsset = randomUUID();
const token = randomBytes(32).toString('hex');
const longName = 'W'.repeat(255);
const longEmail = `${'e'.repeat(200)}@example.invalid`;
const shortUploader = `Short ${suffix}`;
const assetName = `Report ${suffix}`;

test.use({ viewport: { width: 400, height: 800 } });

test.beforeAll(async () => {
  const users: [string, string, string | null][] = [
    [writerId, `${writerId}@uploader-e2e.invalid`, 'Layout writer'],
    [shortUploaderId, `${shortUploaderId}@uploader-e2e.invalid`, shortUploader],
    [longNameUploaderId, `${longNameUploaderId}@uploader-e2e.invalid`, longName],
    [longEmailUploaderId, longEmail, null],
  ];
  for (const [id, email, name] of users)
    await sql`insert into users (id, email, name, status, last_login_at)
      values (${id}, ${email}, ${name}, 'active', now())`;
  await sql`insert into sessions (id, user_id, expires_at)
    values (${createHash('sha256').update(token).digest('hex')}, ${writerId}, ${new Date(Date.now() + 86_400_000)})`;
  await sql`insert into teams (id, name) values (${teamId}, ${`Layout ${suffix}`})`;
  await sql`insert into team_members (team_id, user_id) values (${teamId}, ${writerId})`;
  await sql`insert into projects (id, name, status) values
    (${shortProjectId}, ${`Short uploader ${suffix}`}, 'active'),
    (${longProjectId}, ${`Long uploader ${suffix}`}, 'active')`;
  for (const project of [shortProjectId, longProjectId])
    await sql`insert into project_teams (project_id, team_id, level) values (${project}, ${teamId}, 'write')`;
  await sql`insert into tasks (id, project_id, title, created_by, assignee_id) values
    (${shortTaskId}, ${shortProjectId}, ${`Short task ${suffix}`}, ${writerId}, ${writerId}),
    (${longTaskId}, ${longProjectId}, ${`Long task ${suffix}`}, ${writerId}, ${writerId})`;

  const projectAssets: [string, string, string][] = [
    [shortProjectAsset, shortUploaderId, shortProjectId],
    [longNameProjectAsset, longNameUploaderId, longProjectId],
    [longEmailProjectAsset, longEmailUploaderId, longProjectId],
  ];
  for (const [id, uploader, project] of projectAssets) {
    await sql`insert into assets (id, kind, status, name, url, uploaded_by, project_id)
      values (${id}, 'link', 'ready', ${assetName}, ${`https://example.com/${id}`}, ${uploader}, ${project})`;
    await sql`insert into project_assets (project_id, asset_id, created_by)
      values (${project}, ${id}, ${writerId})`;
  }
  const taskAssets: [string, string, string][] = [
    [shortTaskAsset, shortUploaderId, shortProjectId],
    [longTaskAsset, longNameUploaderId, longProjectId],
  ];
  for (const [id, uploader, project] of taskAssets) {
    await sql`insert into assets (id, kind, status, name, url, uploaded_by, project_id)
      values (${id}, 'link', 'ready', ${`${assetName} ${id}`}, ${`https://example.com/${id}`}, ${uploader}, ${project})`;
  }
  await sql`insert into project_assets (task_id, asset_id, created_by)
    values (${shortTaskId}, ${shortTaskAsset}, ${writerId}), (${longTaskId}, ${longTaskAsset}, ${writerId})`;
});
test.afterAll(async () => {
  // The owner FK is RESTRICT: assets first (their links cascade), then the projects.
  await sql`delete from assets where uploaded_by in (${shortUploaderId}, ${longNameUploaderId}, ${longEmailUploaderId})`;
  await sql`delete from projects where id in (${shortProjectId}, ${longProjectId})`;
  await sql`delete from teams where id = ${teamId}`;
  await sql`delete from sessions where user_id = ${writerId}`;
  await sql`delete from users where id in (${writerId}, ${shortUploaderId}, ${longNameUploaderId}, ${longEmailUploaderId})`;
  await sql.end();
});
test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([
    { name: 'prismage_session', value: token, url: baseURL!, httpOnly: true, sameSite: 'Lax' },
  ]);
});

type Metrics = {
  table: number;
  content: number;
  client: number;
  docScroll: number;
  viewport: number;
};
async function tableMetrics(table: Locator): Promise<Metrics> {
  return table.evaluate((el) => {
    const container = el.parentElement!;
    return {
      table: el.getBoundingClientRect().width,
      content: container.scrollWidth,
      client: container.clientWidth,
      docScroll: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    };
  });
}
type TextMetrics = {
  text: string;
  title: string | null;
  scrollWidth: number;
  clientWidth: number;
  whiteSpace: string;
  wordBreak: string;
};
async function uploaderMetrics(cell: Locator): Promise<TextMetrics> {
  return cell.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      text: el.textContent ?? '',
      title: el.getAttribute('title'),
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      whiteSpace: style.whiteSpace,
      wordBreak: style.wordBreak,
    };
  });
}
const expectNoUploaderGrowth = (long: Metrics, short: Metrics) => {
  // The uploader must not change the table's intrinsic size: compare against the short control.
  expect(long.table).toBeLessThanOrEqual(short.table + 2);
  expect(long.content).toBeLessThanOrEqual(short.content + 2);
  expect(long.docScroll).toBeLessThanOrEqual(400);
  expect(short.docScroll).toBeLessThanOrEqual(400);
  expect(long.viewport).toBe(400);
};
const expectBoundedUploader = (metrics: TextMetrics, full: string) => {
  expect(metrics.text).toBe(full);
  expect(metrics.title).toBe(full);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
};

test('long uploader names and emails do not widen the project or task asset tables', async ({
  page,
}) => {
  await page.goto(`/projects/${shortProjectId}?tab=assets`);
  const shortRegion = page.getByRole('region', { name: 'Assets' });
  const shortTable = shortRegion.getByRole('table');
  await expect(shortTable).toBeVisible();
  const shortProject = await tableMetrics(shortTable);
  const shortProjectUploader = await uploaderMetrics(shortRegion.getByTitle(shortUploader).first());
  await expectBoundedUploader(shortProjectUploader, shortUploader);

  await page.goto(`/projects/${longProjectId}?tab=assets`);
  const longRegion = page.getByRole('region', { name: 'Assets' });
  const longTable = longRegion.getByRole('table');
  await expect(longTable).toBeVisible();
  const longNameCell = longRegion.getByTitle(longName).first();
  const longEmailCell = longRegion.getByTitle(longEmail).first();
  await expect(longNameCell).toBeVisible();
  await expect(longEmailCell).toBeVisible();
  const longNameMetrics = await uploaderMetrics(longNameCell);
  const longEmailMetrics = await uploaderMetrics(longEmailCell);
  await expectBoundedUploader(longNameMetrics, longName);
  await expectBoundedUploader(longEmailMetrics, longEmail);
  const longProject = await tableMetrics(longTable);
  expectNoUploaderGrowth(longProject, shortProject);
  console.log(
    'UPLOADER_LAYOUT project',
    JSON.stringify({
      short: { table: shortProject, uploader: shortProjectUploader },
      longName: { table: longProject, uploader: longNameMetrics },
      longEmail: { uploader: longEmailMetrics },
    }),
  );

  const openTaskAssets = async (projectId: string, taskId: string) => {
    await page.goto(`/projects/${projectId}?tab=tasks&task=${taskId}`);
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('tab', { name: /^Assets/ }).click();
    const region = sheet.getByRole('region', { name: 'Assets' });
    const table = region.getByRole('table');
    await expect(table).toBeVisible();
    return { region, table };
  };
  const shortTask = await openTaskAssets(shortProjectId, shortTaskId);
  const shortTaskMetrics = await tableMetrics(shortTask.table);
  const shortTaskUploader = await uploaderMetrics(
    shortTask.region.getByTitle(shortUploader).first(),
  );
  await expectBoundedUploader(shortTaskUploader, shortUploader);

  const longTask = await openTaskAssets(longProjectId, longTaskId);
  const longTaskUploader = await uploaderMetrics(longTask.region.getByTitle(longName).first());
  await expectBoundedUploader(longTaskUploader, longName);
  const longTaskMetrics = await tableMetrics(longTask.table);
  expectNoUploaderGrowth(longTaskMetrics, shortTaskMetrics);
  console.log(
    'UPLOADER_LAYOUT task',
    JSON.stringify({
      short: { table: shortTaskMetrics, uploader: shortTaskUploader },
      long: { table: longTaskMetrics, uploader: longTaskUploader },
    }),
  );
});
