import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_UPLOAD_SETTINGS, type Task } from 'shared';

// Entirely mocked API: this suite needs only a web server, never a database or API server.
const member = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Member',
  email: 'member@example.com',
  avatarUrl: null,
};
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000002';
const task = (id = taskId, title = 'Release checklist'): Task => ({
  id,
  projectId,
  projectName: 'Alpha',
  title,
  description: 'Description remains in the task sheet.',
  tags: ['function', 'layout'],
  status: 'todo',
  assignee: member,
  dueDate: null,
  durationMinutes: null,
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite: true,
  teamOverride: false,
  teams: [],
  createdBy: member,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

async function mockTasks(page: Page, rows = [task()], projectLevel = 'write') {
  let items = [...rows];
  const requests: string[] = [];
  const ranks: { id: string; beforeId: string | null }[] = [];
  const patches: { id: string; body: unknown }[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const search = url.searchParams;
    requests.push(path + url.search);
    if (request.method() === 'PATCH' && /^\/api\/tasks\/[^/]+$/.test(path))
      patches.push({ id: path.split('/')[3]!, body: request.postDataJSON() });
    let body: unknown;
    if (path === '/api/auth/me') body = { ...member, isAdmin: false, locale: 'en', theme: 'light' };
    else if (path === '/api/tasks/filter-options')
      body = { projects: [{ id: projectId, name: 'Alpha' }], assignees: [member] };
    else if (path === '/api/tasks' || path === `/api/projects/${projectId}/tasks`)
      body = {
        items: items.filter(
          (item) =>
            (search.get('assignee') !== 'me' || item.assignee?.id === member.id) &&
            (search.get('statuses') ?? 'todo,doing').split(',').includes(item.status) &&
            (!search.get('q') ||
              `${item.title} ${item.description}`
                .toLowerCase()
                .includes(search.get('q')!.toLowerCase())),
        ),
      };
    else if (path.endsWith('/tasks/assignees')) body = { items: [member] };
    else if (path === `/api/projects/${projectId}`)
      body = {
        id: projectId,
        name: 'Alpha',
        description: null,
        status: 'active',
        cover: null,
        parent: null,
        todoCount: 1,
        childCount: 0,
        myLevel: projectLevel,
        createdAt: task().createdAt,
        updatedAt: task().updatedAt,
      };
    else if (/\/api\/tasks\/[^/]+\/rank$/.test(path)) {
      const id = path.split('/')[3]!;
      const { beforeId } = request.postDataJSON() as { beforeId: string | null };
      ranks.push({ id, beforeId });
      const moved = items.find((item) => item.id === id)!;
      items = items.filter((item) => item.id !== id);
      const at = beforeId ? items.findIndex((item) => item.id === beforeId) : -1;
      items.splice(at < 0 ? items.length : at, 0, moved);
      await route.fulfill({ status: 204 });
      return;
    } else if (/\/api\/tasks\/[^/]+$/.test(path))
      body = items.find((item) => item.id === path.split('/')[3]);
    else if (path === '/api/settings/upload') body = DEFAULT_UPLOAD_SETTINGS;
    else if (path.startsWith('/api/suggestions/'))
      body = { items: ['function', 'layout', 'other'] };
    else if (path.endsWith('/unread-count')) body = { count: 0 };
    else if (/\/(notes|assets|subscribers|notifications|mentionable|teams)$/.test(path))
      body = { items: [] };
    if (body === undefined) {
      await route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND' } } });
      return;
    }
    await route.fulfill({ json: body });
  });
  return { requests, ranks, patches };
}

for (const width of [320, 390, 820, 1440]) {
  test(`task layout, computed names and hit areas at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await mockTasks(page);
    await page.goto('/tasks');
    const title = page.getByRole('button', { name: 'Release checklist', exact: true });
    const row = page.getByRole('listitem').filter({ has: title });
    await expect(title).toBeVisible();
    if (width < 640) {
      await expect(row.getByText('function', { exact: true })).toBeVisible();
      await expect(row.getByText('layout', { exact: true })).toBeVisible();
    } else {
      await expect(row.getByText('function, layout', { exact: true })).toBeVisible();
    }
    await expect(row.getByText('Description remains in the task sheet.')).toHaveCount(0);
    await expect(row.getByText('0 notes')).toHaveCount(0);
    await expect(row.getByText('0 assets')).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Filter by status' })).toHaveCount(0);
    const menu = page.getByRole('button', { name: 'Actions for Release checklist' });
    const assignee = page.getByRole('button', { name: 'Assignee for Release checklist' });
    const controls = [
      page.getByRole('button', { name: 'Reorder Release checklist' }),
      page.getByRole('combobox', { name: 'Status for Release checklist' }),
      menu,
      assignee,
      page.getByRole('button', { name: 'Due date for Release checklist' }),
    ];
    const bounds = [];
    for (const control of controls) {
      await expect(control).toHaveAccessibleName(/Release checklist/);
      const box = (await control.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(width < 640 ? 44 : 24);
      expect(box.height).toBeGreaterThanOrEqual(width < 640 ? 44 : 24);
      bounds.push(box);
    }
    for (let first = 0; first < bounds.length; first++) {
      for (let second = first + 1; second < bounds.length; second++) {
        const a = bounds[first]!;
        const b = bounds[second]!;
        expect(
          a.x >= b.x + b.width ||
            b.x >= a.x + a.width ||
            a.y >= b.y + b.height ||
            b.y >= a.y + a.height,
        ).toBe(true);
      }
    }
    for (const control of [
      row.getByRole('link', { name: 'Alpha' }),
      page.getByRole('button', { name: /^Status:/ }),
    ]) {
      const box = (await control.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(24);
      expect(box.height).toBeGreaterThanOrEqual(24);
    }
    if (width === 390) expect((await row.boundingBox())!.height).toBeLessThanOrEqual(140);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    // The assignee cell shows the avatar alone: the name never widens the column.
    await expect(assignee.locator('[data-slot="avatar"]')).toHaveCount(1);
    await expect(row.getByText('Member', { exact: true })).toHaveCount(0);
    // The avatar is the trigger of the user list, reachable from the keyboard.
    await assignee.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('menu').getByRole('menuitemradio', { name: 'Member' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(assignee).toBeFocused();
    await menu.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await test.info().attach('geometry', {
      body: JSON.stringify({ width, row: await row.boundingBox(), controls: bounds }),
      contentType: 'application/json',
    });
  });
}

test('an unassigned task offers an Assign link, not an empty picker', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 1000 });
  const { patches } = await mockTasks(page, [{ ...task(), assignee: null }]);
  // The default filter is "assigned to me", so an unassigned task needs the wider scope.
  await page.goto('/tasks?assignee=all');
  const assign = page.getByRole('button', { name: 'Assignee for Release checklist' });
  await expect(assign).toHaveText('Assign');
  await expect(assign).toHaveAccessibleName('Assignee for Release checklist');
  await expect(page.getByRole('listitem').locator('[data-slot="avatar"]')).toHaveCount(0);
  const box = (await assign.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await assign.click();
  await page.getByRole('menuitemradio', { name: 'Member' }).click();
  await expect.poll(() => patches).toEqual([{ id: taskId, body: { assigneeId: member.id } }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('URL-backed filters restore, reset and keep an excluded direct task link actionable', async ({
  page,
}) => {
  const doneTask = { ...task(), status: 'done' as const, assignee: null };
  await mockTasks(page, [doneTask], 'read');
  await page.goto(`/tasks?task=${taskId}&q=excluded&children=true`);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
    doneTask.title,
  );
  await expect(dialog.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Add asset', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Add note', exact: true })).toHaveCount(0);
  const remove = dialog.getByRole('button', { name: 'Remove tag function' });
  await expect(remove).toHaveAccessibleName('Remove tag function');
  const box = (await remove.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(24);
  expect(box.height).toBeGreaterThanOrEqual(24);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('excluded');
  await expect(page.getByText('No tasks match these filters')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).first().click();
  // Done tasks stay hidden by default, so clearing the filters is not enough to list this one.
  const status = page.getByRole('button', { name: /^Status:/ });
  await expect(status).toContainText('To do, Doing');
  await expect(page.getByRole('button', { name: doneTask.title, exact: true })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('children')).toBe('true');
  expect(new URL(page.url()).searchParams.get('assignee')).toBe('all');
  await status.click();
  await page.getByRole('menuitemcheckbox', { name: /^Done/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: doneTask.title, exact: true })).toBeVisible();
  await expect(status).toContainText('To do, Doing, Done');
  await page.reload();
  await expect(page.getByRole('button', { name: /^Status:/ })).toContainText('To do, Doing, Done');
  await expect(page.getByRole('button', { name: doneTask.title, exact: true })).toBeVisible();
});

test('keyboard and pointer reorder only visible undated rows', async ({ page }) => {
  const secondId = '00000000-0000-4000-8000-000000000004';
  const hiddenId = '00000000-0000-4000-8000-000000000005';
  const { ranks } = await mockTasks(page, [
    task(),
    { ...task(hiddenId, 'Hidden completed task'), status: 'done' },
    task(secondId, 'Second task'),
  ]);
  await page.goto('/tasks');
  const first = page.getByRole('button', { name: 'Reorder Release checklist' });
  const second = page.getByRole('button', { name: 'Reorder Second task' });
  await expect(first).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reorder Hidden completed task' })).toHaveCount(0);
  await first.focus();
  await page.keyboard.press('Space');
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowDown');
  const movingRow = page.getByRole('listitem').filter({ has: first });
  await expect
    .poll(() =>
      movingRow.evaluate((node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).m42),
    )
    .toBeGreaterThan(0);
  await page.keyboard.press('Space');
  await expect.poll(() => ranks.length).toBe(1);
  expect(ranks[0]).toEqual({ id: taskId, beforeId: null });
  await expect(page.getByRole('listitem').first()).toContainText('Second task');
  await expect(movingRow).toHaveCSS('transform', 'none');
  const from = (await first.boundingBox())!;
  const to = (await second.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => ranks.length).toBe(2);
  expect(ranks[1]).toEqual({ id: taskId, beforeId: secondId });
});

test('touch scrolling outside the drag handle does not reorder tasks', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  const rows = Array.from({ length: 40 }, (_, index) =>
    task(`00000000-0000-4000-8000-${String(index + 20).padStart(12, '0')}`, `Task ${index + 1}`),
  );
  const { ranks } = await mockTasks(page, rows);
  await page.goto('/tasks');
  await expect(page.getByRole('button', { name: 'Task 1', exact: true })).toBeVisible();
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await session.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: 350, y: 570 }],
  });
  for (const y of [530, 470, 400, 330, 260, 180]) {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 350, y }],
    });
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  expect(ranks).toHaveLength(0);
  await session.detach();
});

test('long titles and unbroken tags reflow without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 1000 });
  const long = {
    ...task(),
    title: 'A long task title that wraps across several readable lines without clipping',
    tags: ['x'.repeat(50), 'layout'],
  };
  await mockTasks(page, [long]);
  await page.goto('/tasks');
  await expect(page.getByRole('button', { name: long.title, exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
