import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Notification, ProjectDetail, Task } from 'shared';
import '@/i18n';
import { NotificationBell } from '@/features/notifications/notification-bell';
import { DashboardPage } from './dashboard-page';
import { uid } from '@/test/http';

vi.mock('@/features/tasks/new-task-bar', () => ({ NewTaskBar: () => null }));

const person = { id: uid(1), name: 'Writer', email: 'writer@example.com', avatarUrl: null };

function task(n: number, projectId: string, over: Partial<Task> = {}): Task {
  return {
    id: uid(1000 + n),
    projectId,
    projectName: `Project ${projectId.slice(-3)}`,
    title: `Task ${n}`,
    description: null,
    status: 'todo',
    assignee: person,
    dueDate: n % 3 === 0 ? '2026-11-20' : null,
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
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

function projectDetail(id: string, cover: ProjectDetail['cover'] = null): ProjectDetail {
  return {
    id,
    name: `Project ${id.slice(-3)}`,
    description: null,
    status: 'active',
    cover,
    parent: null,
    todoCount: 0,
    childCount: 0,
    myLevel: 'read',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

// A task mention: the only default type with content (its task description) to expand to.
const notification = (n: number): Notification => ({
  id: uid(500 + n),
  type: 'task_mentioned',
  resourceType: 'task',
  resourceId: uid(900 + n),
  projectId: uid(800 + n),
  actor: person,
  context: { projectName: `Shared ${n}`, taskTitle: `Mentioned ${n}`, projectLevel: 'read' },
  payload: null,
  readAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
});

const heading = (name: RegExp | string) => screen.getByRole('heading', { name });

let releaseDelete!: () => void;

type Api = {
  /** Rows returned by the latest page; by-ID lookups search `notifications`. */
  page?: Notification[];
  notifications?: Notification[];
  unreadCount?: number;
  tasks?: Task[];
  /** Per-ID status for GET /notifications/:id, overriding the found/404 default. */
  single?: Record<string, number>;
  deleteStatus?: number;
  readStatus?: number;
  deleteGate?: Promise<void>;
  notificationsStatus?: number;
  tasksStatus?: number;
  singleGate?: Promise<void>;
  covers?: Record<string, ProjectDetail['cover'] | 'error'>;
};

function stubApi(api: Api) {
  const calls: string[] = [];
  /** Every request with its method, for asserting that browsing writes nothing. */
  const requests: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    calls.push(url.pathname + url.search);
    requests.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.pathname === '/api/notifications') {
      if (api.notificationsStatus && api.notificationsStatus !== 200)
        return json({ error: { code: 'INTERNAL_ERROR' } }, api.notificationsStatus);
      const page = api.page ?? api.notifications ?? [];
      const all = api.notifications ?? page;
      const unread = all.filter((n) => !n.readAt).length;
      return json({ items: page, unreadCount: api.unreadCount ?? unread });
    }
    const read = /^\/api\/notifications\/([^/]+)\/read$/.exec(url.pathname);
    if (read && init?.method === 'POST') {
      if (api.readStatus && api.readStatus !== 200)
        return json({ error: { code: 'INTERNAL_ERROR' } }, api.readStatus);
      const target = (api.notifications ?? []).find((n) => n.id === read[1]);
      if (!target) return json({ error: { code: 'NOT_FOUND' } }, 404);
      target.readAt = target.readAt ?? new Date().toISOString();
      return json({ unreadCount: (api.notifications ?? []).filter((n) => !n.readAt).length });
    }
    const single = /^\/api\/notifications\/([^/]+)$/.exec(url.pathname);
    if (single && init?.method === 'DELETE') {
      if (api.deleteGate) await api.deleteGate;
      if (api.deleteStatus && api.deleteStatus !== 200)
        return json({ error: { code: 'INTERNAL_ERROR' } }, api.deleteStatus);
      const index = (api.notifications ?? []).findIndex((n) => n.id === single[1]);
      if (index < 0) return json({ error: { code: 'NOT_FOUND' } }, 404);
      api.notifications!.splice(index, 1);
      api.page = (api.page ?? []).filter((n) => n.id !== single[1]);
      return json({ unreadCount: (api.notifications ?? []).filter((n) => !n.readAt).length });
    }
    if (single) {
      if (api.singleGate) await api.singleGate;
      const found = (api.notifications ?? []).find((n) => n.id === single[1]);
      const status = api.single?.[single[1]!] ?? (found ? 200 : 404);
      if (status !== 200)
        return json({ error: { code: status === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR' } }, status);
      return found ? json(found) : json({ error: { code: 'NOT_FOUND' } }, 404);
    }
    const detail = /^\/api\/tasks\/([^/]+)(?:\/(schedule|notes|assets))?$/.exec(url.pathname);
    if (detail && (init?.method ?? 'GET') === 'GET') {
      const found =
        (api.tasks ?? []).find((candidate) => candidate.id === detail[1]) ??
        // Task behind a default notification (resource ids 901..): readable, with a description.
        (/^0{8}-0{4}-4000-8000-0{9}9\d\d$/.test(detail[1]!)
          ? task(0, uid(800), { id: detail[1]!, description: 'Mentioned description' })
          : undefined);
      if (!found) return json({ error: { code: 'NOT_FOUND' } }, 404);
      if (!detail[2]) return json(found);
      if (detail[2] === 'schedule')
        return json({
          effortMinutes: 0,
          criticalPathMinutes: 0,
          unestimated: 0,
          ignoredOwn: 0,
          effectiveDue: found.dueDate,
          limitedBy: null,
          latestStart: null,
        });
      return json({ items: [] });
    }
    if (url.pathname === '/api/tasks') {
      if (api.tasksStatus && api.tasksStatus !== 200)
        return json({ error: { code: 'INTERNAL_ERROR' } }, api.tasksStatus);
      return json({ items: api.tasks ?? [] });
    }
    if (/^\/api\/projects\/[^/]+\/tasks\/assignees$/.test(url.pathname))
      return json({ items: [person] });
    const cover = /^\/api\/projects\/([^/]+)$/.exec(url.pathname);
    if (cover) {
      const value = api.covers?.[cover[1]!];
      if (value === 'error') return json({ error: { code: 'FORBIDDEN' } }, 403);
      return json(projectDetail(cover[1]!, value ?? null));
    }
    return json({ error: { code: 'NOT_FOUND' } }, 404);
  });
  vi.stubGlobal('fetch', fetcher);
  return { fetcher, calls, requests };
}

/** `staleTime` 0 revalidates on every mount; the app itself keeps data fresh for a minute. */
function mount(ui: ReactNode, staleTime = 0) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  const view = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return { ...view, client };
}

function Location() {
  return <output data-testid="location">{useLocation().search}</output>;
}

const dashboard = (path = '/') => (
  <MemoryRouter initialEntries={[path]}>
    <DashboardPage />
    <Location />
  </MemoryRouter>
);

beforeEach(() => {
  // Fixed local day: Wed 18 Nov 2026, in the week of 16 Nov.
  vi.setSystemTime(new Date(2026, 10, 18, 10, 0));
  for (const key of ['scrollIntoView', 'hasPointerCapture', 'setPointerCapture'])
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      value: key === 'hasPointerCapture' ? () => false : vi.fn(),
    });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('requests assigned todo tasks once and renders every returned row in order', async () => {
  const tasks = Array.from({ length: 55 }, (_, i) =>
    task(i, uid(300 + (i % 3)), { status: 'todo', dueDate: '2026-11-18' }),
  );
  const { calls } = stubApi({ tasks });
  mount(dashboard());
  await screen.findByRole('button', { name: 'Task 0' });
  const taskCalls = calls.filter((call) => call.startsWith('/api/tasks'));
  expect(taskCalls).toHaveLength(1);
  const request = new URL(taskCalls[0]!, 'http://localhost').searchParams;
  expect(request.get('assignee')).toBe('me');
  expect(request.get('statuses')).toBe('todo,doing,blocked');
  const titles = screen
    .getAllByRole('button', { name: /^Task \d+$/ })
    .map((button) => button.textContent);
  expect(titles).toEqual(Array.from({ length: 55 }, (_, i) => `Task ${i}`));
});

it('shows calendar due dates or the undated state and opens the task editor from its row', async () => {
  stubApi({
    tasks: [
      task(1, uid(301)),
      task(2, uid(302), { dueDate: '2026-11-20' }),
      task(3, uid(303), { dueDate: '2026-11-20' }),
    ],
  });
  mount(dashboard());
  const dated = await screen.findByRole('button', { name: 'Task 2' });
  expect(screen.getAllByText(/^Nov 20, 2026/, { selector: 'span' })).toHaveLength(2);
  expect(screen.getByText('No due date', { selector: 'span' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Task 2' })).toBeNull();
  fireEvent.click(dated);
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  // Opening the editor only adds the task to the search; the path never changes.
  expect(screen.getByTestId('location')).toHaveTextContent(/^\?task=[0-9a-f-]{36}$/);
});

// 51 writable sortable rows take about 3.5 s alone in jsdom, more under the full suite's load.
it(
  'fetches covers for every displayed project ID, deduplicated, and keeps failing tasks',
  { timeout: 15_000 },
  async () => {
    const repeated = uid(301);
    const other = uid(302);
    const tasks = [
      ...Array.from({ length: 50 }, (_, i) =>
        task(i, i < 49 ? repeated : other, { canWrite: true }),
      ),
      task(60, uid(303)), // past the former client cap: now displayed like every other row
    ];
    const { calls } = stubApi({
      tasks,
      covers: { [repeated]: { linkId: uid(4), assetId: uid(5) }, [other]: 'error' },
    });
    mount(dashboard());
    // 51 rows with a status selector each render slowly in jsdom.
    await screen.findAllByRole('img', { name: 'Cover of Project 301' }, { timeout: 5000 });
    await waitFor(() =>
      expect(new Set(calls.filter((call) => call.startsWith('/api/projects/')))).toEqual(
        new Set([
          `/api/projects/${repeated}`,
          `/api/projects/${other}`,
          `/api/projects/${uid(303)}`,
        ]),
      ),
    );
    expect(calls.filter((call) => call.startsWith('/api/projects/'))).toHaveLength(3);
    // The failed project keeps its task and renders the neutral frame, never a stale image.
    expect(screen.getByRole('button', { name: 'Task 49' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Task 60' })).toBeInTheDocument();
  },
);

it('shares one unfiltered notification page with the bell and keeps the same visible order', async () => {
  const now = new Date('2026-02-01T12:00:00.000Z').getTime();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const items = [
    { ...notification(1), createdAt: ago(30) },
    ...Array.from({ length: 12 }, (_, i) => ({
      ...notification(i + 2),
      createdAt: ago(1 + i / 100),
      readAt: ago(0),
    })),
    { ...notification(20), createdAt: ago(9), readAt: ago(0) },
  ];
  stubApi({ notifications: items, unreadCount: 66 });
  mount(
    <MemoryRouter>
      <DashboardPage />
      <NotificationBell />
    </MemoryRouter>,
  );
  const trigger = await screen.findByRole('button', { name: '66 unread notifications' });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const bell = await screen.findAllByRole('menuitem', { name: /mentioned/ });
  await waitFor(() =>
    expect(document.querySelectorAll('button[aria-label^="Preview "]')).toHaveLength(11),
  );
  // The open menu marks the page inert for assistive technology, so read the rows from the DOM.
  const rows = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label^="Preview "]')];
  expect(rows).toHaveLength(11);
  expect(bell).toHaveLength(11);
  const labels = rows.map((row) => row.getAttribute('aria-label')!.replace(/^Preview /, ''));
  bell.forEach((item, index) => {
    expect(item.textContent?.startsWith(labels[index]!)).toBe(true);
  });
});

it('resolves an older push notification as one extra row and reads only it', async () => {
  const listed = notification(1);
  const older = notification(9);
  const { calls } = stubApi({
    page: [listed],
    notifications: [listed, older],
    unreadCount: 1,
    tasks: [],
  });
  mount(dashboard(`/?notification=${older.id}`));
  expect(await screen.findByText('Opened notification')).toBeInTheDocument();
  // One authorization lookup for the resolved ID, revalidated by the read invalidation.
  await waitFor(() =>
    expect(
      calls.filter((call) => call === `/api/notifications/${older.id}`).length,
    ).toBeGreaterThanOrEqual(1),
  );
  expect(screen.getAllByRole('button', { name: /^Preview / })).toHaveLength(2);
  const standalone = screen.getAllByRole('button', { name: /^Preview / })[1]!.closest('li')!;
  const detail = within(standalone).getByRole('region', { name: 'Selected notification' });
  expect(detail).toBeInTheDocument();
  await waitFor(() =>
    expect(calls.filter((call) => call.endsWith('/read'))).toEqual([
      `/api/notifications/${older.id}/read`,
    ]),
  );
  // The row on the page keeps its unread state: opening one notification reads only that one.
  expect(listed.readAt).toBeNull();
});

it('revalidates a selected row that leaves the page and shows one authorized row', async () => {
  const selected = notification(1);
  const other = notification(2);
  const api: Api = {
    page: [selected, other],
    notifications: [selected, other],
    unreadCount: 2,
    tasks: [],
  };
  const { calls } = stubApi(api);
  const { client } = mount(dashboard());
  const [first] = await screen.findAllByRole('button', { name: /^Preview / });
  fireEvent.click(first!);
  // The visible row is authoritative; no by-ID lookup is sent while it is still listed.
  expect(calls.filter((call) => call === `/api/notifications/${selected.id}`)).toHaveLength(0);
  api.page = [other];
  await client.refetchQueries({ queryKey: ['notifications'], exact: true });
  expect(await screen.findByText('Opened notification')).toBeInTheDocument();
  expect(calls.filter((call) => call === `/api/notifications/${selected.id}`)).toHaveLength(1);
  const rows = document.querySelectorAll('button[aria-label^="Preview "]');
  expect(rows).toHaveLength(2);
  expect(screen.getAllByRole('region', { name: 'Selected notification' })).toHaveLength(1);
  expect(calls.filter((call) => call.endsWith('/read'))).toEqual([
    `/api/notifications/${selected.id}/read`,
  ]);
});

it('drops an out-of-page selection when its authorized lookup returns 404', async () => {
  const selected = notification(1);
  const other = notification(2);
  const api: Api = {
    page: [selected, other],
    notifications: [selected, other],
    unreadCount: 2,
    tasks: [],
  };
  const { calls } = stubApi(api);
  const { client } = mount(dashboard());
  const [first] = await screen.findAllByRole('button', { name: /^Preview / });
  fireEvent.click(first!);
  api.page = [other];
  api.single = { [selected.id]: 404 };
  await client.refetchQueries({ queryKey: ['notifications'], exact: true });
  expect(await screen.findByText('This notification is no longer available.')).toBeInTheDocument();
  expect(screen.queryByText('Opened notification')).toBeNull();
  expect(screen.queryByText('Mentioned 1', { selector: 'strong' })).toBeNull();
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
  expect(calls.filter((call) => call === `/api/notifications/${selected.id}`)).toHaveLength(1);
  // Opening the row read it; the failed reauthorization adds nothing.
  expect(calls.filter((call) => call.endsWith('/read'))).toEqual([
    `/api/notifications/${selected.id}/read`,
  ]);
});

it.each([
  [404, 'This notification is no longer available.'],
  [500, 'The request failed. Try again.'],
] as const)(
  'hides a previously successful deep link after a refetch with %i',
  async (status, message) => {
    const resolved = notification(9);
    const api: Api = { page: [], notifications: [resolved], unreadCount: 1, tasks: [] };
    stubApi(api);
    const { client } = mount(dashboard(`/?notification=${resolved.id}`));
    const region = await screen.findByRole('region', { name: 'Selected notification' });
    expect(within(region).queryByText(/Writer mentioned you in Mentioned 9/)).toBeNull();
    expect(screen.getByText('Mentioned 9', { selector: 'strong' })).toBeInTheDocument();
    api.single = { [resolved.id]: status };
    await client.refetchQueries({ queryKey: ['notifications', 'item', resolved.id], exact: true });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('Opened notification')).toBeNull();
    expect(screen.queryByText('Mentioned 9', { selector: 'strong' })).toBeNull();
    expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
  },
);

it('hides cached assigned rows when the task refetch fails', async () => {
  const api: Api = { tasks: [task(1, uid(301))], covers: {} };
  stubApi(api);
  const { client } = mount(dashboard());
  expect(await screen.findByRole('button', { name: 'Task 1' })).toBeInTheDocument();
  api.tasksStatus = 500;
  await client.refetchQueries({ queryKey: ['tasks'], exact: false });
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Task 1' })).toBeNull();
  expect(screen.queryByText('Task 1')).toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByText('No tasks assigned to you.')).toBeNull();
});

it('revalidates again when the same row leaves the page a second time', async () => {
  const selected = notification(1);
  const other = notification(2);
  const api: Api = {
    page: [selected, other],
    notifications: [selected, other],
    unreadCount: 2,
    tasks: [],
  };
  const { calls } = stubApi(api);
  const { client } = mount(dashboard());
  const [first] = await screen.findAllByRole('button', { name: /^Preview / });
  fireEvent.click(first!);
  // The visible row is authoritative; no by-ID lookup is sent while it is still listed.
  expect(calls.filter((call) => call === `/api/notifications/${selected.id}`)).toHaveLength(0);
  api.page = [other];
  await client.refetchQueries({ queryKey: ['notifications'], exact: true });
  expect(await screen.findByText('Opened notification')).toBeInTheDocument();
  api.page = [selected, other];
  await client.refetchQueries({ queryKey: ['notifications'], exact: true });
  await waitFor(() => expect(screen.queryByText('Opened notification')).toBeNull());
  api.page = [other];
  api.single = { [selected.id]: 404 };
  await client.refetchQueries({ queryKey: ['notifications'], exact: true });
  expect(await screen.findByText('This notification is no longer available.')).toBeInTheDocument();
  expect(screen.queryByText('Mentioned 1', { selector: 'strong' })).toBeNull();
  expect(calls.filter((call) => call === `/api/notifications/${selected.id}`)).toHaveLength(2);
});

it('hides an old successful ID lookup while a new authorization request is pending', async () => {
  const selected = notification(1);
  const other = notification(2);
  const api: Api = { page: [selected, other], notifications: [selected, other], tasks: [] };
  const { calls } = stubApi(api);
  const { client } = mount(dashboard());
  fireEvent.click((await screen.findAllByRole('button', { name: /^Preview / }))[0]!);
  api.page = [other];
  await client.refetchQueries({ queryKey: ['notifications'], exact: true });
  expect(await screen.findByText('Opened notification')).toBeInTheDocument();
  api.page = [selected, other];
  await client.refetchQueries({ queryKey: ['notifications'], exact: true });
  await waitFor(() => expect(screen.queryByText('Opened notification')).toBeNull());
  let release!: () => void;
  api.singleGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  api.page = [other];
  api.single = { [selected.id]: 404 };
  await client.refetchQueries({ queryKey: ['notifications'], exact: true });
  try {
    await waitFor(() =>
      expect(calls.filter((call) => call === `/api/notifications/${selected.id}`)).toHaveLength(2),
    );
    expect(screen.queryByText('Opened notification')).toBeNull();
    expect(screen.queryByText('Mentioned 1', { selector: 'strong' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Selected notification' })).toBeNull();
  } finally {
    release();
  }
  expect(await screen.findByText('This notification is no longer available.')).toBeInTheDocument();
});

it('hides cached notification rows when the list refetch fails', async () => {
  const api: Api = { page: [notification(1)], unreadCount: 1, tasks: [] };
  stubApi(api);
  const { client } = mount(dashboard());
  expect(await screen.findByRole('button', { name: /^Preview / })).toBeInTheDocument();
  api.notificationsStatus = 500;
  await client.refetchQueries({ queryKey: ['notifications'], exact: true });
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Preview / })).toBeNull();
  expect(screen.queryByText('Mentioned 1', { selector: 'strong' })).toBeNull();
  expect(screen.queryByText('No notifications.')).toBeNull();
});

it('closes a resolved push deep link for good and keeps the other params', async () => {
  const resolved = notification(9);
  const api: Api = { page: [], notifications: [resolved], unreadCount: 1, tasks: [] };
  const { calls } = stubApi(api);
  mount(dashboard(`/?notification=${resolved.id}&keep=1`));
  expect(await screen.findByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByText('Opened notification')).toBeNull();
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
  expect(screen.queryByText('This notification is no longer available.')).toBeNull();
  await waitFor(() =>
    expect(
      new URLSearchParams(screen.getByTestId('location').textContent ?? '').get('notification'),
    ).toBeNull(),
  );
  const search = new URLSearchParams(screen.getByTestId('location').textContent ?? '');
  expect(search.get('keep')).toBe('1');
  expect(calls.filter((call) => call.endsWith('/read'))).toEqual([
    `/api/notifications/${resolved.id}/read`,
  ]);
  // The read invalidation revalidates the resolved item; the closed link is not reopened.
  expect(
    calls.filter((call) => call === `/api/notifications/${resolved.id}`).length,
  ).toBeGreaterThanOrEqual(1);
});

it('deletes only the selected notification through the API and updates the shared list', async () => {
  const selected = notification(1);
  const kept = notification(2);
  const api: Api = { page: [selected, kept], notifications: [selected, kept], tasks: [] };
  const { calls } = stubApi(api);
  mount(dashboard());
  const rows = await screen.findAllByRole('button', { name: /^Preview / });
  fireEvent.click(rows[0]!);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete notification' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  await waitFor(() =>
    expect(calls.some((call) => call === `/api/notifications/${selected.id}`)).toBe(true),
  );
  await waitFor(() =>
    expect(document.querySelectorAll('button[aria-label^="Preview "]')).toHaveLength(1),
  );
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(api.notifications).toEqual([kept]);
  expect(screen.queryByText('Mentioned 1', { selector: 'strong' })).toBeNull();
  expect(screen.getByText('Mentioned 2', { selector: 'strong' })).toBeInTheDocument();
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
  expect(calls.filter((call) => call.endsWith('/read'))).toHaveLength(1);
  // Only the selected task mention is fetched (its description), never the other row's task.
  expect(
    calls
      .filter((call) => call.startsWith('/api/tasks/'))
      .every((call) => call.startsWith(`/api/tasks/${selected.resourceId}`)),
  ).toBe(true);
  const deletes = calls.filter((call) => call === `/api/notifications/${selected.id}`);
  expect(deletes).toHaveLength(1);
});

it('keeps the notification and reports a failed delete', async () => {
  const selected = notification(1);
  const api: Api = { page: [selected], notifications: [selected], tasks: [], deleteStatus: 500 };
  stubApi(api);
  mount(dashboard());
  fireEvent.click((await screen.findAllByRole('button', { name: /^Preview / }))[0]!);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete notification' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(document.querySelectorAll('button[aria-label^="Preview "]')).toHaveLength(1);
  expect(api.notifications).toEqual([selected]);
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(1);
});

it('deletes a resolved push notification and clears its URL parameter', async () => {
  const resolved = notification(9);
  const api: Api = { page: [], notifications: [resolved], tasks: [] };
  const { calls } = stubApi(api);
  mount(dashboard(`/?notification=${resolved.id}&keep=1`));
  expect(await screen.findByText('Opened notification')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Delete notification' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  await waitFor(() => expect(screen.queryByText('Opened notification')).toBeNull());
  await waitFor(() =>
    expect(
      new URLSearchParams(screen.getByTestId('location').textContent ?? '').get('notification'),
    ).toBeNull(),
  );
  const search = new URLSearchParams(screen.getByTestId('location').textContent ?? '');
  expect(search.get('keep')).toBe('1');
  expect(
    calls.filter((call) => call === `/api/notifications/${resolved.id}`).length,
  ).toBeGreaterThanOrEqual(2);
});

it('sends one DELETE request when the trash is clicked repeatedly while pending', async () => {
  const selected = notification(1);
  const api: Api = {
    page: [selected],
    notifications: [selected],
    tasks: [],
    deleteGate: new Promise<void>((resolve) => {
      releaseDelete = resolve;
    }),
  };
  const { calls } = stubApi(api);
  mount(dashboard());
  const rows = await screen.findAllByRole('button', { name: /^Preview / });
  fireEvent.click(rows[0]!);
  const remove = await screen.findByRole('button', { name: 'Delete notification' });
  fireEvent.click(remove);
  fireEvent.click(remove);
  try {
    await waitFor(() =>
      expect(calls.filter((call) => call === `/api/notifications/${selected.id}`)).toHaveLength(1),
    );
    expect(remove).toBeDisabled();
  } finally {
    releaseDelete();
  }
  await waitFor(() =>
    expect(screen.queryAllByRole('button', { name: /^Preview / })).toHaveLength(0),
  );
  expect(calls.filter((call) => call === `/api/notifications/${selected.id}`)).toHaveLength(1);
});

it('reads an opened notification once and refreshes the shared unread count', async () => {
  const first = notification(1);
  const second = notification(2);
  const api: Api = { notifications: [first, second], tasks: [] };
  const { calls } = stubApi(api);
  mount(
    <MemoryRouter>
      <DashboardPage />
      <NotificationBell />
    </MemoryRouter>,
  );
  const rows = await screen.findAllByRole('button', { name: /^Preview / });
  expect(screen.getByText('2 unread notifications')).toBeInTheDocument();
  // Listing, hovering and focusing the rows read nothing.
  fireEvent.mouseOver(rows[0]!.closest('li')!);
  fireEvent.focus(rows[0]!);
  expect(calls.some((call) => call.endsWith('/read'))).toBe(false);
  fireEvent.click(rows[0]!);
  await waitFor(() =>
    expect(calls.filter((call) => call.endsWith('/read'))).toEqual([
      `/api/notifications/${first.id}/read`,
    ]),
  );
  // The shared invalidation updates the server count and the row marker, and keeps the detail.
  await waitFor(() => expect(screen.getByText('1 unread notification')).toBeInTheDocument());
  expect(screen.getByRole('button', { name: '1 unread notification' })).toBeInTheDocument();
  expect(screen.getAllByRole('img', { name: 'Unread notification' })).toHaveLength(1);
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  expect(calls.filter((call) => call.endsWith('/read'))).toHaveLength(1);
});

it('reports a failed automatic read, keeps the detail and retries only on request', async () => {
  const only = notification(1);
  const api: Api = { notifications: [only], tasks: [], readStatus: 500 };
  const { calls } = stubApi(api);
  mount(dashboard());
  fireEvent.click((await screen.findAllByRole('button', { name: /^Preview / }))[0]!);
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(calls.filter((call) => call.endsWith('/read'))).toHaveLength(1);
  // A failed read never unmounts the detail and never retries in the background.
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls.filter((call) => call.endsWith('/read'))).toHaveLength(1);
  // The manual control retries the failed notification, and success mutes the row.
  api.readStatus = 200;
  fireEvent.click(screen.getByRole('button', { name: /^Mark read: / }));
  await waitFor(() => expect(calls.filter((call) => call.endsWith('/read'))).toHaveLength(2));
  await waitFor(() => expect(screen.queryByRole('button', { name: /^Mark read: / })).toBeNull());
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
});

it('does not retry a failed deep-link read on background authorization refetch', async () => {
  const only = notification(1);
  const api: Api = { page: [], notifications: [only], tasks: [], readStatus: 500 };
  const { calls } = stubApi(api);
  const { client } = mount(dashboard(`/?notification=${only.id}`));
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(calls.filter((call) => call.endsWith('/read'))).toHaveLength(1);
  let release!: () => void;
  api.singleGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const refetch = client.refetchQueries({
    queryKey: ['notifications', 'item', only.id],
    exact: true,
  });
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: 'Selected notification' })).toBeNull(),
  );
  release();
  await refetch;
  await waitFor(() =>
    expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument(),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls.filter((call) => call.endsWith('/read'))).toHaveLength(1);
});

it('retries a failed read only when the notification is reopened', async () => {
  const only = notification(1);
  const api: Api = { notifications: [only], tasks: [], readStatus: 500 };
  const { calls } = stubApi(api);
  mount(dashboard());
  const reads = () => calls.filter((call) => call.endsWith('/read'));
  fireEvent.click((await screen.findAllByRole('button', { name: /^Preview / }))[0]!);
  await waitFor(() => expect(reads()).toHaveLength(1));
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('region', { name: 'Selected notification' })).toBeNull();
  expect(reads()).toHaveLength(1);
  api.readStatus = 200;
  fireEvent.click(screen.getAllByRole('button', { name: /^Preview / })[0]!);
  await waitFor(() => expect(reads()).toHaveLength(2));
  await waitFor(() => expect(screen.queryByRole('button', { name: /^Mark read: / })).toBeNull());
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
});

it('H1: week and day browsing sends no request; opening a task reads only that task and writes nothing', async () => {
  const tasks = [
    task(1, uid(301), { dueDate: '2026-11-20' }),
    task(2, uid(302), { dueDate: '2026-11-25' }),
  ];
  const { requests } = stubApi({ tasks });
  // The app's own client keeps queries fresh for a minute, so moving a row between groups (a
  // remount) is not a refetch of its cover.
  mount(dashboard(), 60_000);
  await screen.findByRole('button', { name: 'Task 1' });
  await waitFor(() => expect(requests.filter((r) => r.includes('/api/projects/'))).toHaveLength(2));
  const settled = requests.length;
  for (let i = 0; i < 5; i += 1) {
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
  }
  fireEvent.click(screen.getByRole('button', { name: 'This week' }));
  fireEvent.click(screen.getByRole('radio', { name: /^Friday, November 20, 2026/ }));
  fireEvent.click(screen.getByRole('radio', { name: /^Monday, November 16, 2026/ }));
  expect(requests.slice(settled)).toEqual([]);
  expect(requests.filter((r) => r.startsWith('GET /api/tasks?'))).toHaveLength(1);
  // Opening a row reads that one task through the existing hooks and never writes.
  fireEvent.click(screen.getByRole('button', { name: 'Task 1' }));
  await screen.findByRole('dialog');
  await waitFor(() => expect(requests).toContain(`GET /api/tasks/${uid(1001)}`));
  expect(requests.slice(settled).some((r) => r.includes(uid(1002)))).toBe(false);
  expect(requests.filter((r) => !r.startsWith('GET '))).toEqual([]);
});

it.each([0, 60_000])(
  'H4: navigating with stale cached project covers sends no request (staleTime %i)',
  async (staleTime) => {
    // Task 3 shares a project with task 1: covers are still fetched once per project.
    const tasks = [
      task(1, uid(301), { dueDate: '2026-11-20' }),
      task(2, uid(302), { dueDate: '2026-11-25' }),
      task(3, uid(301), { dueDate: '2026-12-09' }),
    ];
    const { requests } = stubApi({ tasks });
    mount(dashboard(), staleTime);
    await screen.findByRole('button', { name: 'Task 1' });
    await waitFor(() =>
      expect(requests.filter((r) => r.includes('/api/projects/'))).toHaveLength(2),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests.filter((r) => r.includes('/api/projects/')).sort()).toEqual([
      `GET /api/projects/${uid(301)}`,
      `GET /api/projects/${uid(302)}`,
    ]);
    const settled = requests.length;
    // Every cached project is now older than the client's stale time.
    vi.setSystemTime(new Date(Date.now() + 61_000));
    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
      fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
      fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
      fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'This week' }));
    fireEvent.click(screen.getByRole('radio', { name: /^Friday, November 20, 2026/ }));
    fireEvent.click(screen.getByRole('radio', { name: /^Monday, November 16, 2026/ }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests.slice(settled)).toEqual([]);
  },
);

// The editor lives outside the date groups, so regrouping never remounts it: with it open,
// navigation sends no request even over a stale cache.
it.each([0, 60_000])(
  'H6: navigating with the task editor open sends no request (staleTime %i)',
  async (staleTime) => {
    const open = task(1, uid(301), { dueDate: '2026-11-20' });
    const other = task(2, uid(302), { dueDate: '2026-11-25' });
    const { requests } = stubApi({ tasks: [open, other] });
    const { client } = mount(dashboard(), staleTime);
    const idle = () => waitFor(() => expect(client.isFetching()).toBe(0));
    await screen.findByRole('button', { name: 'Task 1' });
    await idle();
    fireEvent.click(screen.getByRole('button', { name: 'Task 1' }));
    await screen.findByRole('dialog');
    await idle();
    const location = screen.getByTestId('location').textContent;
    vi.setSystemTime(new Date(Date.now() + 61_000));
    const from = requests.length;
    // The modal hides the page from the accessibility tree; the controls still work.
    fireEvent.click(screen.getByRole('button', { name: 'Next week', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous week', hidden: true }));
    await idle();
    expect(requests.slice(from)).toEqual([]);
    expect(requests.filter((r) => !r.startsWith('GET '))).toEqual([]);
    expect(screen.getByTestId('location').textContent).toBe(location);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  },
);

it('H5: an invalidated project refetches once, also for rows moved by navigation', async () => {
  const tasks = [
    task(1, uid(301), { dueDate: '2026-11-20' }),
    task(3, uid(301), { dueDate: '2026-12-09' }),
  ];
  const { requests } = stubApi({ tasks });
  const { client } = mount(dashboard(), 60_000);
  await screen.findByRole('button', { name: 'Task 1' });
  await waitFor(() => expect(requests.filter((r) => r.includes('/api/projects/'))).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
  const settled = requests.length;
  await client.invalidateQueries({ queryKey: ['project', uid(301)] });
  expect(requests.slice(settled)).toEqual([`GET /api/projects/${uid(301)}`]);
});

it('H2: marking a notification read refetches the tasks and keeps the week', async () => {
  const tasks = [task(1, uid(301), { dueDate: '2026-11-25' })];
  const opened: Notification = {
    ...notification(1),
    type: 'task_assigned',
    resourceType: 'task',
    resourceId: tasks[0]!.id,
    projectId: uid(301),
    context: { projectName: 'P', taskTitle: 'Task 1', projectLevel: 'read' },
    payload: null,
  };
  const { calls } = stubApi({ tasks, notifications: [opened] });
  mount(dashboard());
  await screen.findAllByRole('button', { name: 'Task 1' });
  fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
  const lists = () => calls.filter((call) => call.startsWith('/api/tasks?')).length;
  const before = lists();
  fireEvent.click(await screen.findByRole('button', { name: /^Preview / }));
  await waitFor(() => expect(calls.filter((call) => call.endsWith('/read'))).toHaveLength(1));
  await waitFor(() => expect(lists()).toBeGreaterThan(before));
  expect(heading(/^Schedule · week of Nov 23, 2026/)).toBeInTheDocument();
});

it('H3: a 200-row response shows the truncation banner and 150 rows do not', async () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => task(i, uid(301), { dueDate: '2026-11-18' }));
  stubApi({ tasks: rows(200) });
  mount(dashboard());
  expect(
    await screen.findByText(
      'Only your first 200 open tasks by due date are loaded; tasks due on or after Nov 18, 2026 may be missing.',
    ),
  ).toBeInTheDocument();
  cleanup();
  vi.unstubAllGlobals();
  stubApi({ tasks: rows(150) });
  mount(dashboard());
  await screen.findByRole('button', { name: 'Task 0' });
  expect(screen.queryByText(/Only your first/)).toBeNull();
});
