import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_UPLOAD_SETTINGS, type Task } from 'shared';

// Entirely mocked API: this suite needs only a web server, never a database.
const member = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Member',
  email: 'member@example.com',
  avatarUrl: null,
};
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000002';
const longTitle = `Release checklist ${'supercalifragilistic'.repeat(8)}`;
const task = (title = longTitle, canWrite = true): Task => ({
  id: taskId,
  projectId,
  projectName: 'Alpha',
  title,
  description: '',
  tags: [],
  status: 'todo',
  assignee: member,
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 1, ownIgnored: false },
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite,
  teamOverride: false,
  teams: [],
  createdBy: member,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

async function mockTask(page: Page, row: Task) {
  const patches: unknown[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH' && /^\/api\/tasks\/[^/]+$/.test(path))
      patches.push(request.postDataJSON());
    let body: unknown;
    if (path === '/api/auth/me') body = { ...member, isAdmin: false, locale: 'en', theme: 'light' };
    else if (path === '/api/tasks/filter-options')
      body = { projects: [{ id: projectId, name: 'Alpha' }], assignees: [member] };
    else if (path === '/api/tasks' || path === `/api/projects/${projectId}/tasks`)
      body = { items: [row] };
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
        myLevel: 'write',
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    else if (path === `/api/tasks/${taskId}`) body = row;
    else if (path === `/api/tasks/${taskId}/schedule`)
      body = {
        effortMinutes: 0,
        criticalPathMinutes: 0,
        unestimated: 0,
        ignoredOwn: 0,
        effectiveDue: null,
        limitedBy: null,
        latestStart: null,
      };
    else if (path === '/api/settings/upload') body = DEFAULT_UPLOAD_SETTINGS;
    else if (path.startsWith('/api/suggestions/')) body = { items: [] };
    else if (path.endsWith('/unread-count')) body = { count: 0 };
    else if (/\/(notes|assets|subscribers|subtasks|notifications|mentionable|teams)$/.test(path))
      body = { items: [] };
    else if (path.startsWith('/api/tasks/parent-options')) body = { items: [] };
    if (body === undefined) {
      await route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND' } } });
      return;
    }
    await route.fulfill({ json: body });
  });
  return { patches };
}

for (const width of [320, 1440]) {
  test(`the header copy button shows on every tab at ${width}px without overflow`, async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.setViewportSize({ width, height: 900 });
    const { patches } = await mockTask(page, task());
    await page.goto(`/tasks?task=${taskId}`);
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
      longTitle,
    );
    const copy = dialog.getByRole('button', { name: 'Copy ID' });
    await expect(copy).toBeVisible();
    await expect(copy).toHaveAccessibleName('Copy ID');
    const box = (await copy.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    for (const tab of ['Assets', 'Notes', 'Main']) {
      await dialog.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
      await expect(copy).toBeVisible();
    }
    await copy.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(taskId);
    // Copying is not an edit: the editor stays open and nothing is saved.
    await expect(dialog).toBeVisible();
    await expect(page.getByText('ID copied')).toBeVisible();
    expect(patches).toHaveLength(0);
  });
}

test('a read-only task still offers the header copy button', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await mockTask(page, task(longTitle, false));
  await page.goto(`/tasks?task=${taskId}`);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Copy ID' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
});
