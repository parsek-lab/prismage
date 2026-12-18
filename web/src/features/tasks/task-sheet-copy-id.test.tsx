import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_UPLOAD_SETTINGS, type Task } from 'shared';
import '@/i18n';
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { toast } from 'sonner';
import { queryClient } from '@/lib/api';
import { TaskSheet } from './task-sheet';
import { reply } from '@/test/http';

const projectId = '00000000-0000-4000-8000-000000000001';
const taskId = '00000000-0000-4000-8000-000000000002';
const person = {
  id: '00000000-0000-4000-8000-000000000003',
  name: 'Project member',
  email: 'member@example.com',
  avatarUrl: null,
};
const task: Task = {
  id: taskId,
  projectId,
  projectName: 'Task features',
  title: 'Release checklist',
  description: '',
  status: 'todo',
  assignee: null,
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 1, ownIgnored: false },
  tags: [],
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite: true,
  teamOverride: false,
  teams: [],
  createdBy: person,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
let currentTask: Task;
let taskStatus: number;
/** Holds the task response open, so the loading state can be inspected. */
let holdTask: boolean;
let clipboard: ReturnType<typeof vi.fn<(value: string) => Promise<void>>>;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

function mount(id: string | null = taskId) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/projects/${projectId}?tab=tasks&task=${taskId}`]}>
        <TaskSheet id={id} close={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const writes = () => fetcher.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');

beforeEach(() => {
  currentTask = { ...task };
  taskStatus = 200;
  holdTask = false;
  clipboard = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboard },
  });
  queryClient.setQueryData(['me'], { ...person, isAdmin: false, locale: 'en', theme: 'system' });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', {
    configurable: true,
    value: vi.fn(),
  });
  fetcher = vi.fn(async (path, options) => {
    const url = String(path);
    const method = options?.method ?? 'GET';
    if (url === `/api/tasks/${taskId}`) {
      if (holdTask) await new Promise(() => {});
      if (taskStatus !== 200) return reply({ error: { code: 'INTERNAL_ERROR' } }, taskStatus);
      if (method === 'PATCH') {
        currentTask = { ...currentTask, ...JSON.parse(String(options?.body)) };
        return reply(currentTask);
      }
      return reply(currentTask);
    }
    if (url === `/api/projects/${projectId}`)
      return reply({
        id: projectId,
        name: 'Release project',
        description: null,
        status: 'active',
        cover: null,
        parent: null,
        todoCount: 0,
        childCount: 0,
        myLevel: 'write',
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      });
    if (url === '/api/settings/upload') return reply(DEFAULT_UPLOAD_SETTINGS);
    if (url === `/api/tasks/${taskId}/schedule`)
      return reply({
        effortMinutes: 0,
        criticalPathMinutes: 0,
        unestimated: 1,
        ignoredOwn: 0,
        effectiveDue: null,
        limitedBy: null,
        latestStart: null,
      });
    if (method === 'GET') return reply({ items: [] });
    return reply(null, 204);
  });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
  for (const key of [
    'scrollIntoView',
    'hasPointerCapture',
    'setPointerCapture',
    'releasePointerCapture',
  ])
    Reflect.deleteProperty(HTMLElement.prototype, key);
});

const ACTIONS = /^Actions for /;
/** Opens the header actions menu and returns one of its items. */
async function menuItem(scope: HTMLElement, name: string) {
  fireEvent.keyDown(await within(scope).findByRole('button', { name: ACTIONS }), { key: 'Enter' });
  return screen.findByRole('menuitem', { name });
}

it('copies the full task id from the header menu without saving or closing the editor', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  fireEvent.click(await menuItem(sheet, 'Copy ID'));
  await waitFor(() => expect(clipboard).toHaveBeenCalledWith(taskId));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('ID copied'));
  // A copy is not an edit: nothing is saved and the editor stays open.
  expect(writes()).toHaveLength(0);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('keeps the header menu on every tab and offers only copies for a read-only task', async () => {
  currentTask = { ...task, canWrite: false, noteCount: 1, assetCount: 1 };
  mount();
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByRole('button', { name: ACTIONS })).toBeInTheDocument();
  fireEvent.mouseDown(within(sheet).getByRole('tab', { name: /^Notes/ }), {
    button: 0,
    ctrlKey: false,
  });
  expect(within(sheet).getByRole('button', { name: ACTIONS })).toBeInTheDocument();
  fireEvent.mouseDown(within(sheet).getByRole('tab', { name: /^Assets/ }), {
    button: 0,
    ctrlKey: false,
  });
  expect(await menuItem(sheet, 'Copy ID')).toBeInTheDocument();
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    'Copy ID',
    'Copy link',
  ]);
});

it('reports a clipboard failure instead of a success', async () => {
  clipboard.mockRejectedValueOnce(new Error('denied'));
  mount();
  const sheet = await screen.findByRole('dialog');
  fireEvent.click(await menuItem(sheet, 'Copy ID'));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('Copy failed. Check clipboard permissions.'),
  );
  expect(toast.success).not.toHaveBeenCalled();
});

it('offers no id to copy while the task loads, after an error, or in a new-task draft', async () => {
  holdTask = true;
  const loading = mount();
  const loadingSheet = await screen.findByRole('dialog');
  expect(within(loadingSheet).queryByRole('button', { name: ACTIONS })).not.toBeInTheDocument();
  loading.unmount();
  queryClient.clear();

  holdTask = false;
  taskStatus = 500;
  mount();
  const failedSheet = await screen.findByRole('dialog');
  expect(await within(failedSheet).findByText(/request failed/i)).toBeInTheDocument();
  expect(within(failedSheet).queryByRole('button', { name: ACTIONS })).not.toBeInTheDocument();
  cleanup();
  queryClient.clear();

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/projects/${projectId}?tab=tasks`]}>
        <TaskSheet
          id={null}
          draft={{ projectId, title: 'New task', assigneeId: null }}
          close={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const draftSheet = await screen.findByRole('dialog');
  expect(
    within(draftSheet).getByText('New task', { selector: '[data-slot="sheet-title"]' }),
  ).toBeInTheDocument();
  expect(within(draftSheet).queryByRole('button', { name: ACTIONS })).not.toBeInTheDocument();
});

it('hides the header menu when a previously loaded task fails reauthorization', async () => {
  mount();
  expect(await screen.findByRole('button', { name: ACTIONS })).toBeInTheDocument();
  taskStatus = 500;
  await queryClient.refetchQueries({ queryKey: ['tasks', 'detail', taskId], exact: true });
  await waitFor(() => {
    expect(queryClient.getQueryState(['tasks', 'detail', taskId])?.status).toBe('error');
    expect(screen.queryByRole('button', { name: ACTIONS })).not.toBeInTheDocument();
  });
  expect(clipboard).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(0);
});

it('keeps a long title from crowding the header menu and close button', async () => {
  currentTask = { ...task, title: 'Release checklist '.repeat(30).trim() };
  mount();
  const sheet = await screen.findByRole('dialog');
  const actions = await within(sheet).findByRole('button', { name: ACTIONS });
  // The buttons keep their size next to the title.
  expect(actions.parentElement).toHaveClass('shrink-0');
  expect(within(sheet).getByRole('button', { name: 'Close' }).parentElement).toBe(
    actions.parentElement,
  );
  expect(within(sheet).getByText(currentTask.title)).toHaveClass('break-words');
});
