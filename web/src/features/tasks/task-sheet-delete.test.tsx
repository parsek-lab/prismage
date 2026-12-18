import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_UPLOAD_SETTINGS, type Task } from 'shared';
import '@/i18n';
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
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
let closed: ReturnType<typeof vi.fn<() => void>>;
let clipboard: ReturnType<typeof vi.fn<(value: string) => Promise<void>>>;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

function mount(id: string | null = taskId) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/projects/${projectId}?tab=tasks&task=${taskId}`]}>
        <TaskSheet id={id} close={closed} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  currentTask = { ...task };
  closed = vi.fn();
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
    if (url === `/api/tasks/${taskId}/deletion-preview`)
      return reply({ fingerprint: `v1:${'1'.repeat(64)}`, assets: [] });
    if (url === `/api/tasks/${taskId}` && method === 'DELETE') return reply(null, 204);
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

const deleteRequests = () =>
  fetcher.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([path]) => String(path));

/** Opens the sheet header menu. */
async function openActions(sheet: HTMLElement) {
  fireEvent.keyDown(await within(sheet).findByRole('button', { name: /^Actions for / }), {
    key: 'Enter',
  });
  return screen.findByRole('menu');
}

it('deletes the task from the header menu only after confirmation, then closes the sheet', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  const item = within(await openActions(sheet)).getByRole('menuitem', { name: 'Delete task' });
  expect(item).toHaveAttribute('data-variant', 'destructive');
  fireEvent.click(item);
  const confirm = await screen.findByRole('alertdialog');
  expect(deleteRequests()).toHaveLength(0);
  const action = within(confirm).getByRole('button', { name: 'Delete task' });
  await waitFor(() => expect(action).toBeEnabled());
  fireEvent.click(action);
  await waitFor(() => expect(deleteRequests()).toEqual([`/api/tasks/${taskId}`]));
  await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
});

it('lists the task actions in the header menu, with no delete button in the form', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  const menu = await openActions(sheet);
  expect(
    within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent),
  ).toEqual(['Copy ID', 'Copy link', 'Move to…', 'Delete task']);
  expect(within(sheet).queryByRole('button', { name: 'Delete task' })).not.toBeInTheDocument();
});

it('cancelling the confirmation deletes nothing and keeps the sheet open', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  fireEvent.click(within(await openActions(sheet)).getByRole('menuitem', { name: 'Delete task' }));
  const confirm = await screen.findByRole('alertdialog');
  fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(deleteRequests()).toHaveLength(0);
  expect(closed).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('offers no move or delete for a read-only or archived task', async () => {
  currentTask = { ...task, canWrite: false };
  const view = mount();
  let menu = await openActions(await screen.findByRole('dialog'));
  expect(within(menu).queryByRole('menuitem', { name: 'Delete task' })).not.toBeInTheDocument();
  expect(within(menu).queryByRole('menuitem', { name: 'Move to…' })).not.toBeInTheDocument();
  view.unmount();
  queryClient.removeQueries({ queryKey: ['tasks'] });
  currentTask = { ...task, status: 'archived' };
  mount();
  menu = await openActions(await screen.findByRole('dialog'));
  expect(within(menu).queryByRole('menuitem', { name: 'Delete task' })).not.toBeInTheDocument();
  expect(within(menu).queryByRole('menuitem', { name: 'Move to…' })).not.toBeInTheDocument();
});

it('opens the move dialog from the header menu and returns to the sheet on cancel', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  fireEvent.click(within(await openActions(sheet)).getByRole('menuitem', { name: 'Move to…' }));
  const move = await screen.findByRole('dialog', { name: /Release checklist/ });
  expect(move).not.toBe(sheet);
  fireEvent.click(within(move).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
  expect(closed).not.toHaveBeenCalled();
});
