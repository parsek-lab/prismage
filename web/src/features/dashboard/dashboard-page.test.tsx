import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Notification, Task } from 'shared';
import '@/i18n';
import {
  useDeleteNotification,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
} from '@/features/notifications/use-notifications';
import { useNotification } from '@/features/notifications/use-notification';
import { ApiClientError } from '@/lib/api';
import { useNote, useNotes } from '@/features/notes/use-notes';
import {
  useAssigneeDirectory,
  useProjectTasks,
  useTask,
  useTaskAssets,
  useUpdateTask,
  useMoveTask,
} from '@/features/tasks/use-tasks';
import { useProjectsById } from '@/features/projects/use-projects';
import { formatDateAge } from '@/lib/age';
import { DashboardPage } from './dashboard-page';
import { uid } from '@/test/http';

vi.mock('@/features/tasks/use-tasks', () => ({
  useTask: vi.fn(),
  useProjectTasks: vi.fn(),
  useMoveTask: vi.fn(),
  useUpdateTask: vi.fn(),
  // The confirmation hook also owns task creation; the dashboard never creates through it.
  useCreateTask: () => ({ isPending: false, error: null, reset: () => {}, mutate: vi.fn() }),
  useAssigneeDirectory: vi.fn(),
  useTaskAssets: vi.fn(),
}));
vi.mock('@/features/notes/use-notes', () => ({ useNote: vi.fn(), useNotes: vi.fn() }));
vi.mock('@/lib/use-invalidate', () => ({ useInvalidate: () => vi.fn() }));
vi.mock('@/features/mentions/use-mentionable', () => ({
  useMentionable: () => ({ data: undefined }),
}));
vi.mock('@/features/auth/use-me', () => ({ useMe: () => ({ data: null }) }));
vi.mock('@/features/tasks/new-task-bar', () => ({
  NewTaskBar: () => <div data-testid="new-task-bar" />,
}));
vi.mock('@/features/projects/use-projects', () => ({ useProjectsById: vi.fn() }));
// The real editor is covered by the tasks feature; here only what the dashboard passes to it matters.
vi.mock('@/features/tasks/task-sheet', () => ({
  TaskSheet: ({
    id,
    close,
    highlightNoteId,
  }: {
    id: string | null;
    close: () => void;
    highlightNoteId?: string;
  }) =>
    id ? (
      <div role="dialog" data-task-id={id} data-note-id={highlightNoteId} onKeyDown={close} />
    ) : null,
}));
vi.mock('@/features/notifications/use-notification', () => ({ useNotification: vi.fn() }));
vi.mock('@/features/notifications/use-notifications', () => ({
  useNotifications: vi.fn(),
  useMarkNotificationRead: vi.fn(),
  useMarkAllNotificationsRead: vi.fn(),
  useDeleteNotification: vi.fn(),
}));

const query = (state: object) => ({ data: undefined, isPending: false, error: null, ...state });
const update = vi.fn();
const rank = vi.fn();
const markRead = vi.fn();
const markReadAsync = vi.fn();
/** A read request left open: a synchronous test asserts the request without settling it. */
const pendingRead = () => new Promise<never>(() => {});
const deleteNotification = vi.fn();
const resetDelete = vi.fn();

function task(over: Partial<Task> = {}): Task {
  return {
    id: uid(201),
    projectId: uid(301),
    projectName: 'Alpha',
    title: 'Fix export',
    status: 'todo',
    assignee: null,
    dueDate: '2026-11-14',
    durationMinutes: null,
    effort: { minutes: 0, unestimated: 1, ownIgnored: false },
    description: 'Task body',
    tags: ['billing'],
    parent: null,
    noteCount: 0,
    assetCount: 0,
    canWrite: true,
    teamOverride: false,
    teams: [],
    createdBy: { id: uid(1), name: 'Writer', email: 'w@example.com', avatarUrl: null },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

function taskMocks(t: Task | null, extra: { notes?: object[]; assets?: object[] } = {}) {
  vi.mocked(useTask).mockImplementation(((id: string | null) =>
    id && t ? query({ data: t }) : query({})) as unknown as typeof useTask);
  vi.mocked(useNotes).mockReturnValue(
    query({ data: { items: extra.notes ?? [] } }) as unknown as ReturnType<typeof useNotes>,
  );
  vi.mocked(useTaskAssets).mockReturnValue(
    query({ data: { items: extra.assets ?? [] } }) as unknown as ReturnType<typeof useTaskAssets>,
  );
}

function taskList(state: object) {
  vi.mocked(useProjectTasks).mockReturnValue(
    query(state) as unknown as ReturnType<typeof useProjectTasks>,
  );
}

// task_mentioned is the default: its description is the one task content a row can expand to.
const notification = (n: number, type: Notification['type'] = 'task_mentioned'): Notification =>
  ({
    id: uid(100 + n),
    type,
    resourceType: 'task',
    resourceId: uid(200 + n),
    projectId: uid(300 + n),
    actor: { id: uid(1), name: 'Writer', email: 'w@example.com', avatarUrl: null },
    context: { projectName: `P${n}`, taskTitle: `Task ${n}`, projectLevel: 'read' },
    payload: type === 'task_status_changed' ? { oldStatus: 'todo', newStatus: 'doing' } : {},
    readAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  }) as unknown as Notification;

function notifications(state: object) {
  vi.mocked(useNotifications).mockReturnValue(
    query(state) as unknown as ReturnType<typeof useNotifications>,
  );
}

const previewButtons = () => screen.queryAllByRole('button', { name: /^Preview / });

function mount() {
  return render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // Fixed local day: the agenda groups tasks around today (Wed 18 Nov 2026, week of 16 Nov).
  vi.setSystemTime(new Date(2026, 10, 18, 10, 0));
  taskMocks(null);
  taskList({ data: { items: [] } });
  notifications({ data: { items: [], unreadCount: 0 } });
  vi.mocked(useNotification).mockReturnValue(
    query({}) as unknown as ReturnType<typeof useNotification>,
  );
  vi.mocked(useNote).mockReturnValue(query({}) as unknown as ReturnType<typeof useNote>);
  vi.mocked(useProjectsById).mockImplementation(((ids: string[]) =>
    ids.map(() =>
      query({
        data: { id: uid(301), name: 'Project', cover: null },
      }),
    )) as unknown as typeof useProjectsById);
  vi.mocked(useMoveTask).mockReturnValue({
    mutate: rank,
    error: null,
  } as unknown as ReturnType<typeof useMoveTask>);
  vi.mocked(useUpdateTask).mockReturnValue({
    mutate: update,
    isPending: false,
    error: null,
  } as unknown as ReturnType<typeof useUpdateTask>);
  vi.mocked(useAssigneeDirectory).mockReturnValue(
    query({
      data: { items: [{ id: uid(9), name: 'Bea', email: 'b@example.com', avatarUrl: null }] },
    }) as unknown as ReturnType<typeof useAssigneeDirectory>,
  );
  markReadAsync.mockReset();
  markReadAsync.mockReturnValue(pendingRead());
  vi.mocked(useMarkNotificationRead).mockReturnValue({
    mutate: markRead,
    mutateAsync: markReadAsync,
    isPending: false,
    error: null,
  } as unknown as ReturnType<typeof useMarkNotificationRead>);
  vi.mocked(useMarkAllNotificationsRead).mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  } as unknown as ReturnType<typeof useMarkAllNotificationsRead>);
  deleteNotification.mockReset();
  resetDelete.mockReset();
  vi.mocked(useDeleteNotification).mockReturnValue({
    mutate: deleteNotification,
    reset: resetDelete,
    isPending: false,
    error: null,
  } as unknown as ReturnType<typeof useDeleteNotification>);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('asks the server for the caller todo tasks and renders every returned task', () => {
  const items = Array.from({ length: 60 }, (_, i) =>
    task({ id: uid(1000 + i), title: `T${i}`, dueDate: '2026-11-18' }),
  );
  taskList({ data: { items } });
  mount();
  expect(useProjectTasks).toHaveBeenCalledWith(undefined, 'me', false, {
    statuses: ['todo', 'doing', 'blocked'],
  });
  expect(screen.getByRole('heading', { name: 'Agenda' })).toBeInTheDocument();
  const titles = screen
    .getAllByRole('button', { name: /^T\d+$/ })
    .map((button) => button.textContent);
  // No client-side slice: all 60 rows are shown, in server order.
  expect(titles).toEqual(items.map((item) => item.title));
  expect(screen.queryByText(/tasks? assigned to you to do/)).not.toBeInTheDocument();
});

it('renders one row per task with cover, title button and calendar due date', () => {
  vi.mocked(useProjectsById).mockImplementation(((ids: string[]) =>
    ids.map(() =>
      query({
        data: {
          id: uid(301),
          name: 'Project',
          cover: { linkId: uid(3), assetId: uid(4) },
        },
      }),
    )) as unknown as typeof useProjectsById);
  const alpha = task({ dueDate: '2026-11-14' });
  const second = task({ id: uid(202), title: 'Second', dueDate: null });
  taskList({ data: { items: [alpha, second] } });
  mount();
  const first = screen.getByRole('button', { name: 'Fix export' }).closest('li')!;
  const last = screen.getByRole('button', { name: 'Second' }).closest('li')!;
  expect(within(first).getByRole('img', { name: 'Cover of Alpha' })).toHaveAttribute(
    'src',
    `/api/assets/${uid(4)}/download`,
  );
  // A writable task's date is the tasks list's picker, an undated one invites setting it.
  expect(within(first).getByRole('button', { name: 'Due date for Fix export' })).toHaveTextContent(
    formatDateAge('2026-11-14', 'en'),
  );
  // The title opens the task; the project thumbnail is the row's only link, to the project page.
  const thumbnail = within(first).getByRole('link');
  expect(thumbnail).toHaveAccessibleName('Open project Alpha');
  expect(thumbnail).toHaveAttribute('title', 'Alpha');
  expect(thumbnail).toHaveAttribute('href', `/projects/${alpha.projectId}`);
  expect(within(thumbnail).getByRole('img', { name: 'Cover of Alpha' })).toBeInTheDocument();
  expect(within(last).getByRole('button', { name: 'Due date for Second' })).toHaveTextContent(
    'Set due date',
  );
  expect(screen.getAllByRole('img', { name: 'Cover of Alpha' })).toHaveLength(2);
  expect(useProjectsById).toHaveBeenCalledWith([alpha.projectId]);
});

it('keeps a task visible with a neutral cover when its project fails or has no cover', () => {
  vi.mocked(useProjectsById).mockImplementation(((ids: string[]) =>
    ids.map((id) =>
      id === uid(301)
        ? query({
            data: { id, name: 'Alpha', cover: { linkId: uid(3), assetId: uid(4) } },
            error: new Error('revoked'),
          })
        : query({}),
    )) as unknown as typeof useProjectsById);
  taskList({ data: { items: [task(), task({ id: uid(202), title: 'No project' })] } });
  mount();
  expect(screen.getByRole('button', { name: 'Fix export' })).toBeInTheDocument();
  expect(screen.queryByRole('img', { name: 'Cover of Alpha' })).not.toBeInTheDocument();
  expect(document.querySelector(`img[src="/api/assets/${uid(4)}/download"]`)).toBeNull();
  expect(screen.getAllByRole('img', { name: 'No cover' })).toHaveLength(2);
});

it('wraps long task titles inside the row', () => {
  taskList({ data: { items: [task({ title: 'x'.repeat(200) })] } });
  mount();
  expect(screen.getByRole('button', { name: 'x'.repeat(200) })).toHaveClass(
    '[overflow-wrap:anywhere]',
  );
});

it('shares the bell notification query and lists its visible subset in server order', () => {
  const now = new Date('2026-02-01T12:00:00.000Z').getTime();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const mk = (n: number, readDays: number | null, ageDays: number): Notification => ({
    ...notification(n, 'project_shared'),
    createdAt: ago(ageDays),
    readAt: readDays === null ? null : ago(readDays),
  });
  const items = [
    mk(1, null, 40), // old unread stays
    ...Array.from({ length: 12 }, (_, i) => mk(i + 2, 0, 1 + i / 100)), // newest 12 read
    mk(20, 0, 8), // read, too old
  ];
  notifications({ data: { items, unreadCount: 77 } });
  mount();
  expect(useNotifications).toHaveBeenCalledWith();
  const labels = previewButtons().map((button) => button.getAttribute('aria-label'));
  expect(labels).toHaveLength(11);
  expect(labels[0]).toBe('Preview Writer shared P1 with you (current access: Read only)');
  expect(labels[1]).toBe('Preview Writer shared P2 with you (current access: Read only)');
  expect(labels[10]).toBe('Preview Writer shared P11 with you (current access: Read only)');
  // The counter is the authorized unread total, never the mixed visible row count.
  expect(screen.getByText('77 unread notifications')).toBeInTheDocument();
  expect(screen.queryByText(/Showing the latest/)).not.toBeInTheDocument();
});

it('keeps the type border, unread marker and read state for all six types', () => {
  const types: [Notification['type'], string][] = [
    ['task_assigned', 'border-l-blue-500'],
    ['project_shared', 'border-l-emerald-500'],
    ['note_mentioned', 'border-l-amber-500'],
    ['task_status_changed', 'border-l-violet-500'],
    ['task_mentioned', 'border-l-rose-500'],
    ['task_note_added', 'border-l-cyan-500'],
  ];
  const items = types.map(([type], i) => notification(i + 1, type));
  const readItem = {
    ...notification(9, 'task_assigned'),
    createdAt: new Date(Date.now() - 1000).toISOString(),
    readAt: new Date().toISOString(),
  };
  notifications({ data: { items: [...items, readItem], unreadCount: items.length } });
  mount();
  types.forEach(([, border], i) => {
    const row = previewButtons()[i]!.closest('li')!;
    expect(row).toHaveClass(border);
    expect(within(row).getByRole('img', { name: 'Unread notification' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: /^Mark read: / })).toBeInTheDocument();
  });
  const readRow = previewButtons()[6]!.closest('li')!;
  expect(within(readRow).queryByRole('img', { name: 'Unread notification' })).toBeNull();
  expect(within(readRow).queryByRole('button', { name: /^Mark read: / })).toBeNull();
  expect(
    within(readRow)
      .getByText('Task 9', { selector: 'strong' })
      .closest('span.text-muted-foreground'),
  ).not.toBeNull();
});

it('opens exactly one inline detail below the selected row and reads only that row', () => {
  taskMocks(task());
  notifications({
    data: { items: [notification(1), notification(2), notification(3)], unreadCount: 3 },
  });
  mount();
  const buttons = previewButtons();
  expect(buttons).toHaveLength(3);
  expect(buttons[1]).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(buttons[1]!);
  expect(buttons[1]).toHaveAttribute('aria-expanded', 'true');
  const row = buttons[1]!.closest('li')!;
  const detail = within(row).getByRole('region', { name: 'Selected notification' });
  expect(buttons[1]).toHaveAttribute('aria-controls', detail.id);
  expect(row.lastElementChild).toBe(detail);
  expect(within(row).getByRole('heading', { name: 'Selected notification' })).toHaveClass(
    'sr-only',
  );
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(1);
  expect(screen.queryByRole('heading', { level: 2, name: 'Selected notification' })).toBeNull();
  expect(useTask).toHaveBeenCalledWith(uid(202));
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(uid(102));

  fireEvent.click(previewButtons()[2]!);
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(1);
  expect(
    within(previewButtons()[2]!.closest('li')!).getByRole('region', {
      name: 'Selected notification',
    }),
  ).toBeInTheDocument();
  expect(previewButtons()[1]).toHaveAttribute('aria-expanded', 'false');
  expect(markReadAsync).toHaveBeenCalledTimes(2);
  expect(markReadAsync.mock.calls[1]![0]).toBe(uid(103));
});

it('never scrolls the notification list itself, so the detail is never in a nested scroller', () => {
  taskMocks(task());
  notifications({ data: { items: [notification(1), notification(2)], unreadCount: 2 } });
  mount();
  fireEvent.click(previewButtons()[1]!);
  const list = screen.getByRole('region', { name: 'Selected notification' }).closest('ul')!;
  // jsdom has no layout to measure: assert no height cap or scroll class at any breakpoint.
  for (const name of list.classList)
    if (/(^|:)(max-h-|overflow-|overscroll-)/.test(name)) throw new Error(`scroll class ${name}`);
});

it('keeps the type border and adds a separate selection surface', () => {
  notifications({ data: { items: [notification(1, 'task_note_added')], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  const row = previewButtons()[0]!.closest('li')!;
  expect(row).toHaveClass('border-l-cyan-500', 'bg-muted');
  expect(row).not.toHaveClass('border-primary');
});

it('reads the opened notification once and mutes it without closing the detail', async () => {
  taskMocks(task());
  markReadAsync.mockImplementation(async () => ({ unreadCount: 0 }));
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(uid(101));
  await waitFor(() => expect(screen.queryByRole('button', { name: /^Mark read: / })).toBeNull());
  expect(screen.queryByRole('img', { name: 'Unread notification' })).toBeNull();
  expect(
    within(previewButtons()[0]!.closest('li')!)
      .getByText('Task 1', { selector: 'strong' })
      .closest('span.text-muted-foreground'),
  ).not.toBeNull();
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
});

it('keeps the manual mark-one control usable for an unopened row', async () => {
  markReadAsync.mockImplementation(async () => ({ unreadCount: 0 }));
  notifications({ data: { items: [notification(1), notification(2)], unreadCount: 2 } });
  mount();
  fireEvent.click(screen.getAllByRole('button', { name: /^Mark read: / })[1]!);
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(uid(102));
  expect(previewButtons()[1]).toHaveAttribute('aria-expanded', 'false');
  await waitFor(() =>
    expect(screen.getAllByRole('button', { name: /^Mark read: / })).toHaveLength(1),
  );
});

it('does not read on mount, on rerender or on a list refetch without an opened detail', () => {
  const view = mount();
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  view.rerender(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
  expect(previewButtons()).toHaveLength(1);
  expect(markReadAsync).not.toHaveBeenCalled();
});

it('does not read an already-read notification when it is opened', () => {
  taskMocks(task());
  const now = new Date().toISOString();
  notifications({
    data: { items: [{ ...notification(1), createdAt: now, readAt: now }], unreadCount: 0 },
  });
  mount();
  fireEvent.click(previewButtons()[0]!);
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  expect(markReadAsync).not.toHaveBeenCalled();
});

it('does not repeat the read across rerenders, refetches and reopening after success', async () => {
  taskMocks(task());
  markReadAsync.mockImplementation(async () => ({ unreadCount: 0 }));
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  const view = mount();
  fireEvent.click(previewButtons()[0]!);
  await waitFor(() => expect(screen.queryByRole('button', { name: /^Mark read: / })).toBeNull());
  // A refetch with the same row and a fresh object identity must not read it again.
  const recent = new Date().toISOString();
  notifications({
    data: { items: [{ ...notification(1), createdAt: recent, readAt: recent }], unreadCount: 0 },
  });
  for (let i = 0; i < 3; i += 1)
    view.rerender(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>,
    );
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(previewButtons()[0]!);
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
});

it('keeps the opened detail when the read state drops its row from the read cap', () => {
  taskMocks(task());
  const older = { ...notification(1), createdAt: '2025-01-01T00:00:00.000Z' };
  notifications({ data: { items: [older], unreadCount: 1 } });
  const view = mount();
  fireEvent.click(previewButtons()[0]!);
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  // The server copy is now read and older than the read cap, so the display list drops it.
  notifications({
    data: { items: [{ ...older, readAt: '2026-01-02T00:00:00.000Z' }], unreadCount: 0 },
  });
  view.rerender(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
  // The row is still in the authorized page, so it stays listed and no by-ID lookup is needed.
  expect(useNotification).toHaveBeenLastCalledWith(uid(101), { enabled: false });
  expect(previewButtons()).toHaveLength(1);
  expect(
    within(previewButtons()[0]!.closest('li')!).getByRole('region', {
      name: 'Selected notification',
    }),
  ).toBeInTheDocument();
  expect(screen.queryByText('Opened notification')).toBeNull();
});

it('mark all read keeps the selected detail mounted', () => {
  taskMocks(task());
  const markAll = vi.fn((_input: unknown, options?: { onSuccess?: () => void }) =>
    options?.onSuccess?.(),
  );
  vi.mocked(useMarkAllNotificationsRead).mockReturnValue({
    mutate: markAll,
    isPending: false,
    error: null,
  } as unknown as ReturnType<typeof useMarkAllNotificationsRead>);
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  markReadAsync.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
  expect(markAll).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  expect(markReadAsync).not.toHaveBeenCalled();
});

it('revalidates a selected row that leaves the page and keeps one authorized detail', () => {
  taskMocks(task());
  notifications({ data: { items: [notification(1), notification(2)], unreadCount: 2 } });
  const view = mount();
  fireEvent.click(previewButtons()[0]!);
  notifications({ data: { items: [notification(2)], unreadCount: 1 } });
  vi.mocked(useNotification).mockReturnValue(
    query({ data: notification(1) }) as unknown as ReturnType<typeof useNotification>,
  );
  view.rerender(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
  expect(useNotification).toHaveBeenLastCalledWith(uid(101), { enabled: true });
  expect(screen.getByText('Opened notification')).toBeInTheDocument();
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(1);
  expect(previewButtons()).toHaveLength(2);
  expect(screen.getAllByText('Task 1', { selector: 'strong' })).toHaveLength(1);
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(uid(101));
});

it.each([
  ['NOT_FOUND', 404, 'This notification is no longer available.'],
  ['INTERNAL_ERROR', 500, 'The request failed. Try again.'],
] as const)(
  'drops an out-of-page selection whose lookup fails with %s',
  (code, status, message) => {
    taskMocks(task());
    notifications({ data: { items: [notification(1), notification(2)], unreadCount: 2 } });
    const view = mount();
    fireEvent.click(previewButtons()[0]!);
    notifications({ data: { items: [notification(2)], unreadCount: 1 } });
    vi.mocked(useNotification).mockReturnValue(
      query({
        data: notification(1),
        error: new ApiClientError(code, status),
      }) as unknown as ReturnType<typeof useNotification>,
    );
    view.rerender(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>,
    );
    expect(screen.queryByText('Opened notification')).toBeNull();
    expect(screen.queryByText(/Writer assigned you Task 1/)).toBeNull();
    expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
    expect(screen.queryByRole('link', { name: 'Open task' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(useTask).toHaveBeenLastCalledWith(null);
    expect(
      code === 'NOT_FOUND' ? screen.getByText(message) : screen.getByRole('alert'),
    ).toBeInTheDocument();
    // Only opening the row read it; the failed lookup never marks anything.
    expect(markReadAsync).toHaveBeenCalledTimes(1);
    expect(markReadAsync.mock.calls[0]![0]).toBe(uid(101));
  },
);

it('does not treat a cached list row as valid when its lookup is known to fail', () => {
  taskMocks(task());
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  const view = mount();
  fireEvent.click(previewButtons()[0]!);
  // The list refetch failed but still exposes its cached row; the lookup says it is gone.
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  vi.mocked(useNotification).mockReturnValue(
    query({
      data: notification(1),
      error: new ApiClientError('NOT_FOUND', 404),
    }) as unknown as ReturnType<typeof useNotification>,
  );
  view.rerender(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
  expect(previewButtons()).toHaveLength(0);
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
  expect(screen.queryByText(/Writer assigned you Task 1/)).toBeNull();
  expect(screen.queryByText('No notifications.')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Open task' })).toBeNull();
  expect(screen.getByText('This notification is no longer available.')).toBeInTheDocument();
});

it('resolves a deep link inline or as one extra row and reads it once', () => {
  taskMocks(task());
  const listed = notification(5);
  notifications({ data: { items: [listed, notification(6)], unreadCount: 2 } });
  vi.mocked(useNotification).mockReturnValue(
    query({ data: listed }) as unknown as ReturnType<typeof useNotification>,
  );
  const view = mountAt(`/?notification=${listed.id}`);
  expect(useNotification).toHaveBeenCalledWith(listed.id, { enabled: false });
  expect(screen.queryByText('Opened notification')).toBeNull();
  const row = previewButtons()[0]!.closest('li')!;
  expect(within(row).getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(listed.id);
  view.unmount();

  expect(useNotification).toHaveBeenCalledWith(listed.id, { enabled: false });
  const older = notification(7);
  vi.mocked(useNotification).mockReturnValue(
    query({ data: older }) as unknown as ReturnType<typeof useNotification>,
  );
  mountAt(`/?notification=${older.id}`);
  expect(useNotification).toHaveBeenCalledWith(older.id, { enabled: true });
  expect(screen.getByText('Opened notification')).toBeInTheDocument();
  expect(previewButtons()).toHaveLength(3);
  const standalone = previewButtons()[2]!.closest('li')!;
  expect(standalone).toHaveAttribute('data-selected', 'true');
  expect(
    within(standalone).getByRole('region', { name: 'Selected notification' }),
  ).toBeInTheDocument();
  expect(screen.getAllByText('Task 7', { selector: 'strong' })).toHaveLength(1);
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(1);
  expect(markReadAsync).toHaveBeenCalledTimes(2);
  expect(markReadAsync.mock.calls[1]![0]).toBe(older.id);
});

it('offers a retry for a failed notification lookup instead of stale metadata', () => {
  const retry = vi.fn();
  vi.mocked(useNotification).mockReturnValue({
    ...query({ error: new ApiClientError('INTERNAL_ERROR', 500) }),
    refetch: retry,
  } as unknown as ReturnType<typeof useNotification>);
  mountAt(`/?notification=${uid(107)}`);
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(markReadAsync).not.toHaveBeenCalled();
});

it('reports a missing deep link without adding a row', () => {
  vi.mocked(useNotification).mockReturnValue(
    query({ error: new ApiClientError('NOT_FOUND', 404) }) as unknown as ReturnType<
      typeof useNotification
    >,
  );
  mountAt(`/?notification=${uid(107)}`);
  expect(useNotification).toHaveBeenCalledWith(uid(107), { enabled: true });
  expect(screen.getByText('This notification is no longer available.')).toBeInTheDocument();
  expect(previewButtons()).toHaveLength(0);
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
  expect(markReadAsync).not.toHaveBeenCalled();
});

it.each(['task_assigned', 'task_status_changed', 'task_mentioned'] as const)(
  'selecting %s reads only that notification and shows no task card',
  (type) => {
    taskMocks(task(), {
      notes: [{ body: 'Latest note', createdAt: '2026-02-01T00:00:00.000Z' }],
      assets: [{ asset: { id: uid(7), name: 'sample.csv', kind: 'file', sizeBytes: 1536 } }],
    });
    const n = notification(1, type);
    notifications({ data: { items: [n], unreadCount: 1 } });
    mount();
    fireEvent.click(previewButtons()[0]!);
    expect(useTask).toHaveBeenCalledWith(uid(201));
    // The card (title, project, controls, tags, note and file previews) is gone for every type.
    expect(screen.queryByRole('heading', { name: 'Fix export' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText('billing')).toBeNull();
    expect(screen.queryByText('Latest note')).toBeNull();
    expect(screen.queryByText('sample.csv')).toBeNull();
    expect(useNotes).not.toHaveBeenCalled();
    expect(useTaskAssets).not.toHaveBeenCalled();
    // A task mention expands to its description alone; the others have no content area at all.
    const regions = screen.queryAllByRole('region', { name: 'Selected notification' });
    if (type === 'task_mentioned') {
      expect(regions).toHaveLength(1);
      expect(regions[0]!.textContent).toBe('Selected notificationTask body');
    } else expect(regions).toHaveLength(0);
    expect(markReadAsync).toHaveBeenCalledTimes(1);
    expect(markReadAsync.mock.calls[0]![0]).toBe(n.id);
  },
);

it('renders no content area when there is nothing to show', () => {
  taskMocks(task({ description: null }));
  notifications({
    data: { items: [notification(1), notification(2, 'project_shared')], unreadCount: 2 },
  });
  mount();
  previewButtons().forEach((button) => fireEvent.click(button));
  expect(screen.queryByRole('region', { name: 'Selected notification' })).toBeNull();
  cleanup();
  vi.mocked(useTask).mockReturnValue(
    query({ error: new Error('gone') }) as unknown as ReturnType<typeof useTask>,
  );
  mount();
  fireEvent.click(previewButtons()[0]!);
  expect(screen.getByRole('alert')).toBeInTheDocument();
});

it.each([
  ['project_shared', 'Open project', `/projects/${uid(301)}`],
  ['note_mentioned', 'Open notes', `/projects/${uid(301)}?tab=notes`],
  ['task_note_added', 'Open notes', `/projects/${uid(301)}?tab=notes`],
] as const)('%s never requests a task and links to its target', (type, label, href) => {
  notifications({ data: { items: [notification(1, type)], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  expect(vi.mocked(useTask).mock.calls.every(([id]) => id === null)).toBe(true);
  expect(useNotes).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', href);
});

it.each(['note_mentioned', 'task_note_added'] as const)(
  'loads the %s note body by note ID and suppresses stale content on an access error',
  (type) => {
    const n = { ...notification(1, type), resourceId: uid(901) };
    vi.mocked(useNote).mockReturnValue(
      query({ data: { body: 'The newly added note' } }) as unknown as ReturnType<typeof useNote>,
    );
    notifications({ data: { items: [n], unreadCount: 1 } });
    mount();
    fireEvent.click(previewButtons()[0]!);
    expect(useNote).toHaveBeenCalledWith(n.projectId, uid(901));
    expect(screen.getByText('The newly added note')).toBeInTheDocument();
    expect(vi.mocked(useTask).mock.calls.every(([id]) => id === null)).toBe(true);
    cleanup();
    vi.mocked(useNote).mockReturnValue(
      query({
        data: { body: 'Stale secret' },
        error: new ApiClientError('NOT_FOUND', 404),
      }) as unknown as ReturnType<typeof useNote>,
    );
    mount();
    fireEvent.click(previewButtons()[0]!);
    expect(screen.queryByText('Stale secret')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  },
);

it('hides cached task data and controls after a failed detail refetch', () => {
  vi.mocked(useTask).mockReturnValue(
    query({ data: task(), error: new Error('gone') }) as unknown as ReturnType<typeof useTask>,
  );
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(screen.queryByText('Fix export')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Open task' })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(useNotes).not.toHaveBeenCalled();
  expect(useTaskAssets).not.toHaveBeenCalled();
});

it('does not repeat the read when Open task follows the automatic one', () => {
  taskMocks(task());
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  fireEvent.click(screen.getByRole('button', { name: 'Open task' }));
  // The Open arrow opens the editor for the notification's task, without navigating.
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(201));
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(uid(101));
});

it('retries a failed automatic read only through an explicit action', async () => {
  taskMocks(task());
  markReadAsync.mockImplementationOnce(() => Promise.reject(new Error('down')));
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  await waitFor(() => expect(markReadAsync).toHaveBeenCalledTimes(1));
  // No effect-driven retry after the failure: the request repeats only on a user action.
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open task' }));
  expect(markReadAsync).toHaveBeenCalledTimes(2);
  expect(markReadAsync.mock.calls[1]![0]).toBe(uid(101));
});

it('never retries a failed read through transient resolution states of the same open', async () => {
  taskMocks(task());
  const rejected = vi.fn(() => Promise.reject(new Error('down')));
  markReadAsync.mockImplementationOnce(rejected);
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  const view = mount();
  fireEvent.click(previewButtons()[0]!);
  await waitFor(() => expect(markReadAsync).toHaveBeenCalledTimes(1));
  // The row leaves the page: a pending by-ID authorization hides the detail without closing it.
  notifications({ data: { items: [] } });
  vi.mocked(useNotification).mockReturnValue(
    query({ isFetching: true }) as unknown as ReturnType<typeof useNotification>,
  );
  view.rerender(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
  expect(screen.queryByRole('region', { name: 'Selected notification' })).toBeNull();
  // A failed authorization and its recovery are the same open, so neither retries the read.
  vi.mocked(useNotification).mockReturnValue(
    query({
      error: new ApiClientError('INTERNAL_ERROR', 500),
    }) as unknown as ReturnType<typeof useNotification>,
  );
  view.rerender(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
  vi.mocked(useNotification).mockReturnValue(
    query({ data: notification(1) }) as unknown as ReturnType<typeof useNotification>,
  );
  view.rerender(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
  expect(screen.getByText('Opened notification')).toBeInTheDocument();
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  // Only closing and reopening the notification starts a new attempt.
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  view.rerender(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(previewButtons()[0]!);
  expect(markReadAsync).toHaveBeenCalledTimes(2);
  expect(markReadAsync.mock.calls[1]![0]).toBe(uid(101));
});

it('starts a new read attempt when another notification is selected', async () => {
  markReadAsync.mockImplementationOnce(() => Promise.reject(new Error('down')));
  notifications({ data: { items: [notification(1), notification(2)], unreadCount: 2 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  await waitFor(() => expect(markReadAsync).toHaveBeenCalledTimes(1));
  fireEvent.click(previewButtons()[1]!);
  expect(markReadAsync).toHaveBeenCalledTimes(2);
  expect(markReadAsync.mock.calls[1]![0]).toBe(uid(102));
  // Going back to the failed notification is another explicit selection, so it retries once.
  fireEvent.click(previewButtons()[0]!);
  expect(markReadAsync).toHaveBeenCalledTimes(3);
  expect(markReadAsync.mock.calls[2]![0]).toBe(uid(101));
});

it('shows the status change sentence with a clickable task title and no card', () => {
  taskMocks(task({ status: 'done', description: 'Actual **task content**.' }));
  const n = notification(1, 'task_status_changed');
  notifications({ data: { items: [n], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  const row = previewButtons()[0]!.closest('li')!;
  expect(row.textContent).toContain('changed from To do to Doing');
  expect(within(row).getByText('Task 1', { selector: 'strong' })).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Selected notification' })).toBeNull();
  expect(screen.queryByText('task content')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(n.id);
});

it('renders a Doing to Blocked change from the payload, never hardcoded English', async () => {
  taskMocks(task({ status: 'blocked' }));
  const n = {
    ...notification(1, 'task_status_changed'),
    payload: {
      taskId: uid(201),
      projectId: uid(301),
      title: 'Task 1',
      oldStatus: 'doing',
      newStatus: 'blocked',
    },
  } as Notification;
  notifications({ data: { items: [n], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  const row = previewButtons()[0]!.closest('li')!;
  expect(row.textContent).toContain('changed from Doing to Blocked');
  const i18n = (await import('@/i18n')).default;
  await i18n.changeLanguage('it');
  try {
    await waitFor(() => expect(row.textContent).toContain('è passata da In corso a Bloccata'));
  } finally {
    await i18n.changeLanguage('en');
  }
});

it('fetches the exact mentioned note instead of the latest task note', () => {
  vi.mocked(useNote).mockReturnValue(
    query({
      data: { body: 'The **mentioned note** has its own full content.' },
    }) as unknown as ReturnType<typeof useNote>,
  );
  notifications({ data: { items: [notification(1, 'note_mentioned')], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  expect(useNote).toHaveBeenCalledWith(uid(301), uid(201));
  const detail = screen.getByRole('region', { name: 'Selected notification' });
  expect(within(detail).getByText('mentioned note', { selector: 'strong' })).toBeInTheDocument();
  expect(detail.textContent).not.toContain('mentioned you in a note');
  expect(useNotes).not.toHaveBeenCalled();
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(uid(101));
});

it('does not show cached mentioned-note content after access failure', () => {
  vi.mocked(useNote).mockReturnValue(
    query({
      data: { body: 'Previously visible mentioned note' },
      error: new Error('gone'),
    }) as unknown as ReturnType<typeof useNote>,
  );
  notifications({ data: { items: [notification(1, 'note_mentioned')], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(screen.queryByText('Previously visible mentioned note')).not.toBeInTheDocument();
});

it('suppresses a stale notification page after a failed list refetch', () => {
  notifications({ data: { items: [notification(1)], unreadCount: 1 }, error: new Error('down') });
  mount();
  expect(previewButtons()).toHaveLength(0);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(screen.queryByText(/Writer assigned you Task 1/)).toBeNull();
  expect(screen.queryByText('No notifications.')).toBeNull();
});

it('suppresses stale assigned rows and the empty state after a failed task refetch', () => {
  taskList({ data: { items: [task({ title: 'Stale task' })] }, error: new Error('down') });
  mount();
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Stale task' })).toBeNull();
  expect(screen.queryByText('Stale task')).toBeNull();
  expect(screen.queryByRole('img', { name: 'No cover' })).toBeNull();
  expect(screen.queryByText('No tasks assigned to you.')).toBeNull();
});

it('never nests interactive elements and keeps list labels', () => {
  taskMocks(task());
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  expect(document.querySelector('button button, button a, a button, a a')).toBeNull();
});

it('reports both columns loading, empty and failing independently', () => {
  notifications({ isPending: true });
  taskList({ isPending: true });
  mount();
  expect(screen.getByText('Loading notifications…')).toBeInTheDocument();
  expect(screen.getByText('Loading…')).toBeInTheDocument();
  cleanup();
  notifications({ error: new Error('boom') });
  taskList({ error: new Error('down') });
  mount();
  expect(screen.getAllByRole('alert')).toHaveLength(2);
  expect(screen.getByRole('heading', { name: 'Agenda' })).toBeInTheDocument();
  cleanup();
  notifications({ data: { items: [], unreadCount: 0 } });
  taskList({ data: { items: [] } });
  mount();
  expect(screen.getByText('No notifications.')).toBeInTheDocument();
  expect(screen.getByText('No tasks assigned to you.')).toBeInTheDocument();
});

function Search() {
  return <output data-testid="location">{useLocation().search}</output>;
}

function mountAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <DashboardPage />
      <Search />
    </MemoryRouter>,
  );
}

it('stacks new task, notifications, schedule and agenda full width, in this order', () => {
  mount();
  const sections = ['Notifications', /^Schedule · week of /, 'Agenda'].map((name) =>
    screen.getByRole('heading', { name }).closest('section')!,
  );
  const page = sections[0]!.parentElement!;
  expect(sections.every((section) => section.parentElement === page)).toBe(true);
  expect(page).not.toHaveClass('grid');
  const order = [...page.children];
  const newTask = order.indexOf(screen.getByTestId('new-task-bar'));
  expect(newTask).toBeGreaterThanOrEqual(0);
  expect(sections.map((section) => order.indexOf(section))).toEqual(
    [1, 2, 3].map((step) => newTask + step),
  );
  for (const section of sections) expect(section.className).not.toMatch(/col-span/);
});

it('hides the notification list behind a remembered switch', () => {
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  const toggle = screen.getByRole('switch', { name: 'Show notifications' });
  expect(toggle).toBeChecked();
  expect(screen.getAllByRole('listitem').length).toBeGreaterThan(0);
  fireEvent.click(toggle);
  expect(toggle).not.toBeChecked();
  expect(
    screen.getByRole('heading', { name: 'Notifications (1 unread)', level: 2 }),
  ).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Preview / })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull();
  expect(localStorage.getItem('prismage-dashboard-notifications-shown')).toBe('false');
  cleanup();
  mount();
  expect(screen.getByRole('switch', { name: 'Show notifications' })).not.toBeChecked();
  expect(screen.queryByRole('button', { name: /^Preview / })).toBeNull();
  localStorage.clear();
});

it('closes a listed selection keeping other URL params and the row focus', () => {
  taskMocks(task());
  const listed = notification(1);
  notifications({ data: { items: [listed], unreadCount: 1 } });
  vi.mocked(useNotification).mockReturnValue(
    query({ data: listed }) as unknown as ReturnType<typeof useNotification>,
  );
  mountAt(`/?tab=notes&notification=${listed.id}&keep=1`);
  const row = previewButtons()[0]!;
  fireEvent.click(row);
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
  expect(row).toHaveAttribute('aria-expanded', 'false');
  expect(row).toHaveFocus();
  const search = new URLSearchParams(screen.getByTestId('location').textContent ?? '');
  expect(search.get('notification')).toBeNull();
  expect(search.get('tab')).toBe('notes');
  expect(search.get('keep')).toBe('1');
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(listed.id);
  expect(useTask).toHaveBeenLastCalledWith(null);
});

it('closes a separately resolved push notification and does not reopen it', () => {
  const older = notification(7);
  notifications({ data: { items: [notification(6)], unreadCount: 1 } });
  vi.mocked(useNotification).mockReturnValue(
    query({ data: older }) as unknown as ReturnType<typeof useNotification>,
  );
  mountAt(`/?notification=${older.id}&keep=1`);
  expect(screen.getByText('Opened notification')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByText('Opened notification')).toBeNull();
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
  expect(screen.queryByText('This notification is no longer available.')).toBeNull();
  const search = new URLSearchParams(screen.getByTestId('location').textContent ?? '');
  expect(search.get('notification')).toBeNull();
  expect(search.get('keep')).toBe('1');
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(older.id);
});

it('names the parent task in a note event only when the task title is available', () => {
  const withTask = { ...notification(1, 'task_note_added'), resourceType: 'note' as const };
  const without = {
    ...notification(2, 'task_note_added'),
    resourceType: 'note' as const,
    context: { projectName: 'P2', taskTitle: null, projectLevel: 'read' as const },
  };
  vi.mocked(useNote).mockReturnValue(
    query({ data: { task: { id: uid(201), title: 'Task 1' } } }) as unknown as ReturnType<
      typeof useNote
    >,
  );
  notifications({ data: { items: [withTask, without], unreadCount: 2 } });
  mount();
  const [first, second] = previewButtons().map((button) => button.closest('li')!);
  // The sentence is the parent of its links (the avatar fallback is a span too).
  const sentence = (row: HTMLElement) => within(row).getByText(/^(A|You were)/).textContent;
  expect(sentence(first!)).toBe('A note was added to Task 1');
  expect(sentence(second!)).toBe('A note was added');
});

it('does not repeat the notification header inside the opened detail', () => {
  taskMocks(task());
  const n = notification(1, 'task_mentioned');
  notifications({ data: { items: [n], unreadCount: 1 } });
  mount();
  const row = previewButtons()[0]!.closest('li')!;
  expect(row.textContent).toContain('You were mentioned in Task 1');
  fireEvent.click(previewButtons()[0]!);
  const detail = screen.getByRole('region', { name: 'Selected notification' });
  expect(detail.textContent).not.toContain('mentioned in Task 1');
  expect(detail.textContent).not.toContain('Writer');
  expect(detail.querySelector('time')).toBeNull();
  // Only the description is content; actions live in the row.
  expect(within(detail).queryByRole('heading', { level: 4 })).toBeNull();
  expect(within(detail).queryByRole('button')).toBeNull();
  expect(within(row).getByRole('button', { name: 'Open task' })).toHaveAttribute(
    'aria-haspopup',
    'dialog',
  );
});

it('shows icon-only actions in the expanded notification row with names and tooltips', () => {
  taskMocks(task());
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  const row = previewButtons()[0]!.closest('li')!;
  expect(within(row).queryByRole('button', { name: 'Open task' })).toBeNull();
  fireEvent.click(previewButtons()[0]!);
  const open = within(row).getByRole('button', { name: 'Open task' });
  const close = within(row).getByRole('button', { name: 'Close' });
  const remove = within(row).getByRole('button', { name: 'Delete notification' });
  for (const control of [open, close, remove]) {
    expect(control).toHaveAttribute('title', control.getAttribute('aria-label'));
    // Icon-only: the accessible name comes from the label, not from visible text.
    expect(control.textContent).toBe('');
    expect(control.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    // Never nested inside the row toggle or another control.
    expect(control.closest('button button, button a, a button, a a')).toBeNull();
  }
  expect(close.closest('button')).toBe(close);
  expect(remove.closest('button')).toBe(remove);
  expect(previewButtons()[0]!.contains(close)).toBe(false);
});

it('localizes the expanded-row action names', async () => {
  const i18n = (await import('@/i18n')).default;
  await i18n.changeLanguage('it');
  try {
    taskMocks(task());
    notifications({ data: { items: [notification(1)], unreadCount: 1 } });
    mount();
    const row = screen.getAllByRole('listitem')[0]!;
    fireEvent.click(within(row).getByRole('button', { name: /^Anteprima/ }));
    expect(within(row).getByRole('button', { name: 'Apri attività' })).toHaveAttribute(
      'title',
      'Apri attività',
    );
    expect(within(row).getByRole('button', { name: 'Chiudi' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Elimina notifica' })).toBeInTheDocument();
  } finally {
    await i18n.changeLanguage('en');
  }
});

it('deletes the active notification directly without a dialog, clearing its deep link', () => {
  taskMocks(task());
  deleteNotification.mockImplementation((_id: string, options?: { onSuccess?: () => void }) =>
    options?.onSuccess?.(),
  );
  const listed = notification(1);
  notifications({ data: { items: [listed], unreadCount: 1 } });
  mountAt(`/?tab=notes&notification=${listed.id}&keep=1`);
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Delete notification' }));
  // One icon click is the whole interaction: no confirmation dialog appears.
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(deleteNotification).toHaveBeenCalledTimes(1);
  expect(deleteNotification.mock.calls[0]![0]).toBe(listed.id);
  expect(screen.queryAllByRole('region', { name: 'Selected notification' })).toHaveLength(0);
  const search = new URLSearchParams(screen.getByTestId('location').textContent ?? '');
  expect(search.get('notification')).toBeNull();
  expect(search.get('tab')).toBe('notes');
  expect(search.get('keep')).toBe('1');
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync.mock.calls[0]![0]).toBe(listed.id);
});

it('sends at most one delete request for repeated clicks while pending', () => {
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  const remove = screen.getByRole('button', { name: 'Delete notification' });
  fireEvent.click(remove);
  fireEvent.click(remove);
  expect(deleteNotification).toHaveBeenCalledTimes(1);
  cleanup();

  vi.mocked(useDeleteNotification).mockReturnValue({
    mutate: deleteNotification,
    reset: resetDelete,
    isPending: true,
    error: null,
  } as unknown as ReturnType<typeof useDeleteNotification>);
  mount();
  fireEvent.click(previewButtons()[0]!);
  const pending = screen.getByRole('button', { name: 'Delete notification' });
  expect(pending).toBeDisabled();
  fireEvent.click(pending);
  expect(deleteNotification).toHaveBeenCalledTimes(1);
});

it('keeps the row and selection and shows the error when deletion fails', () => {
  taskMocks(task());
  vi.mocked(useDeleteNotification).mockReturnValue({
    mutate: deleteNotification,
    reset: resetDelete,
    isPending: false,
    error: new Error('gone'),
  } as unknown as ReturnType<typeof useDeleteNotification>);
  const listed = notification(1);
  notifications({ data: { items: [listed], unreadCount: 1 } });
  mountAt(`/?notification=${listed.id}`);
  fireEvent.click(screen.getByRole('button', { name: 'Delete notification' }));
  expect(deleteNotification).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(previewButtons()).toHaveLength(1);
  expect(screen.getByRole('region', { name: 'Selected notification' })).toBeInTheDocument();
  expect(
    new URLSearchParams(screen.getByTestId('location').textContent ?? '').get('notification'),
  ).toBe(listed.id);
});

it('hovers the whole header row and keeps type colors, focus rings and no selection ring', () => {
  taskMocks(task());
  notifications({ data: { items: [notification(1, 'task_assigned')], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  const row = previewButtons()[0]!.closest('li')!;
  expect(row).toHaveClass('border-l-4', 'border-l-blue-500', 'bg-muted');
  expect(row.className).not.toMatch(/ring-1|ring-ring/);
  const header = row.firstElementChild as HTMLElement;
  expect(header).toHaveClass('hover:bg-muted');
  expect(previewButtons()[0]).not.toHaveClass('hover:bg-muted');
  expect(previewButtons()[0]).toHaveClass('focus-visible:ring-3', 'focus-visible:ring-inset');
  const actions = within(row).getByRole('button', { name: 'Close' }).closest('div')!;
  expect(actions).toHaveClass('pt-2');
  for (const name of ['Open task', 'Close', 'Delete notification']) {
    const control = within(row).getByRole('button', { name });
    expect(control.className).toContain('focus-visible:ring-3');
  }
});

it('shows the notification source as an avatar instead of a repeated name', () => {
  const withActor = notification(1, 'task_assigned');
  const anonymous = { ...notification(2, 'task_assigned'), actor: null };
  notifications({ data: { items: [withActor, anonymous], unreadCount: 2 } });
  mount();
  const actorRow = previewButtons()[0]!.closest('li')!;
  const anonymousRow = previewButtons()[1]!.closest('li')!;
  const avatar = within(actorRow).getByRole('img', { name: 'From Writer' });
  expect(avatar).toHaveAttribute('title', 'Writer');
  expect(
    within(actorRow).getByText('Task 1', { selector: 'strong' }).parentElement?.textContent,
  ).not.toContain('Writer');
  // A null actor keeps the decorative fallback and the same safe summary, with no invented name.
  expect(
    within(anonymousRow).getByText('Task 2', { selector: 'strong' }).parentElement?.textContent,
  ).not.toContain('Writer');
  expect(within(anonymousRow).queryByRole('img', { name: /From/ })).toBeNull();
  expect(anonymousRow.textContent).toContain('Assigned you Task 2');
});

it('bolds the task or project object for every type and escapes titles', () => {
  const types = [
    ['task_assigned', 'Task 1'],
    ['project_shared', 'P2'],
    ['task_status_changed', 'Task 3'],
    ['task_mentioned', 'Task 4'],
  ] as const;
  notifications({
    data: {
      items: types.map(([type], i) => notification(i + 1, type)),
      unreadCount: types.length,
    },
  });
  mount();
  types.forEach(([, title], i) => {
    const row = previewButtons()[i]!.closest('li')!;
    expect(within(row).getByText(title, { selector: 'strong' })).toBeInTheDocument();
  });
  cleanup();
  const hostile = '<b>bold</b><img src=x onerror="alert(1)">';
  vi.mocked(useNotifications).mockReturnValue(
    query({
      data: {
        items: [
          {
            ...notification(1, 'project_shared'),
            context: { ...notification(1).context, projectName: hostile },
          },
        ],
        unreadCount: 1,
      },
    }) as unknown as ReturnType<typeof useNotifications>,
  );
  mount();
  const link = screen.getByRole('link', { name: hostile });
  expect(link.textContent).toBe(hostile);
  expect(document.querySelector('img[src="x"], b')).toBeNull();
});

it('translates the rich summary and keeps its bold object in Italian', async () => {
  const i18n = (await import('@/i18n')).default;
  await i18n.changeLanguage('it');
  try {
    notifications({
      data: { items: [notification(1, 'task_assigned')], unreadCount: 1 },
    });
    mount();
    const row = screen.getAllByRole('listitem')[0]!;
    expect(within(row).getByText('Task 1', { selector: 'strong' })).toBeInTheDocument();
    expect(row.textContent).toContain('Ti è stata assegnata');
  } finally {
    await i18n.changeLanguage('en');
  }
});

const summaryLinks = (row: HTMLElement) =>
  within(row)
    .queryAllByRole('button')
    .filter((a) => a.querySelector('strong'));

it('opens the editor from the task title of every task event, outside the row toggle', () => {
  notifications({
    data: {
      items: [
        notification(1, 'task_assigned'),
        notification(2, 'task_status_changed'),
        notification(3, 'task_mentioned'),
      ],
      unreadCount: 3,
    },
  });
  mountAt('/');
  screen.getAllByRole('listitem').forEach((row, i) => {
    const n = i + 1;
    const [link, ...others] = summaryLinks(row);
    expect(others).toHaveLength(0);
    expect(link).toHaveTextContent(`Task ${n}`);
    expect(link).toHaveAttribute('aria-haspopup', 'dialog');
    expect(link!.parentElement!.closest('button')).toBeNull();
    expect(row.querySelector('button button, button a, a button')).toBeNull();
    fireEvent.click(link!);
    expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(200 + n));
    expect(screen.getByTestId('location')).toHaveTextContent(`?task=${uid(200 + n)}`);
  });
});

it('links the project name to the project page and keeps a hidden task title plain', () => {
  const noTitle = notification(4, 'task_assigned');
  noTitle.context.taskTitle = null;
  notifications({
    data: { items: [notification(1, 'project_shared'), noTitle], unreadCount: 2 },
  });
  mount();
  const [shared, hidden] = screen.getAllByRole('listitem');
  // The shared project is named once, in the sentence, and is a real link.
  const links = within(shared!).getAllByRole('link');
  expect(links).toHaveLength(1);
  expect(links[0]).toHaveTextContent('P1');
  expect(links[0]).toHaveAttribute('href', `/projects/${uid(301)}`);
  // Without a task title there is nothing to open; the project line still links to its page.
  expect(summaryLinks(hidden!)).toEqual([]);
  expect(within(hidden!).getByRole('link', { name: 'P4' })).toHaveAttribute(
    'href',
    `/projects/${uid(304)}`,
  );
  // Project links read the notification and never select the row.
  fireEvent.click(within(hidden!).getByRole('link', { name: 'P4' }));
  expect(markReadAsync).toHaveBeenCalledWith(noTitle.id);
  expect(previewButtons()[1]).toHaveAttribute('aria-expanded', 'false');
});

it('opens the notes of the note task in the side modal, marking the note', () => {
  vi.mocked(useNote).mockReturnValue(
    query({ data: { task: { id: uid(555), title: 'Task 2' } } }) as unknown as ReturnType<
      typeof useNote
    >,
  );
  notifications({
    data: {
      items: [notification(1, 'note_mentioned'), notification(2, 'task_note_added')],
      unreadCount: 2,
    },
  });
  mountAt('/');
  const [mentioned, added] = screen.getAllByRole('listitem');
  expect(useNote).toHaveBeenCalledWith(uid(301), uid(201), true);
  // The sentence is the parent of its links (the avatar fallback is a span too).
  const sentence = (row: HTMLElement) => within(row).getByText(/^(A|You were)/).textContent;
  expect(sentence(mentioned!)).toBe('You were mentioned in a note');
  expect(sentence(added!)).toBe('A note was added to Task 2');
  fireEvent.click(within(mentioned!).getByRole('button', { name: 'note' }));
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(555));
  expect(screen.getByRole('dialog')).toHaveAttribute('data-note-id', uid(201));
  // The modal, its task and its marked note are all in the URL, so the link is shareable.
  expect(new URLSearchParams(screen.getByTestId('location').textContent ?? '')).toEqual(
    new URLSearchParams({ task: uid(555), note: uid(201) }),
  );
  expect(markReadAsync).toHaveBeenCalledWith(uid(101));
  expect(previewButtons()[0]).toHaveAttribute('aria-expanded', 'false');
  cleanup();
  mountAt('/');
  fireEvent.click(screen.getAllByRole('button', { name: 'note' })[1]!);
  expect(screen.getByRole('dialog')).toHaveAttribute('data-note-id', uid(202));
  // The task title opens the task itself, on its main tab.
  cleanup();
  mountAt('/');
  fireEvent.click(screen.getByRole('button', { name: 'Task 2' }));
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(555));
  expect(screen.getByRole('dialog')).not.toHaveAttribute('data-note-id');
  expect(screen.getByTestId('location')).toHaveTextContent(`?task=${uid(555)}`);
  expect(screen.getByTestId('location')).not.toHaveTextContent('note=');
});

it('restores the side modal, its task and the marked note from the URL, and clears them on close', () => {
  mountAt(`/?task=${uid(555)}&note=${uid(201)}&keep=1&notification=${uid(999)}`);
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveAttribute('data-task-id', uid(555));
  expect(dialog).toHaveAttribute('data-note-id', uid(201));
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  const search = new URLSearchParams(screen.getByTestId('location').textContent ?? '');
  expect(search.has('task')).toBe(false);
  expect(search.has('note')).toBe(false);
  expect(search.get('keep')).toBe('1');
});

it('ignores a note without a task and malformed ids in the URL', () => {
  mountAt(`/?note=${uid(201)}`);
  expect(screen.queryByRole('dialog')).toBeNull();
  cleanup();
  mountAt('/?task=junk&note=junk');
  expect(screen.queryByRole('dialog')).toBeNull();
  cleanup();
  mountAt(`/?task=${uid(555)}&note=junk`);
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(555));
  expect(screen.getByRole('dialog')).not.toHaveAttribute('data-note-id');
});

it('switching to another task or to a note drops the previous note from the URL', () => {
  taskMocks(task());
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mountAt(`/?task=${uid(555)}&note=${uid(201)}`);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Task 1' }));
  expect(screen.getByTestId('location')).toHaveTextContent(`?task=${uid(201)}`);
  expect(screen.getByTestId('location')).not.toHaveTextContent('note=');
});

it('links a project note, or one still loading, to the notes tab of the project page', () => {
  const projectNote = (type: 'note_mentioned' | 'task_note_added') => {
    const n = notification(1, type);
    n.context.taskTitle = null;
    return n;
  };
  vi.mocked(useNote).mockReturnValue(
    query({ data: { task: null } }) as unknown as ReturnType<typeof useNote>,
  );
  notifications({
    data: {
      items: [projectNote('task_note_added'), projectNote('note_mentioned')],
      unreadCount: 2,
    },
  });
  mount();
  const [added, mentioned] = screen.getAllByRole('listitem');
  expect(within(added!).getByText(/^A/).textContent).toBe('A note was added');
  for (const row of [added!, mentioned!])
    expect(within(row).getByRole('link', { name: 'note' })).toHaveAttribute(
      'href',
      `/projects/${uid(301)}?tab=notes&note=${uid(201)}`,
    );
  expect(screen.queryByRole('dialog')).toBeNull();
  cleanup();
  vi.mocked(useNote).mockReturnValue(
    query({ isPending: true }) as unknown as ReturnType<typeof useNote>,
  );
  mount();
  expect(screen.getAllByRole('link', { name: 'note' })).toHaveLength(2);
});

it('title click opens the editor and reads once without selecting; the rest of the row still selects', () => {
  taskMocks(task());
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  const link = summaryLinks(screen.getByRole('listitem'))[0]!;
  fireEvent.click(link);
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(201));
  expect(previewButtons()[0]).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('region', { name: 'Selected notification' })).toBeNull();
  expect(markReadAsync).toHaveBeenCalledTimes(1);
  expect(markReadAsync).toHaveBeenCalledWith(uid(101));
  expect(update).not.toHaveBeenCalled();

  fireEvent.click(previewButtons()[0]!);
  expect(previewButtons()[0]).toHaveAttribute('aria-expanded', 'true');
});

it('title click on an open or already read row neither toggles the detail nor re-reads', () => {
  taskMocks(task());
  const now = new Date().toISOString();
  const read = { ...notification(1), readAt: now, createdAt: now } as Notification;
  notifications({ data: { items: [read], unreadCount: 0 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  expect(previewButtons()[0]).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(summaryLinks(previewButtons()[0]!.closest('li')!)[0]!);
  expect(previewButtons()[0]).toHaveAttribute('aria-expanded', 'true');
  expect(markReadAsync).not.toHaveBeenCalled();
  expect(deleteNotification).not.toHaveBeenCalled();
});

it('renders hostile and long titles as escaped link text', () => {
  const hostile = '<img src=x onerror=alert(1)> ' + 'long'.repeat(40);
  const n = notification(1);
  n.context.taskTitle = hostile;
  notifications({ data: { items: [n], unreadCount: 1 } });
  mount();
  const link = summaryLinks(screen.getByRole('listitem'))[0]!;
  expect(link.textContent).toBe(hostile);
  expect(link.querySelector('img')).toBeNull();
  expect(link.closest('[class*="overflow-wrap"]')).not.toBeNull();
});

it('shows no description for a task that is no longer readable', () => {
  vi.mocked(useTask).mockImplementation((() =>
    query({
      data: task({ description: 'Stale description' }),
      error: new ApiClientError('FORBIDDEN', 403),
    })) as unknown as typeof useTask);
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  fireEvent.click(previewButtons()[0]!);
  expect(screen.queryByText('Stale description')).toBeNull();
  expect(screen.getByRole('alert')).toBeInTheDocument();
});
