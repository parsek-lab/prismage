import { expect, test, type Locator, type Page } from '@playwright/test';
import { DEFAULT_UPLOAD_SETTINGS } from 'shared';

// Entirely mocked API and Blob API: this suite needs only a web server, never a database,
// an API server or the real Vercel Blob store.
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const date = '2026-01-01T00:00:00.000Z';
const member = {
  id: uid(1),
  name: 'Member',
  email: 'member@example.com',
  avatarUrl: null,
};
const projectId = uid(3);
const taskId = uid(2);
const assetId = uid(5);
const projectName = 'Alpha';
const settings = { ...DEFAULT_UPLOAD_SETTINGS, maxBytes: 1024 };
const task = {
  id: taskId,
  projectId,
  projectName,
  title: 'Release checklist',
  description: 'Description remains in the task sheet.',
  tags: [],
  status: 'todo',
  assignee: member,
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 0, ownIgnored: false },
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite: true,
  teamOverride: false,
  teams: [],
  createdBy: member,
  createdAt: date,
  updatedAt: date,
};
const projectAsset = (name: string, pendingId = assetId) => ({
  id: uid(Number(pendingId.slice(-12)) + 1000),
  projectId,
  projectName,
  asset: {
    id: pendingId,
    kind: 'file',
    status: 'ready',
    name,
    blobPathname: `assets/${pendingId}/${name}`,
    url: null,
    contentType: 'image/png',
    sizeBytes: 100,
    uploader: member,
    createdAt: date,
    canDelete: true,
  },
  createdBy: member.id,
  createdAt: date,
  tags: [],
  canUnlink: true,
  canRemove: true,
  taskOwned: false,
  task: null,
  teamOverride: false,
  teams: [],
});

/** The completion outcome can change while the run is in progress, to reach every row state. */
type Behavior = { failCompleteFor: string | null; holdBlobMs: number };

async function fixtures(page: Page, behavior: Behavior) {
  const names = new Map<string, string>();
  let nextAsset = 100;
  // Registered first: every other external request is aborted, never sent to a real service.
  await page.route('**/*', async (route) => {
    const { hostname } = new URL(route.request().url());
    if (hostname === 'localhost' || hostname === '127.0.0.1') return route.continue();
    return route.abort();
  });
  await page.route('https://vercel.com/api/blob/**', async (route) => {
    const pathname = new URL(route.request().url()).searchParams.get('pathname') ?? '';
    if (behavior.holdBlobMs > 0) await new Promise((done) => setTimeout(done, behavior.holdBlobMs));
    await route.fulfill({
      json: {
        url: `https://blob.invalid/${pathname}`,
        downloadUrl: `https://blob.invalid/${pathname}`,
        pathname,
        contentType: 'image/png',
        contentDisposition: 'inline',
        etag: 'test',
      },
    });
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    if (method === 'POST' && path === '/api/projects/' + projectId + '/assets/pathname') {
      const name = (request.postDataJSON() as { name: string }).name;
      const pendingId = uid(nextAsset++);
      const pathname = `assets/${pendingId}/${name}`;
      names.set(pendingId, name);
      await route.fulfill({ json: { pathname } });
      return;
    }
    if (method === 'POST' && path === '/api/assets/upload-token') {
      await route.fulfill({
        json: {
          type: 'blob.generate-client-token',
          clientToken: 'vercel_blob_client_teststore_testtoken',
        },
      });
      return;
    }
    if (method === 'POST' && path.endsWith('/complete')) {
      const id = path.split('/')[3]!;
      if (names.get(id) === behavior.failCompleteFor) {
        await route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR' } } });
        return;
      }
      await route.fulfill({ json: projectAsset(names.get(id) ?? 'file', id) });
      return;
    }
    if (method === 'PATCH' && path.startsWith('/api/project-assets/')) {
      const pendingId = uid(Number(path.split('/')[3]!.slice(-12)) - 1000);
      const item = projectAsset(names.get(pendingId) ?? 'file', pendingId);
      const { tags } = request.postDataJSON() as { tags: string[] };
      await route.fulfill({ json: { ...item, tags } });
      return;
    }
    let body: unknown;
    if (path === '/api/auth/me') body = { ...member, isAdmin: false, locale: 'en', theme: 'light' };
    else if (path === `/api/projects/${projectId}`)
      body = {
        id: projectId,
        name: projectName,
        description: null,
        status: 'active',
        cover: null,
        parent: null,
        todoCount: 1,
        childCount: 0,
        myLevel: 'write',
        createdAt: date,
        updatedAt: date,
      };
    else if (path === `/api/tasks/${taskId}`) body = task;
    else if (path === '/api/tasks/filter-options')
      body = { projects: [{ id: projectId, name: projectName }], assignees: [member] };
    else if (path === '/api/tasks' || path === `/api/projects/${projectId}/tasks`)
      body = { items: [task] };
    else if (path.endsWith('/tasks/assignees')) body = { items: [member] };
    else if (path === '/api/settings/upload') body = settings;
    else if (path.startsWith('/api/suggestions/')) body = { items: [] };
    else if (path.endsWith('/unread-count')) body = { count: 0 };
    else if (path === `/api/projects/${projectId}/assets/filter-options`) body = { tags: [] };
    if (body === undefined) body = { items: [] };
    await route.fulfill({ json: body });
  });
}

const files = [
  { name: 'brief.png', mimeType: 'image/png', buffer: Buffer.alloc(100, 1) },
  { name: 'notes.md', mimeType: 'text/plain', buffer: Buffer.from('# notes') },
  { name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(2048, 2) },
  { name: 'bad.html', mimeType: 'text/html', buffer: Buffer.from('<html></html>') },
];

/** The trigger button; the hidden file input also carries the same accessible name. */
const uploadButton = (scope: Page | Locator) =>
  scope.locator('button').filter({ hasText: 'Upload files' });

const pick = async (page: Page, scope: Page | Locator = page) => {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    uploadButton(scope).click(),
  ]);
  await chooser.setFiles(files);
};

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

for (const viewport of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test(`inline upload queue reaches every state at ${viewport.name} width`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const behavior: Behavior = { failCompleteFor: null, holdBlobMs: 1500 };
    await fixtures(page, behavior);
    await page.goto(`/projects/${projectId}?tab=assets`);
    await pick(page);

    // Nothing is sent before "Upload all"; rejected files stay visible with their reason.
    await expect(page.getByText('Rejected: Exceeds the 1 KB limit')).toBeVisible();
    await expect(page.getByText('Rejected: File type not allowed')).toBeVisible();
    await expect(page.getByText('Queued')).toHaveCount(2);
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: info.outputPath(`${viewport.name}-queued.png`), fullPage: true });

    behavior.failCompleteFor = 'notes.md';
    await page.getByRole('button', { name: 'Upload all' }).click();
    await expect(page.getByRole('progressbar', { name: 'Total upload progress' })).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({
      path: info.outputPath(`${viewport.name}-in-progress.png`),
      fullPage: true,
    });

    await expect(page.getByText('Failed: Upload failed. Try again.')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText('Uploaded', { exact: true })).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({
      path: info.outputPath(`${viewport.name}-partial-failure.png`),
      fullPage: true,
    });

    behavior.failCompleteFor = null;
    await page.getByRole('button', { name: 'Retry failed (1)' }).click();
    await expect(page.getByRole('status').first()).toHaveText('2 of 2 uploaded · 2 rejected');
    await page.getByRole('button', { name: 'Dismiss big.png' }).click();
    await page.getByRole('button', { name: 'Dismiss bad.html' }).click();
    await expect(page.getByRole('status').first()).toHaveText('2 of 2 uploaded');
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: info.outputPath(`${viewport.name}-done.png`), fullPage: true });
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(uploadButton(page)).toBeVisible();
  });
}

test('the inline queue fits inside the task sheet at 390px', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const behavior: Behavior = { failCompleteFor: null, holdBlobMs: 400 };
  await fixtures(page, behavior);
  await page.goto(`/projects/${projectId}?tab=tasks&task=${taskId}`);
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('tab', { name: 'Assets' }).click();
  await pick(page, sheet);
  await expect(sheet.getByText('Rejected: File type not allowed')).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await sheet.getByRole('button', { name: 'Upload all' }).click();
  await expect(sheet.getByText('Uploaded', { exact: true }).first()).toBeVisible({
    timeout: 15_000,
  });
  expect(await noOverflow(page)).toBe(true);
  await page.screenshot({ path: info.outputPath('task-sheet-390.png'), fullPage: true });
});
