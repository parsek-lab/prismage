import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import postgres from 'postgres';

// Asset rows, details and the three lifecycle dialogs against the real API and database. Stored
// files come from the TEST-ONLY synthetic store in e2e/support/synthetic-blob-store.mjs; this
// spec refuses to run without it, so no real Blob store, key or OAuth is ever involved.
const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A prismage_test database is required');
if (
  !process.env.NODE_OPTIONS?.includes('e2e/support/synthetic-blob-store.mjs') ||
  process.env.BLOB_READ_WRITE_TOKEN !== 'vercel_blob_rw_syntheticstore_notasecret'
)
  throw new Error('The synthetic Blob store preload and its dummy token are required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const users: string[] = [];
const teams: string[] = [];
const projects: string[] = [];
const tokens = new Map<string, string>();
const CONTRACT = { 'X-Requested-With': 'prismage', 'X-Prismage-Asset-Contract': '1' };
const ERRORS = {
  FORBIDDEN: 'You do not have permission for this action.',
  LIFECYCLE_STALE: 'The files changed meanwhile. Review them and try again; nothing was changed.',
};

async function user(name: string, isAdmin = false) {
  const id = randomUUID();
  users.push(id);
  await sql`insert into users (id, email, name, is_admin, status, last_login_at)
    values (${id}, ${`${id}@lifecycle-e2e.invalid`}, ${name}, ${isAdmin}, 'active', now())`;
  const token = randomBytes(32).toString('hex');
  tokens.set(id, token);
  await sql`insert into sessions (id, user_id, expires_at)
    values (${createHash('sha256').update(token).digest('hex')}, ${id}, ${new Date(Date.now() + 86_400_000)})`;
  return id;
}
async function team(name: string, members: string[]) {
  const id = randomUUID();
  teams.push(id);
  await sql`insert into teams (id, name) values (${id}, ${`${name} ${suffix}`})`;
  for (const member of members)
    await sql`insert into team_members (team_id, user_id) values (${id}, ${member})`;
  return id;
}
async function project(name: string, grants: [string, 'read' | 'write'][]) {
  const id = randomUUID();
  projects.push(id);
  await sql`insert into projects (id, name, status) values (${id}, ${`${name} ${suffix}`}, 'active')`;
  for (const [teamId, level] of grants)
    await sql`insert into project_teams (project_id, team_id, level) values (${id}, ${teamId}, ${level})`;
  return id;
}
async function task(projectId: string, title: string, createdBy: string) {
  const id = randomUUID();
  await sql`insert into tasks (id, project_id, title, created_by)
    values (${id}, ${projectId}, ${`${title} ${suffix}`}, ${createdBy})`;
  return { id, title: `${title} ${suffix}` };
}
type AssetInput = {
  owner: string;
  name: string;
  by: string;
  taskId?: string;
  tags?: string[];
  file?: { pathname: string; type: string };
  hiddenFromTeams?: boolean;
};
/** One ready asset owned by `owner`, linked to the project or to one of its tasks. */
async function asset(input: AssetInput) {
  const assetId = randomUUID();
  const linkId = randomUUID();
  if (input.file)
    await sql`insert into assets (id, kind, status, name, blob_pathname, content_type, size_bytes, uploaded_by, project_id)
      values (${assetId}, 'file', 'ready', ${input.name}, ${`assets/${assetId}/${input.file.pathname}`},
        ${input.file.type}, 20, ${input.by}, ${input.owner})`;
  else
    await sql`insert into assets (id, kind, status, name, url, uploaded_by, project_id)
      values (${assetId}, 'link', 'ready', ${input.name}, ${`https://example.invalid/${assetId}`}, ${input.by}, ${input.owner})`;
  await sql`insert into project_assets (id, project_id, task_id, asset_id, created_by, tags, team_override)
    values (${linkId}, ${input.taskId ? null : input.owner}, ${input.taskId ?? null}, ${assetId},
      ${input.by}, ${input.tags ?? []}, ${input.hiddenFromTeams ?? false})`;
  return { assetId, linkId, name: input.name };
}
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
const linkRow = async (linkId: string) =>
  (await sql`select project_id, task_id, tags from project_assets where id = ${linkId}`)[0];
const assetRow = async (assetId: string) =>
  (await sql`select name, project_id, blob_pathname from assets where id = ${assetId}`)[0];
const taskRow = async (taskId: string) =>
  (await sql`select project_id, status from tasks where id = ${taskId}`)[0];
const projectExists = async (projectId: string) =>
  (await sql`select 1 from projects where id = ${projectId}`).length === 1;
async function openRowMenu(page: Page, title: string, item: 'Delete' | 'Move to…') {
  await page.getByRole('button', { name: `Actions for ${title}` }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

let writer: string;
let reader: string;
let admin: string;
let outsider: string;
let writers: string;
let readers: string;
let admins: string;

test.beforeAll(async () => {
  writer = await user(`Writer ${suffix}`);
  reader = await user(`Reader ${suffix}`);
  admin = await user(`Admin ${suffix}`, true);
  outsider = await user(`Outsider ${suffix}`);
  writers = await team('Writers', [writer]);
  readers = await team('Readers', [reader]);
  admins = await team('Admins', [admin]);
});
test.afterAll(async () => {
  // Owner FKs are RESTRICT: assets first (their links cascade), then projects, teams and users.
  await sql`delete from assets where uploaded_by = any(${users}) or project_id = any(${projects})`;
  await sql`delete from projects where id = any(${projects})`;
  await sql`delete from item_teams where team_id = any(${teams})`;
  await sql`delete from teams where id = any(${teams})`;
  await sql`delete from notifications where actor_id = any(${users})`;
  await sql`delete from audit_log where actor_id = any(${users})`;
  await sql`delete from sessions where user_id = any(${users})`;
  await sql`delete from users where id = any(${users})`;
  await sql.end();
});

test('1 rows: lens only on previewable files, no actions column, uploader, name opens details', async ({
  page,
  context,
  baseURL,
}) => {
  const p = await project('Rows', [[writers, 'write']]);
  const image = await asset({
    owner: p,
    name: `Photo ${suffix}`,
    by: writer,
    file: { pathname: 'photo.png', type: 'image/png' },
  });
  const pdf = await asset({
    owner: p,
    name: `Spec ${suffix}`,
    by: writer,
    file: { pathname: 'spec.pdf', type: 'application/pdf' },
  });
  const zip = await asset({
    owner: p,
    name: `Archive ${suffix}`,
    by: writer,
    file: { pathname: 'bundle.zip', type: 'application/zip' },
  });
  const link = await asset({ owner: p, name: `Website ${suffix}`, by: writer });
  await signIn(context, baseURL!, writer);
  await page.goto(`/projects/${p}?tab=assets`);
  const table = page.getByRole('table');
  for (const previewable of [image, pdf]) {
    const button = table.getByRole('button', { name: `Open preview of ${previewable.name}` });
    await expect(button.locator('svg.lucide-zoom-in')).toHaveCount(1);
  }
  for (const plain of [zip, link])
    await expect(table.getByRole('button', { name: `Open preview of ${plain.name}` })).toHaveCount(
      0,
    );
  await expect(table.locator('svg.lucide-zoom-in')).toHaveCount(2);
  await expect(table.getByRole('columnheader')).toHaveText([
    'Thumbnail',
    'Name',
    'Uploader',
    'Tags',
    'Task',
    'Size',
  ]);
  await expect(table.getByRole('button', { name: /^Actions for / })).toHaveCount(0);
  await expect(table.getByRole('button', { name: /download/i })).toHaveCount(0);
  const row = table.getByRole('row').filter({ hasText: link.name });
  await expect(row.getByText(`Writer ${suffix}`, { exact: true })).toBeVisible();
  await row.getByRole('button', { name: link.name, exact: true }).click();
  await expect(page.getByRole('dialog', { name: link.name })).toBeVisible();
});

test('2 rename: Cancel, error with draft kept, Save; Filename and download name unchanged', async ({
  page,
  context,
  baseURL,
}) => {
  const p = await project('Rename', [[writers, 'write']]);
  const t = await task(p, 'Rename task', writer);
  const file = await asset({
    owner: p,
    name: `Quarterly ${suffix}`,
    by: writer,
    taskId: t.id,
    file: { pathname: 'stored-original.pdf', type: 'application/pdf' },
  });
  await signIn(context, baseURL!, writer);
  const disposition = async () => {
    const response = await page.request.get(`/api/assets/${file.assetId}/download`);
    expect(response.status()).toBe(200);
    expect(await response.text()).toBe(`synthetic:/assets/${file.assetId}/stored-original.pdf`);
    return response.headers()['content-disposition'];
  };
  const before = await disposition();
  expect(before).toContain('filename="stored-original.pdf"');
  await page.goto(`/projects/${p}?tab=assets`);
  await page.getByRole('button', { name: file.name, exact: true }).click();
  const details = page.getByRole('dialog', { name: file.name });
  await expect(details.getByText('stored-original.pdf', { exact: true })).toBeVisible();
  await details.getByRole('button', { name: 'Edit', exact: true }).click();
  await details.getByRole('textbox', { name: 'Name' }).fill('Discarded draft');
  await details.locator('dl').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(details.locator('dl').getByText(file.name, { exact: true })).toBeVisible();
  expect((await assetRow(file.assetId))!.name).toBe(file.name);
  // Archiving the task association makes the rename refuse; the draft stays for a retry.
  await details.getByRole('button', { name: 'Edit', exact: true }).click();
  await details.getByRole('textbox', { name: 'Name' }).fill(`Renamed ${suffix}`);
  await sql`update tasks set status = 'archived' where id = ${t.id}`;
  await details.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(details.getByRole('alert')).toBeVisible();
  await expect(details.getByRole('textbox', { name: 'Name' })).toHaveValue(`Renamed ${suffix}`);
  expect((await assetRow(file.assetId))!.name).toBe(file.name);
  await sql`update tasks set status = 'todo' where id = ${t.id}`;
  await details.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog', { name: `Renamed ${suffix}` })).toBeVisible();
  const renamed = page.getByRole('dialog', { name: `Renamed ${suffix}` });
  await expect(renamed.getByText('stored-original.pdf', { exact: true })).toBeVisible();
  const stored = (await assetRow(file.assetId))!;
  expect(stored.name).toBe(`Renamed ${suffix}`);
  expect(stored.blob_pathname).toBe(`assets/${file.assetId}/stored-original.pdf`);
  expect(await disposition()).toBe(before);
});

test('3 Detach from task keeps the asset and its tags in the project; no Remove from project', async ({
  page,
  context,
  baseURL,
}) => {
  const p = await project('Detach', [[writers, 'write']]);
  const t = await task(p, 'Detach task', writer);
  const kept = await asset({
    owner: p,
    name: `Kept ${suffix}`,
    by: writer,
    taskId: t.id,
    tags: ['alpha', 'beta'],
  });
  await signIn(context, baseURL!, writer);
  await page.goto(`/projects/${p}?tab=assets`);
  await page.getByRole('button', { name: kept.name, exact: true }).click();
  const projectDetails = page.getByRole('dialog', { name: kept.name });
  await expect(
    projectDetails.getByRole('button', { name: /Remove from (task|project)/ }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.goto(`/projects/${p}?tab=tasks&assignee=all&task=${t.id}`);
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('tab', { name: /^Assets \(/ }).click();
  const attached = sheet.getByRole('tabpanel', { name: /^Assets \(/ });
  await attached.getByRole('button', { name: kept.name, exact: true }).click();
  const details = page.getByRole('dialog', { name: kept.name });
  await expect(details.getByRole('button', { name: /Remove from project/ })).toHaveCount(0);
  await details.getByRole('button', { name: 'Detach from task', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: `Detach ${kept.name} from this task?` });
  await expect(confirm).toContainText(
    'The asset stays in its project with the same tags and permissions.',
  );
  await confirm.getByRole('button', { name: 'Detach from task', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(attached.getByRole('button', { name: kept.name, exact: true })).toHaveCount(0);
  await expect.poll(async () => (await linkRow(kept.linkId))?.task_id).toBeNull();
  const link = (await linkRow(kept.linkId))!;
  expect(link.project_id).toBe(p);
  expect(link.task_id).toBeNull();
  expect(link.tags).toEqual(['alpha', 'beta']);
  expect((await assetRow(kept.assetId))!.project_id).toBe(p);
  await page.goto(`/projects/${p}?tab=assets`);
  const row = page.getByRole('row').filter({ hasText: kept.name });
  // The fourth column is Tags.
  const tags = row.getByRole('cell').nth(3);
  await expect(tags).toBeVisible();
  for (const tag of ['alpha', 'beta']) await expect(tags).toContainText(tag);
});

test('4 task delete: Cancel, Escape and outside change nothing; Leave keeps, Delete removes', async ({
  page,
  context,
  baseURL,
}) => {
  const p = await project('Task delete', [[writers, 'write']]);
  const leave = await task(p, 'Leave task', writer);
  const left = [
    await asset({ owner: p, name: `Left one ${suffix}`, by: writer, taskId: leave.id }),
    await asset({ owner: p, name: `Left two ${suffix}`, by: writer, taskId: leave.id }),
  ];
  const drop = await task(p, 'Drop task', writer);
  const dropped = await asset({ owner: p, name: `Dropped ${suffix}`, by: writer, taskId: drop.id });
  const empty = await task(p, 'Empty task', writer);
  await signIn(context, baseURL!, writer);
  await page.goto(`/projects/${p}?tab=tasks&assignee=all`);
  const dialog = page.getByRole('alertdialog', { name: 'Delete this task?' });
  for (const dismiss of ['Cancel', 'Escape', 'outside'] as const) {
    await openRowMenu(page, leave.title, 'Delete');
    await expect(
      dialog.getByRole('list', { name: 'Assets of this task' }).getByRole('listitem'),
    ).toHaveText(left.map((item) => item.name));
    if (dismiss === 'Cancel') await dialog.getByRole('button', { name: 'Cancel' }).click();
    if (dismiss === 'Escape') await page.keyboard.press('Escape');
    if (dismiss === 'outside') await page.mouse.click(4, 4);
    await expect(dialog).toHaveCount(0);
    expect(await taskRow(leave.id)).toBeDefined();
    for (const item of left) expect((await linkRow(item.linkId))!.task_id).toBe(leave.id);
    // The API still reports the task with both of its assets.
    expect((await page.request.get(`/api/tasks/${leave.id}`)).status()).toBe(200);
    const listed = await page.request.get(`/api/tasks/${leave.id}/assets`, { headers: CONTRACT });
    const names = ((await listed.json()).items as { asset: { name: string } }[]).map(
      (item) => item.asset.name,
    );
    expect(names.sort()).toEqual(left.map((item) => item.name).sort());
  }
  await openRowMenu(page, leave.title, 'Delete');
  await dialog.getByRole('button', { name: 'Leave them in the project' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: leave.title, exact: true })).toHaveCount(0);
  expect(await taskRow(leave.id)).toBeUndefined();
  for (const item of left) {
    expect(await linkRow(item.linkId)).toMatchObject({ project_id: p, task_id: null });
    expect((await assetRow(item.assetId))!.project_id).toBe(p);
  }
  await openRowMenu(page, drop.title, 'Delete');
  await expect(dialog).toContainText(dropped.name);
  await dialog.getByRole('button', { name: 'Delete associated assets' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await taskRow(drop.id)).toBeUndefined();
  expect(await assetRow(dropped.assetId)).toBeUndefined();
  await openRowMenu(page, empty.title, 'Delete');
  await expect(dialog).toContainText('It has no assets.');
  await dialog.getByRole('button', { name: 'Delete task' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await taskRow(empty.id)).toBeUndefined();
  await page.goto(`/projects/${p}?tab=assets`);
  for (const item of left)
    await expect(page.getByRole('button', { name: item.name, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: dropped.name, exact: true })).toHaveCount(0);
});

test('5 task move: Cancel changes nothing; Move takes the task and its assets, links kept', async ({
  page,
  context,
  baseURL,
}) => {
  const source = await project('Move source', [[writers, 'write']]);
  const destination = await project('Move destination', [[writers, 'write']]);
  const moving = await task(source, 'Moving task', writer);
  const carried = await asset({
    owner: source,
    name: `Carried ${suffix}`,
    by: writer,
    taskId: moving.id,
  });
  await signIn(context, baseURL!, writer);
  await page.goto(`/projects/${source}?tab=tasks&assignee=all`);
  const dialog = page.getByRole('dialog', { name: `Move ${moving.title} to another project` });
  const choose = async () => {
    await dialog.getByRole('combobox', { name: 'Destination project' }).click();
    await page.getByRole('option', { name: `Move destination ${suffix}`, exact: true }).click();
    await expect(
      dialog.getByText(
        `Move task and assets to Move destination ${suffix}? Assets will inherit its permissions.`,
      ),
    ).toBeVisible();
    await expect(dialog.getByRole('list', { name: 'Assets that move with the task' })).toHaveText(
      carried.name,
    );
  };
  await openRowMenu(page, moving.title, 'Move to…');
  await choose();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await taskRow(moving.id))!.project_id).toBe(source);
  expect((await assetRow(carried.assetId))!.project_id).toBe(source);
  await openRowMenu(page, moving.title, 'Move to…');
  await choose();
  await dialog.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect((await taskRow(moving.id))!.project_id).toBe(destination);
  expect((await assetRow(carried.assetId))!.project_id).toBe(destination);
  expect(await linkRow(carried.linkId)).toMatchObject({ task_id: moving.id, project_id: null });
  await page.goto(`/projects/${destination}?tab=assets`);
  const row = page.getByRole('row').filter({ hasText: carried.name });
  await expect(row.getByRole('link', { name: moving.title })).toBeVisible();
});

test('6 project delete: Cancel; Delete the assets too; Reassign with defaults and with toggles', async ({
  page,
  context,
  baseURL,
}) => {
  const destination = await project('Reassign destination', [[admins, 'write']]);
  const readOnlyTarget = await project('Read-only target', [[admins, 'read']]);
  const seed = async (name: string) => {
    const id = await project(name, [[admins, 'write']]);
    const label = `${name} ${suffix}`;
    const t = await task(id, `${name} task`, admin);
    return {
      id,
      free: [
        await asset({ owner: id, name: `${label} free A`, by: admin }),
        await asset({ owner: id, name: `${label} free B`, by: admin }),
      ],
      linked: await asset({ owner: id, name: `${label} linked`, by: admin, taskId: t.id }),
      label,
    };
  };
  const cancelled = await seed('Cancelled');
  const deleted = await seed('Deleted');
  const defaults = await seed('Defaults');
  const toggled = await seed('Toggled');
  await signIn(context, baseURL!, admin);
  await page.addInitScript(() => localStorage.setItem('prismage.adminMode', 'true'));
  const open = async (id: string) => {
    await page.goto(`/projects/${id}`);
    await page.getByRole('button', { name: 'Delete project' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByRole('button', { name: 'Delete the assets too' })).toBeEnabled();
    return dialog;
  };
  const reassign = async (dialog: ReturnType<Page['getByRole']>, source: string) => {
    await dialog.getByRole('button', { name: 'Reassign assets to another project' }).click();
    await dialog.getByRole('combobox', { name: 'Destination project' }).click();
    // Writable projects except the source; the read-only one is never offered.
    await expect(
      page.getByRole('option', { name: `Reassign destination ${suffix}` }),
    ).toBeVisible();
    const options = await page.getByRole('option').allTextContents();
    expect(options).not.toContain(`Read-only target ${suffix}`);
    expect(options).not.toContain(source);
    await page.getByRole('option', { name: `Reassign destination ${suffix}` }).click();
  };
  expect(readOnlyTarget).toBeTruthy();

  let dialog = await open(cancelled.id);
  await expect(dialog.getByRole('list', { name: 'Free assets (2)' })).toBeVisible();
  await expect(dialog.getByRole('list', { name: 'Task-linked assets (1)' })).toHaveText(
    cancelled.linked.name,
  );
  await reassign(dialog, cancelled.label);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await projectExists(cancelled.id)).toBe(true);
  for (const item of [...cancelled.free, cancelled.linked])
    expect((await assetRow(item.assetId))!.project_id).toBe(cancelled.id);

  dialog = await open(deleted.id);
  await dialog.getByRole('button', { name: 'Delete the assets too' }).click();
  await expect(page).toHaveURL(/\/projects$/);
  expect(await projectExists(deleted.id)).toBe(false);
  for (const item of [...deleted.free, deleted.linked])
    expect(await assetRow(item.assetId)).toBeUndefined();

  dialog = await open(defaults.id);
  await reassign(dialog, defaults.label);
  const summary = dialog.getByRole('status');
  await expect(summary).toContainText(`Destination: Reassign destination ${suffix}`);
  await expect(summary).toContainText('2 assets are transferred');
  await expect(summary).toContainText('1 asset is deleted');
  await dialog.getByRole('button', { name: 'Reassign and delete project' }).click();
  await expect(page).toHaveURL(/\/projects$/);
  expect(await projectExists(defaults.id)).toBe(false);
  for (const item of defaults.free) {
    expect((await assetRow(item.assetId))!.project_id).toBe(destination);
    expect(await linkRow(item.linkId)).toMatchObject({ project_id: destination, task_id: null });
  }
  expect(await assetRow(defaults.linked.assetId)).toBeUndefined();

  dialog = await open(toggled.id);
  await reassign(dialog, toggled.label);
  await dialog.getByRole('button', { name: 'Deselect all free assets', exact: true }).click();
  await dialog.getByRole('button', { name: 'Select all task-linked assets', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('1 asset is transferred');
  await expect(dialog.getByRole('status')).toContainText('2 assets are deleted');
  await dialog.getByRole('button', { name: 'Reassign and delete project' }).click();
  await expect(page).toHaveURL(/\/projects$/);
  expect(await projectExists(toggled.id)).toBe(false);
  for (const item of toggled.free) expect(await assetRow(item.assetId)).toBeUndefined();
  expect((await assetRow(toggled.linked.assetId))!.project_id).toBe(destination);
  // A checked task-linked asset is detached, then transferred.
  expect(await linkRow(toggled.linked.linkId)).toMatchObject({
    project_id: destination,
    task_id: null,
  });
});

test('7 permissions: reader manages nothing, forced detach is 403, hidden inventory is refused', async ({
  page,
  context,
  baseURL,
}) => {
  const p = await project('Permissions', [
    [writers, 'write'],
    [readers, 'read'],
  ]);
  const t = await task(p, 'Read-default task', writer);
  const shared = await asset({ owner: p, name: `Shared ${suffix}`, by: writer, taskId: t.id });
  await signIn(context, baseURL!, reader);
  const listing = await page.request.get(`/api/tasks/${t.id}/assets`, { headers: CONTRACT });
  const [row] = (await listing.json()).items as { canDetach?: boolean; canMove?: boolean }[];
  expect(row).toMatchObject({ canDetach: false, canMove: false });
  await page.goto(`/projects/${p}?tab=tasks&assignee=all&task=${t.id}`);
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('tab', { name: /^Assets \(/ }).click();
  const attached = sheet.getByRole('tabpanel', { name: /^Assets \(/ });
  await attached.getByRole('button', { name: shared.name, exact: true }).click();
  const details = page.getByRole('dialog', { name: shared.name });
  await expect(details.getByText('Asset ID')).toBeVisible();
  for (const action of ['Edit', 'Move to…', 'Detach from task', 'Delete asset', 'Save changes'])
    await expect(details.getByRole('button', { name: action, exact: true })).toHaveCount(0);
  const forced = await page.request.delete(`/api/project-assets/${shared.linkId}`, {
    headers: CONTRACT,
  });
  expect(forced.status()).toBe(403);
  expect((await linkRow(shared.linkId))!.task_id).toBe(t.id);
  await page.goto(`/projects/${p}?tab=tasks&assignee=all`);
  await expect(page.getByRole('button', { name: `Actions for ${t.title}` })).toBeVisible();
  await page.getByRole('button', { name: `Actions for ${t.title}` }).click();
  await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Move to…', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // An inventory asset the writer cannot read blocks the whole deletion, without details.
  const hiddenTask = await task(p, 'Hidden inventory task', writer);
  const visible = await asset({
    owner: p,
    name: `Visible ${suffix}`,
    by: writer,
    taskId: hiddenTask.id,
  });
  const hidden = await asset({
    owner: p,
    name: `Secret ${suffix}`,
    by: outsider,
    taskId: hiddenTask.id,
    hiddenFromTeams: true,
  });
  await signIn(context, baseURL!, writer);
  await page.goto(`/projects/${p}?tab=tasks&assignee=all`);
  await openRowMenu(page, hiddenTask.title, 'Delete');
  const dialog = page.getByRole('alertdialog', { name: 'Delete this task?' });
  await expect(dialog.getByRole('alert')).toHaveText(ERRORS.FORBIDDEN);
  await expect(dialog).not.toContainText(hidden.name);
  await expect(dialog).not.toContainText(visible.name);
  await expect(dialog.getByRole('list')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Delete task' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Leave them in the project' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(await taskRow(hiddenTask.id)).toBeDefined();
  expect((await linkRow(hidden.linkId))!.task_id).toBe(hiddenTask.id);
});

test('8 stale: an asset added after the preview refuses the deletion, nothing is deleted', async ({
  page,
  context,
  baseURL,
}) => {
  const p = await project('Stale', [[writers, 'write']]);
  const t = await task(p, 'Stale task', writer);
  const first = await asset({ owner: p, name: `First ${suffix}`, by: writer, taskId: t.id });
  await signIn(context, baseURL!, writer);
  await page.goto(`/projects/${p}?tab=tasks&assignee=all`);
  await openRowMenu(page, t.title, 'Delete');
  const dialog = page.getByRole('alertdialog', { name: 'Delete this task?' });
  await expect(dialog.getByRole('list', { name: 'Assets of this task' })).toHaveText(first.name);
  const added = await page.request.post(`/api/projects/${p}/assets`, {
    headers: CONTRACT,
    data: {
      kind: 'link',
      name: `Late ${suffix}`,
      url: 'https://example.invalid/late',
      taskId: t.id,
    },
  });
  expect(added.status()).toBe(201);
  await dialog.getByRole('button', { name: 'Delete associated assets' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(ERRORS.LIFECYCLE_STALE);
  await expect(dialog.getByRole('button', { name: 'Delete task' })).toBeDisabled();
  expect(await taskRow(t.id)).toBeDefined();
  expect(await assetRow(first.assetId)).toBeDefined();
  expect(
    (await sql`select count(*)::int as n from project_assets where task_id = ${t.id}`)[0]!.n,
  ).toBe(2);
  await dialog.getByRole('button', { name: 'Check again' }).click();
  await expect(
    dialog.getByRole('list', { name: 'Assets of this task' }).getByRole('listitem'),
  ).toHaveText([first.name, `Late ${suffix}`]);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(await taskRow(t.id)).toBeDefined();
});

test('9 hostile and long names render as text, and 250 names scroll in full', async ({
  page,
  context,
  baseURL,
}) => {
  const p = await project('Hostile', [[writers, 'write']]);
  const t = await task(p, 'Hostile task', writer);
  const hostile = [
    `<img src=x onerror="window.__lifecycleXss=1"> ${suffix}`,
    `\u202Egnp.exe ${suffix}`,
    `${'W'.repeat(246)} ${suffix}`,
  ];
  for (const name of hostile) await asset({ owner: p, name, by: writer, taskId: t.id });
  await signIn(context, baseURL!, writer);
  // Rows first, before the bulk inventory pushes the hostile names off the first page.
  await page.goto(`/projects/${p}?tab=assets`);
  for (const name of hostile)
    await expect(
      page
        .getByRole('table')
        .getByRole('button')
        .and(page.getByTitle(name, { exact: true })),
    ).toHaveText(name);
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  for (let index = 0; index < 247; index++)
    await asset({
      owner: p,
      name: `Bulk ${String(index).padStart(3, '0')} ${suffix}`,
      by: writer,
      taskId: t.id,
    });
  await page.goto(`/projects/${p}?tab=tasks&assignee=all`);
  await openRowMenu(page, t.title, 'Delete');
  const list = page.getByRole('alertdialog').getByRole('list', { name: 'Assets of this task' });
  await expect(list.getByRole('listitem')).toHaveCount(250);
  const names = await list.getByRole('listitem').allTextContents();
  for (const name of hostile) expect(names).toContain(name);
  const scroll = await list.evaluate((el) => ({
    scroll: el.scrollHeight,
    client: el.clientHeight,
    overflow: getComputedStyle(el).overflowY,
  }));
  expect(scroll.overflow).toBe('auto');
  expect(scroll.scroll).toBeGreaterThan(scroll.client);
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(list.getByRole('listitem').last()).toBeInViewport();
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as { __lifecycleXss?: number }).__lifecycleXss),
  ).toBeUndefined();
  await page.keyboard.press('Escape');
  expect(await taskRow(t.id)).toBeDefined();
});
