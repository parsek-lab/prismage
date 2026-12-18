import { expect, test, type Page } from '@playwright/test';

// Synthetic API fixtures only: no database setup or live account changes.
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const date = '2026-01-01T00:00:00.000Z';
const title = 'A long project title with enough words to wrap on a phone';
const base = {
  id: uid(1),
  name: title,
  description: 'Project description',
  status: 'active',
  cover: null,
  parent: null,
  todoCount: 0,
  createdAt: date,
  updatedAt: date,
};
async function fixtures(page: Page, level: 'read' | 'write', cover: boolean) {
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = { items: [] };
    if (path === '/api/auth/me')
      body = {
        id: uid(3),
        name: 'Reader',
        email: 'reader@example.invalid',
        avatarUrl: null,
        isAdmin: true,
        locale: 'en',
        theme: 'system',
      };
    if (path === `/api/projects/${base.id}`)
      body = {
        ...base,
        myLevel: level,
        childCount: 0,
        cover: cover ? { linkId: uid(4), assetId: uid(5) } : null,
      };
    if (path === '/api/tasks/filter-options') body = { projects: [], assignees: [] };
    if (path === '/api/notifications') body = { items: [], unreadCount: 0 };
    if (path === `/api/assets/${uid(5)}/download`) {
      await route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="gray"/></svg>',
      });
      return;
    }
    await route.fulfill({ json: body });
  });
}

for (const level of ['read', 'write'] as const) {
  for (const cover of [false, true]) {
    test(`${level}, cover=${cover}: coherent header, actual names and mobile targets`, async ({
      page,
    }, info) => {
      await fixtures(page, level, cover);
      await page.goto(`/projects/${base.id}`);
      const header = page.locator('main header[data-area=projects]');
      const heading = header.getByRole('heading', { level: 1, name: title });
      await expect(heading).toBeVisible();
      await expect(heading.getByRole('button')).toHaveCount(0);
      await expect(
        header.getByText(`Your access: ${level === 'write' ? 'Can edit' : 'Read only'}`),
      ).toBeVisible();
      const edit = header.getByRole('button', { name: `Edit project ${title}`, exact: true });
      if (level === 'write') await expect(edit).toHaveAccessibleName(`Edit project ${title}`);
      else await expect(edit).toHaveCount(0);
      await expect(header.getByRole('button', { name: 'Delete project', exact: true })).toHaveCount(
        0,
      );
      for (const theme of ['light', 'dark']) {
        await page.evaluate(
          (value) => document.documentElement.classList.toggle('dark', value === 'dark'),
          theme,
        );
        for (const width of [390, 820, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          const box = (await heading.boundingBox())!;
          if (cover) {
            const image = header.getByRole('img', { name: `Cover of ${title}` });
            const imageBox = (await image.boundingBox())!;
            expect(imageBox.width).toBe(160);
            expect(imageBox.height).toBe(90);
            if (width >= 820) expect(imageBox.x).toBeGreaterThan(box.x + box.width);
          } else await expect(header.getByRole('img')).toHaveCount(0);
          if (level === 'write' && width === 390) {
            const target = (await edit.boundingBox())!;
            // Sub-pixel rounding: a 44px Tailwind size can measure 43.6 in Chromium.
            expect(Math.round(target.width)).toBeGreaterThanOrEqual(44);
            expect(Math.round(target.height)).toBeGreaterThanOrEqual(44);
          }
          await page.screenshot({
            path: info.outputPath(`header-${theme}-${width}.png`),
            fullPage: true,
          });
        }
      }
      if (level === 'write') {
        await edit.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('dialog', { name: 'Edit project' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(edit).toBeFocused();
      }
      await page.evaluate(() => {
        localStorage.setItem('prismage.adminMode', 'true');
        window.dispatchEvent(new Event('storage'));
      });
      const remove = header.getByRole('button', { name: 'Delete project', exact: true });
      await expect(remove).toHaveAccessibleName('Delete project');
      await remove.click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await page.evaluate(() => {
        localStorage.setItem('prismage.adminMode', 'false');
        window.dispatchEvent(new Event('storage'));
      });
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(remove).toHaveCount(0);
    });
  }
}

test('flat dashboard preserves eligible order and real parent destinations at each width', async ({
  page,
}, info) => {
  await fixtures(page, 'write', false);
  const child = {
    ...base,
    id: uid(6),
    name: 'Child project',
    parent: { id: uid(7), name: 'Readable ineligible parent' },
  };
  await page.route('**/api/projects?**', async (route) => {
    expect(new URL(route.request().url()).search).toBe('?hasOpenTasks=true');
    await route.fulfill({ json: { items: [child, { ...base, status: 'archived' }] } });
  });
  await page.goto('/');
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: 'Child project', exact: true })).toBeVisible();
  await expect(
    main.getByRole('link', { name: 'Part of Readable ineligible parent', exact: true }),
  ).toHaveAttribute('href', `/projects/${uid(7)}`);
  await expect(main.getByRole('listitem')).toHaveCount(2);
  await expect(main.locator('a a, ul ul')).toHaveCount(0);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(
      (value) => document.documentElement.classList.toggle('dark', value === 'dark'),
      theme,
    );
    for (const width of [390, 820, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const cards = main.getByRole('listitem');
      for (const card of await cards.all()) {
        const frame = (await card.getByRole('img').boundingBox())!;
        expect(frame.width).toBe(96);
        expect(frame.height).toBe(54);
      }
      await page.screenshot({
        path: info.outputPath(`dashboard-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
});
