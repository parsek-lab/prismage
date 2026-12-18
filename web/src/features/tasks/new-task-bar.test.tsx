import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Task } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { DashboardPage } from '@/features/dashboard/dashboard-page';
import { TasksPage } from './tasks-page';
import { TasksTab } from './tasks-tab';
import { reply, uid } from '@/test/http';

const me = { id: uid(1), name: 'Me', email: 'me@example.com', avatarUrl: null };
const now = '2026-01-01T00:00:00.000Z';
const projectIds = { write: uid(10), read: uid(11), broken: uid(12) };
const created: Task = {
  id: uid(20),
  projectId: projectIds.write,
  projectName: 'Writable',
  title: 'Draft title',
  description: null,
  status: 'todo',
  assignee: me,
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
  createdBy: me,
  createdAt: now,
  updatedAt: now,
};
const listed = (id: string, name: string) => ({
  id,
  name,
  description: null,
  status: 'active',
  cover: null,
  parent: null,
  todoCount: 0,
  createdAt: now,
  updatedAt: now,
});
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
let projectsReply: () => Response;
let createdOnce = false;
const writes = () => fetcher.mock.calls.filter(([, init]) => init?.method === 'POST');

function Location() {
  return <output aria-label="Location">{useLocation().pathname + useLocation().search}</output>;
}
const mount = (element: React.ReactNode, entry: string) =>
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="*" element={element} />
        </Routes>
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  projectsReply = () =>
    reply({
      items: [
        listed(projectIds.write, 'Writable'),
        listed(projectIds.read, 'Read only'),
        listed(projectIds.broken, 'Broken'),
      ],
    });
  createdOnce = false;
  queryClient.setQueryData(['me'], { ...me, isAdmin: false, locale: 'en', theme: 'system' });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  for (const [key, value] of Object.entries({
    scrollIntoView: vi.fn(),
    hasPointerCapture: () => false,
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
  }))
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value });
  fetcher = vi.fn(async (path, init) => {
    const url = String(path);
    const detail = (id: string, level: string) =>
      reply({ ...listed(id, id), myLevel: level, childCount: 0 });
    if (url === '/api/projects') return projectsReply();
    if (url === `/api/projects/${projectIds.write}`) return detail(projectIds.write, 'write');
    if (url === `/api/projects/${projectIds.read}`) return detail(projectIds.read, 'read');
    if (url === `/api/projects/${projectIds.broken}`)
      return reply({ error: { code: 'INTERNAL_ERROR' } }, 500);
    if (url === `/api/projects/${projectIds.write}/tasks` && init?.method === 'POST') {
      createdOnce = true;
      return reply(created, 201);
    }
    if (url === `/api/projects/${projectIds.write}/tasks/assignees`) return reply({ items: [me] });
    if (url.startsWith('/api/tasks/filter-options')) return reply({ projects: [], assignees: [] });
    if (url === `/api/tasks/${created.id}`) return reply(created);
    if (url.startsWith('/api/suggestions/')) return reply({ items: [] });
    if (url.includes('/tasks') || url.startsWith('/api/notifications'))
      return reply({ items: [], unreadCount: 0, nextCursor: null });
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  for (const key of [
    'scrollIntoView',
    'hasPointerCapture',
    'setPointerCapture',
    'releasePointerCapture',
  ])
    Reflect.deleteProperty(HTMLElement.prototype, key);
});

const pick = async (name: string) => {
  const trigger = await screen.findByRole('combobox', { name: 'Project for the new task' });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole('option', { name }));
};
const before = (a: HTMLElement, b: HTMLElement) =>
  expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
const start = async (title = 'Draft title') => {
  fireEvent.change(await screen.findByLabelText('New task title'), { target: { value: title } });
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
};

it('global Tasks: bar sits between the title and the filters, project is selectable', async () => {
  mount(<TasksPage />, '/tasks?q=keep');
  const bar = await screen.findByLabelText('New task title');
  before(screen.getByRole('heading', { level: 1, name: 'Tasks' }), bar);
  before(bar, screen.getByLabelText('Search tasks'));
  expect(screen.getByRole('button', { name: 'Add task' })).toBeDisabled();
  await pick('Writable');
  fireEvent.change(bar, { target: { value: 'Draft title' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add task' })).toBeEnabled());
});

it('global Tasks: opening and cancelling the draft create nothing; Save posts once and opens the task', async () => {
  mount(<TasksPage />, '/tasks?q=keep');
  await pick('Writable');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add task' })).toBeDisabled());
  await start();
  const sheet = await screen.findByRole('dialog');
  // The new-task form opens with the caret in its title.
  await waitFor(() => expect(within(sheet).getByLabelText('Title')).toHaveFocus());
  expect(writes()).toHaveLength(0);
  fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name: 'Create task' }),
  );
  await waitFor(() => expect(createdOnce).toBe(true));
  expect(writes()).toHaveLength(1);
  await waitFor(() =>
    expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${created.id}`),
  );
  expect(screen.getByLabelText('Location')).toHaveTextContent('q=keep');
  expect(await screen.findAllByRole('dialog')).toHaveLength(1);
  expect(screen.getByLabelText('New task title')).toHaveValue('');
});

it('read-only project: add stays disabled with a hint, no request', async () => {
  mount(<TasksPage />, '/tasks');
  fireEvent.change(await screen.findByLabelText('New task title'), { target: { value: 'x' } });
  await pick('Read only');
  expect(await screen.findByText(/read-only access/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add task' })).toBeDisabled();
  expect(writes()).toHaveLength(0);
});

it('shows a loading hint, then an error, for the picked project access check', async () => {
  mount(<TasksPage />, '/tasks');
  await pick('Broken');
  expect(await screen.findByText('Checking your access to this project…')).toBeInTheDocument();
  expect(await screen.findByText('The request failed. Try again.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add task' })).toBeDisabled();
});

it('shows the project list error and the empty state', async () => {
  projectsReply = () => reply({ error: { code: 'INTERNAL_ERROR' } }, 500);
  mount(<TasksPage />, '/tasks');
  expect(await screen.findAllByText('The request failed. Try again.')).not.toHaveLength(0);
  cleanup();
  queryClient.clear();
  projectsReply = () => reply({ items: [] });
  mount(<TasksPage />, '/tasks');
  expect(await screen.findByText('No projects available')).toBeInTheDocument();
});

it('project tab: bar is above the filters and only for writers', async () => {
  const { unmount } = mount(
    <TasksTab projectId={projectIds.write} canWrite />,
    `/projects/${projectIds.write}?tab=tasks`,
  );
  const bar = await screen.findByLabelText('New task title');
  before(bar, screen.getByLabelText('Search tasks'));
  expect(screen.queryByRole('combobox', { name: 'Project for the new task' })).toBeNull();
  unmount();
  mount(<TasksTab projectId={projectIds.write} />, `/projects/${projectIds.write}?tab=tasks`);
  await screen.findByLabelText('Search tasks');
  expect(screen.queryByLabelText('New task title')).toBeNull();
});

it('Dashboard: bar follows the title; Save navigates to the created task in its project', async () => {
  mount(<DashboardPage />, '/');
  const bar = await screen.findByLabelText('New task title');
  before(screen.getByRole('heading', { level: 1 }), bar);
  before(bar, screen.getByRole('heading', { name: 'Notifications' }));
  await pick('Writable');
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(`/api/projects/${projectIds.write}`, expect.anything()),
  );
  fireEvent.change(bar, { target: { value: 'Draft title' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add task' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name: 'Create task' }),
  );
  await waitFor(() =>
    expect(screen.getByLabelText('Location')).toHaveTextContent(
      `/projects/${projectIds.write}?tab=tasks&task=${created.id}`,
    ),
  );
  expect(writes()).toHaveLength(1);
});
