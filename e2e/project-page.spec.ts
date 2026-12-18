import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext } from '@playwright/test';
import postgres from 'postgres';

const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('A prismage_test database is required');
const sql = postgres(url, { max: 2 });
const suffix = randomBytes(4).toString('hex');
const writer = randomUUID();
const reader = randomUUID();
const project = randomUUID();
const title = `Project page ${suffix}`;
const readerName = `Page reader ${suffix}`;
const writerName = `Page writer ${suffix}`;
const tokens = new Map<string, string>();
async function signIn(context: BrowserContext, origin: string, id: string) {
  await context.addCookies([
    {
      name: 'prismage_session',
      value: tokens.get(id)!,
      url: origin,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
}
const writerTeam = randomUUID();
const readerTeam = randomUUID();
const writerTeamName = `Writers ${randomUUID()}`;
const readerTeamName = `Readers ${randomUUID()}`;
test.beforeAll(async () => {
  for (const [id, name, admin] of [
    [writer, writerName, true],
    [reader, readerName, false],
  ] as const) {
    await sql`insert into users (id, email, name, is_admin, status, last_login_at) values (${id}, ${`${id}@project-page.invalid`}, ${name}, ${admin}, 'active', now())`;
    const token = randomBytes(32).toString('hex');
    tokens.set(id, token);
    await sql`insert into sessions (id, user_id, expires_at) values (${createHash('sha256').update(token).digest('hex')}, ${id}, ${new Date(Date.now() + 86400_000)})`;
  }
  await sql`insert into projects (id, name, description) values (${project}, ${title}, 'Project page description')`;
  await sql`insert into teams (id, name) values (${writerTeam}, ${writerTeamName}), (${readerTeam}, ${readerTeamName})`;
  await sql`insert into team_members (team_id, user_id) values (${writerTeam}, ${writer}), (${readerTeam}, ${reader})`;
  await sql`insert into project_teams (project_id, team_id, level) values (${project}, ${writerTeam}, 'write'), (${project}, ${readerTeam}, 'read')`;
  await sql`insert into properties (project_id, key, value, tags, created_by) values (${project}, 'homepage', 'https://example.invalid/long-project-url', ARRAY['prod'], ${writer}), (${project}, 'description', ${'value'.repeat(100)}, ARRAY['dev'], ${writer})`;
});
test.afterAll(async () => {
  await sql`delete from projects where id = ${project}`;
  await sql`delete from teams where id in (${writerTeam}, ${readerTeam})`;
  await sql`delete from audit_log where actor_id in (${writer}, ${reader})`;
  await sql`delete from sessions where user_id in (${writer}, ${reader})`;
  await sql`delete from users where id in (${writer}, ${reader})`;
  await sql.end();
});
test('URL tabs, properties table and section borders reflow in both themes', async ({
  page,
  context,
  baseURL,
}, info) => {
  await signIn(context, baseURL!, writer);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/projects/${project}?assignee=all`);
  await expect(page.getByRole('tab', { name: 'Tasks', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('tab')).toHaveText(['Tasks', 'Properties', 'Assets', 'Notes']);
  const tablist = page.getByRole('tablist');
  // The global CLI notice stays visible. It sits in normal flow between the app header and main,
  // so it shifts the page by exactly its slot (its top to the next block's top); the app header,
  // main padding and project header still count against the budget.
  const notice = page.getByRole('region', { name: 'Update the CLI on your computer' });
  await expect(notice).toBeVisible();
  const noticeSlot = await notice.evaluate(
    (element) =>
      element.nextElementSibling!.getBoundingClientRect().top - element.getBoundingClientRect().top,
  );
  expect((await tablist.boundingBox())!.y - noticeSlot).toBeLessThan(320);
  await expect(notice).toBeVisible();
  await page.getByRole('tab', { name: 'Properties', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`assignee=all&tab=properties$`));
  await expect(page.getByRole('columnheader')).toHaveText(['Key', 'Value', 'Tags']);
  await expect(
    page.getByRole('link', { name: 'https://example.invalid/long-project-url' }),
  ).toBeVisible();
  await expect(
    page.getByRole('row', { name: /homepage/ }).getByText('prod', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Private', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit homepage' }).click();
  await expect(page.getByRole('dialog').getByLabel('Key')).toHaveValue('homepage');
  await page.keyboard.press('Escape');
  await page.goBack();
  await expect(page.getByRole('tab', { name: 'Tasks', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.goForward();
  await expect(page.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      localStorage.setItem('prismage-theme', value);
      document.documentElement.classList.toggle('dark', value === 'dark');
    }, theme);
    for (const width of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const tab of ['tasks', 'properties', 'assets', 'notes']) {
        const trigger = page.getByRole('tab', { name: new RegExp(`^${tab}$`, 'i') });
        await trigger.click();
        await expect(trigger).toHaveAttribute('aria-selected', 'true');
        const panel = page.getByRole('tabpanel');
        await expect(panel).toBeVisible();
        const styles = await panel.evaluate((element, name) => {
          const color = document.createElement('span');
          color.style.borderColor = `var(--section-${name})`;
          element.append(color);
          const expected = getComputedStyle(color).borderLeftColor;
          const actual = getComputedStyle(element);
          color.remove();
          return { expected, actual: actual.borderLeftColor, width: actual.borderLeftWidth };
        }, tab);
        expect(styles.actual).toBe(styles.expected);
        expect(styles.width).toBe('2px');
        await expect(trigger).toHaveCSS('border-bottom-color', styles.expected);
        await expect(trigger).toHaveCSS('border-bottom-width', '2px');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      }
      await page.getByRole('tab', { name: 'Properties', exact: true }).click();
      await expect(page.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await page.screenshot({
        path: info.outputPath(`project-properties-${theme}-${width}.png`),
        fullPage: true,
      });
      await page.getByRole('button', { name: /^Edit project / }).click();
      const dialog = page.getByRole('dialog');
      const save = dialog.getByRole('button', { name: 'Save changes' });
      await expect(save).toBeEnabled();
      const box = (await save.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(800);
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      await page.screenshot({ path: info.outputPath(`project-edit-${theme}-${width}.png`) });
      const body = dialog.locator('[data-slot=project-edit-body]');
      await body.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const note = dialog.getByRole('checkbox', { name: readerTeamName });
      const noteBox = (await note.boundingBox())!;
      const footerBox = (await dialog.locator('[data-slot=dialog-footer]').boundingBox())!;
      expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(footerBox.y);
      expect((await save.boundingBox())!.y).toBe(box.y);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
    }
  }
});
test('writer edits fields and access; status remains in the header; area indicators follow routes', async ({
  page,
  context,
  baseURL,
}) => {
  await signIn(context, baseURL!, writer);
  await page.goto(`/projects/${project}?tab=notes`);
  await page.getByRole('combobox', { name: 'Status', exact: true }).click();
  await page.getByRole('option', { name: 'On hold', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Status', exact: true })).toContainText(
    'On hold',
  );
  await page.getByRole('button', { name: /^Edit project / }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  await expect(dialog.getByRole('combobox', { name: 'Status', exact: true })).toHaveCount(0);
  await dialog.getByLabel('Name', { exact: true }).fill(`${title} edited`);
  await dialog.getByLabel('Description', { exact: true }).fill('Edited project description');
  await dialog.getByRole('combobox', { name: `Access for ${readerTeamName}`, exact: true }).click();
  await page.getByRole('option', { name: 'Can edit', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: `Edit project ${title} edited`, exact: true }),
  ).toBeVisible();
  const response = await page.request.get(`/api/projects/${project}/teams`);
  expect(
    (await response.json()).items.find((item: { id: string }) => item.id === readerTeam).level,
  ).toBe('write');
  // Restore read access for the independent reader check.
  expect(
    (
      await page.request.put(`/api/projects/${project}/teams`, {
        headers: { 'X-Requested-With': 'prismage' },
        data: { teams: [{ teamId: writerTeam }, { teamId: readerTeam, level: 'read' }] },
      })
    ).status(),
  ).toBe(200);
  for (const [path, area] of [
    ['/', 'dashboard'],
    ['/projects', 'projects'],
    [`/projects/${project}`, 'projects'],
    ['/tasks', 'tasks'],
  ]) {
    await page.goto(path!);
    const header = page.locator(`main header[data-area=${area}]`);
    await expect(header).toBeVisible();
    expect(await header.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe(
      '2px',
    );
    const active = page.locator('header nav a[aria-current=page]');
    await expect(active).toHaveClass(new RegExp(`border-area-${area}`));
  }
});
test('reader cannot edit the project or status and sees properties read-only', async ({
  page,
  context,
  baseURL,
}) => {
  await signIn(context, baseURL!, reader);
  await page.goto(`/projects/${project}?tab=properties`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Edit project / })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Status', exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('link', { name: 'https://example.invalid/long-project-url' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit homepage' })).toHaveCount(0);
});
