import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { Notification, Task } from 'shared';
import '@/i18n';
import { ThemeProvider } from '@/features/theme/theme-provider';
import {
  useDeleteNotification,
  useMarkAllNotificationsRead,
} from '@/features/notifications/use-notifications';
import { AppLayout } from './app-layout';
import { uid } from '@/test/http';

const person = { id: uid(1), name: 'Writer', email: 'writer@example.com', avatarUrl: null };
const me = {
  id: uid(1),
  name: 'Nav User',
  email: 'nav@example.com',
  avatarUrl: null,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
};
const NOW = new Date('2026-01-01T00:00:00.000Z');

const notification = (n: number): Notification => ({
  id: uid(500 + n),
  type: 'project_shared',
  resourceType: 'project',
  resourceId: uid(900 + n),
  projectId: uid(800 + n),
  actor: person,
  context: { projectName: `Shared ${n}`, taskTitle: null, projectLevel: 'read' },
  payload: null,
  readAt: null,
  createdAt: NOW.toISOString(),
});

const dueTask: Task = {
  id: uid(1000),
  projectId: uid(800),
  projectName: 'Project 800',
  title: 'Due task',
  description: null,
  status: 'todo',
  assignee: person,
  dueDate: '2026-11-20',
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 1, ownIgnored: false },
  tags: [],
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite: false,
  teamOverride: false,
  teams: [],
  createdBy: person,
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
};

function stubApi(options: {
  unreadCount: number;
  items?: Notification[];
  notificationsStatus?: number;
  tasks?: Task[];
}) {
  const state = {
    unreadCount: options.unreadCount,
    notificationsStatus: options.notificationsStatus ?? 200,
    items: options.items ?? [],
  };
  const calls: { path: string; method: string }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    calls.push({ path: url.pathname + url.search, method });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.pathname === '/api/auth/me') return json(me);
    if (url.pathname === '/api/notifications') {
      if (state.notificationsStatus !== 200)
        return json({ error: { code: 'INTERNAL_ERROR' } }, state.notificationsStatus);
      return json({ items: state.items, unreadCount: state.unreadCount });
    }
    if (url.pathname === '/api/notifications/read-all' && method === 'POST') {
      state.items = state.items.map((n) => ({ ...n, readAt: n.readAt ?? NOW.toISOString() }));
      state.unreadCount = 0;
      return json({ unreadCount: 0 });
    }
    const single = /^\/api\/notifications\/([^/]+)$/.exec(url.pathname);
    if (single && method === 'DELETE') {
      state.items = state.items.filter((n) => n.id !== single[1]);
      state.unreadCount -= 1;
      return json({ unreadCount: state.unreadCount });
    }
    if (url.pathname === '/api/tasks') return json({ items: options.tasks ?? [] });
    return json({});
  });
  vi.stubGlobal('fetch', fetcher);
  return { fetcher, calls, state };
}

/** The read/delete buttons live outside the header, like the dashboard list would. */
function CacheControls() {
  const remove = useDeleteNotification();
  const markAll = useMarkAllNotificationsRead();
  return (
    <div>
      <button
        type="button"
        aria-label="delete notification"
        onClick={() => remove.mutate(uid(500))}
      />
      <button type="button" aria-label="mark all read" onClick={() => markAll.mutate()} />
    </div>
  );
}

function Location() {
  return <output aria-label="Location">{useLocation().pathname}</output>;
}

function mount(options: Parameters<typeof stubApi>[0], path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['me'], me);
  const api = stubApi(options);
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<AppLayout />}>
              <Route
                path="/"
                element={
                  <>
                    <p data-testid="dashboard-route" />
                    <CacheControls />
                  </>
                }
              />
              <Route path="/projects" element={<p data-testid="projects-route" />} />
              <Route path="/tasks" element={<p data-testid="tasks-route" />} />
            </Route>
          </Routes>
          <Location />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { ...api, client };
}

const badgeOf = (link: HTMLElement) => link.querySelector('[data-slot="badge"]');

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('removes the header bell and moves the unread count onto the Dashboard nav item', async () => {
  mount({ unreadCount: 6 });
  const dashboard = await screen.findByRole('link', {
    name: 'Dashboard, 6 unread notifications',
  });
  expect(screen.queryByRole('button', { name: /unread notification/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('img', { name: /notification/i })).not.toBeInTheDocument();
  expect(badgeOf(dashboard)).toHaveTextContent('6');
  expect(badgeOf(dashboard)).toHaveClass('rounded-full', 'bg-primary', 'text-primary-foreground');
  // The active underline is unchanged and the badge cannot steal the click.
  expect(dashboard).toHaveClass('border-b-2', 'border-area-dashboard');
  expect(badgeOf(dashboard)).toHaveClass('pointer-events-none', 'absolute');
  // Other destinations stay plain.
  expect(screen.getByRole('link', { name: 'Projects' })).toBeInTheDocument();
  expect(badgeOf(screen.getByRole('link', { name: 'Projects' }))).toBeNull();
  expect(badgeOf(screen.getByRole('link', { name: 'Tasks' }))).toBeNull();
});

it('shows the same count on the mobile sheet Dashboard item', async () => {
  mount({ unreadCount: 6 });
  expect(
    await screen.findByRole('link', { name: 'Dashboard, 6 unread notifications' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
  const sheet = await screen.findByRole('dialog');
  const dashboard = within(sheet).getByRole('link', {
    name: 'Dashboard, 6 unread notifications',
  });
  expect(badgeOf(dashboard)).toHaveTextContent('6');
  expect(within(sheet).getByRole('link', { name: 'Projects' })).toBeInTheDocument();
  fireEvent.click(dashboard);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Location')).toHaveTextContent('/');
});

it.each([0, 1, 99, 100, 1000])(
  'renders the exact count %i and caps only the badge',
  async (count) => {
    mount({ unreadCount: count });
    const dashboard =
      count === 0
        ? await screen.findByRole('link', { name: 'Dashboard' })
        : await screen.findByRole('link', {
            name: `Dashboard, ${count} unread notification${count === 1 ? '' : 's'}`,
          });
    if (count === 0) expect(badgeOf(dashboard)).toBeNull();
    else expect(badgeOf(dashboard)).toHaveTextContent(count > 99 ? '99+' : String(count));
  },
);

it('uses the server unread count, not the length of the page it received', async () => {
  mount({ unreadCount: 66, items: [] });
  expect(
    await screen.findByRole('link', { name: 'Dashboard, 66 unread notifications' }),
  ).toBeInTheDocument();
});

it('keeps the calendar due-soon count untouched while showing the notification count', async () => {
  mount({ unreadCount: 2, tasks: [dueTask] });
  expect(
    await screen.findByRole('link', { name: 'Dashboard, 2 unread notifications' }),
  ).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: '1 due soon' })).toHaveAttribute('href', '/tasks');
});

it('does not mark anything read when navigating to Dashboard, even through the badge', async () => {
  const { calls } = mount({ unreadCount: 3, items: [notification(1)] }, '/projects');
  const badge = badgeOf(
    await screen.findByRole('link', { name: 'Dashboard, 3 unread notifications' }),
  );
  fireEvent.click(badge!);
  expect(screen.getByLabelText('Location')).toHaveTextContent('/');
  expect(await screen.findByTestId('dashboard-route')).toBeInTheDocument();
  expect(calls.filter(({ method }) => method !== 'GET')).toEqual([]);
});

it('updates the shared count after the existing read and delete invalidations', async () => {
  mount({ unreadCount: 2, items: [notification(1), notification(2)] });
  expect(
    await screen.findByRole('link', { name: 'Dashboard, 2 unread notifications' }),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'delete notification' }));
  expect(
    await screen.findByRole('link', { name: 'Dashboard, 1 unread notification' }),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'mark all read' }));
  await waitFor(() => expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument());
  expect(screen.queryByRole('link', { name: /Dashboard, / })).not.toBeInTheDocument();
});

it('never shows a badge for an unknown count and hides a stale one after a failed refetch', async () => {
  const { client, state } = mount({ unreadCount: 4 });
  expect(
    await screen.findByRole('link', { name: 'Dashboard, 4 unread notifications' }),
  ).toBeInTheDocument();

  state.notificationsStatus = 500;
  await act(() => client.invalidateQueries({ queryKey: ['notifications'] }));
  await waitFor(() => expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument());
  expect(screen.queryByRole('link', { name: /unread notification/ })).not.toBeInTheDocument();
});

it('renders the nav without a count when the first notification request fails', async () => {
  mount({ unreadCount: 0, notificationsStatus: 500 });
  const dashboard = await screen.findByRole('link', { name: 'Dashboard' });
  expect(badgeOf(dashboard)).toBeNull();
  expect(screen.getByRole('link', { name: 'Projects' })).toBeInTheDocument();
});
