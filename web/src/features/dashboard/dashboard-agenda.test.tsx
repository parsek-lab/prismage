import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Notification, Task } from 'shared';
import '@/i18n';
import i18n from '@/i18n';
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
  useTaskSchedule,
  useUpdateTask,
  useMoveTask,
} from '@/features/tasks/use-tasks';
import { useProjectsById } from '@/features/projects/use-projects';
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
  useTaskSchedule: vi.fn(),
}));
// Drag geometry does not exist in jsdom: keep the real context and sensors, and record what the
// agenda passes to them so a drop can be driven directly.
const dnd = vi.hoisted(() => ({
  context: null as null | {
    onDragEnd: (event: unknown) => void;
    accessibility: {
      announcements: Record<string, (event: unknown) => string | undefined>;
    };
  },
  droppables: [] as { id: string | number; disabled?: boolean }[],
}));
vi.mock('@dnd-kit/core', async (original) => {
  const actual = await original<typeof import('@dnd-kit/core')>();
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      dnd.context = props as unknown as NonNullable<typeof dnd.context>;
      return <actual.DndContext {...props} />;
    },
    useDroppable: (args: Parameters<typeof actual.useDroppable>[0]) => {
      dnd.droppables.push(args);
      return actual.useDroppable(args);
    },
  };
});
vi.mock('@/features/notes/use-notes', () => ({ useNote: vi.fn(), useNotes: vi.fn() }));
vi.mock('@/lib/use-invalidate', () => ({ useInvalidate: () => vi.fn() }));
vi.mock('@/features/mentions/use-mentionable', () => ({
  useMentionable: () => ({ data: undefined }),
}));
vi.mock('@/features/auth/use-me', () => ({ useMe: () => ({ data: null }) }));
vi.mock('@/features/tasks/new-task-bar', () => ({ NewTaskBar: () => null }));
vi.mock('@/features/projects/use-projects', () => ({ useProjectsById: vi.fn() }));
// The real editor is covered by the tasks feature; here only what the agenda passes to it matters.
vi.mock('@/features/tasks/task-sheet', () => ({
  TaskSheet: ({ id, close }: { id: string | null; close: () => void }) =>
    id ? <div role="dialog" data-task-id={id} onKeyDown={close} /> : null,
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
const scrollIntoView = vi.fn();

// Synthetic clock: Wed 18 Nov 2026 10:00 local. The shown week is Mon 16 – Sun 22 Nov.
const NOW = new Date(2026, 10, 18, 10, 0);

function task(over: Partial<Task> = {}): Task {
  return {
    id: uid(201),
    projectId: uid(301),
    projectName: 'Alpha',
    title: 'Fix export',
    status: 'todo',
    assignee: null,
    dueDate: '2026-11-18',
    durationMinutes: null,
    effort: { minutes: 0, unestimated: 1, ownIgnored: false },
    description: null,
    tags: [],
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

/**
 * `n` synthetic tasks with ids from `from`, all due on `dueDate`. They are read-only: the capped
 * list tests only need the rows and counts, and a writable row mounts a status select, a date
 * picker and two update hooks (about 15 ms each in jsdom, 3 s for 200 rows).
 */
const many = (n: number, dueDate: string | null, from = 1000) =>
  Array.from({ length: n }, (_, i) =>
    task({ id: uid(from + i), title: `Task ${from + i}`, dueDate, canWrite: false }),
  );

/** Per-ID task detail: found tasks are readable unless an error is set for the ID. */
function taskDetails(tasks: Task[], errors: Record<string, unknown> = {}) {
  vi.mocked(useTask).mockImplementation(((id: string | null) => {
    if (!id) return query({});
    const found = tasks.find((candidate) => candidate.id === id);
    return query({ data: found, error: errors[id] ?? null });
  }) as unknown as typeof useTask);
}

function taskList(state: object) {
  vi.mocked(useProjectTasks).mockReturnValue(
    query(state) as unknown as ReturnType<typeof useProjectTasks>,
  );
}
const withTasks = (items: Task[]) => {
  taskList({ data: { items } });
  taskDetails(items);
};

const notification = (n: number, type: Notification['type'] = 'task_assigned'): Notification =>
  ({
    id: uid(100 + n),
    type,
    resourceType: type.startsWith('task') ? 'task' : 'project',
    resourceId: type.startsWith('task') ? uid(200 + n) : uid(300 + n),
    projectId: uid(300 + n),
    actor: { id: uid(1), name: 'Writer', email: 'w@example.com', avatarUrl: null },
    context: {
      projectName: `P${n}`,
      taskTitle: type.startsWith('task') ? `Task ${n}` : null,
      projectLevel: 'read',
    },
    payload: type === 'task_status_changed' ? { oldStatus: 'todo', newStatus: 'doing' } : {},
    readAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  }) as unknown as Notification;

function notifications(state: object) {
  vi.mocked(useNotifications).mockReturnValue(
    query(state) as unknown as ReturnType<typeof useNotifications>,
  );
}

function Search() {
  return <output data-testid="location">{useLocation().search}</output>;
}

function mount() {
  return render(
    <MemoryRouter>
      <DashboardPage />
      <Search />
    </MemoryRouter>,
  );
}

const strip = () => screen.getAllByRole('radio');
const radio = (name: RegExp | string) => screen.getByRole('radio', { name });
const heading = (name: RegExp | string) => screen.getByRole('heading', { name });
const group = (name: RegExp | string) => heading(name).closest('section')!;
/** The agenda row's title button; a notification title may carry the same name. */
const agendaRow = (name: string) =>
  screen
    .getAllByRole('button', { name })
    .find((button) => button.closest('li')?.id.startsWith('agenda-task-'))!;

beforeEach(() => {
  vi.setSystemTime(NOW);
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrollIntoView,
  });
  for (const key of ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture'])
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      value: key === 'hasPointerCapture' ? () => false : vi.fn(),
    });
  dnd.droppables.length = 0;
  withTasks([]);
  notifications({ data: { items: [], unreadCount: 0 } });
  vi.mocked(useNotification).mockReturnValue(
    query({}) as unknown as ReturnType<typeof useNotification>,
  );
  vi.mocked(useNote).mockReturnValue(query({}) as unknown as ReturnType<typeof useNote>);
  vi.mocked(useNotes).mockReturnValue(
    query({ data: { items: [] } }) as unknown as ReturnType<typeof useNotes>,
  );
  vi.mocked(useTaskAssets).mockReturnValue(
    query({ data: { items: [] } }) as unknown as ReturnType<typeof useTaskAssets>,
  );
  vi.mocked(useTaskSchedule).mockReturnValue(
    query({ data: undefined }) as unknown as ReturnType<typeof useTaskSchedule>,
  );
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
  vi.mocked(useMarkNotificationRead).mockReturnValue({
    mutate: vi.fn(),
    mutateAsync: vi.fn(() => new Promise<never>(() => {})),
    isPending: false,
    error: null,
  } as unknown as ReturnType<typeof useMarkNotificationRead>);
  vi.mocked(useMarkAllNotificationsRead).mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  } as unknown as ReturnType<typeof useMarkAllNotificationsRead>);
  vi.mocked(useDeleteNotification).mockReturnValue({
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    error: null,
  } as unknown as ReturnType<typeof useDeleteNotification>);
});

afterEach(async () => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
  await i18n.changeLanguage('en');
});

// ---------------------------------------------------------------- layout and headings (P2, P3)

it('lays out notifications, schedule and agenda in reading order with the B headings', () => {
  mount();
  const order = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
  expect(order).toEqual(['Notifications', 'Schedule · week of Nov 16, 2026', 'Agenda']);
  // The calendar opens on the week view; the month grid is behind the toggle.
  expect(screen.getByRole('button', { name: 'Week' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('group', { name: /^Days of November/ })).toBeNull();
  // Approved deviations: no per-status bars, no legend, no assignee or status on rows.
  expect(screen.queryByText(/legend|doing|done/i)).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.getByText(/Open tasks assigned to you, by due date/)).toBeInTheDocument();
});

// ---------------------------------------------------------------- the strip (P4, P8, P17)

it('shows seven day radios with full names; today is checked and flagged', () => {
  withTasks([
    task({ id: uid(1), title: 'Today A' }),
    task({ id: uid(2), title: 'Today B' }),
    task({ id: uid(3), title: 'Monday', dueDate: '2026-11-16' }),
  ]);
  mount();
  expect(strip()).toHaveLength(7);
  expect(screen.getByRole('radiogroup', { name: 'Days of the week of Nov 16, 2026' })).toBeTruthy();
  const today = radio('Wednesday, November 18, 2026: 2 tasks (2 To do), today');
  expect(today).toHaveAttribute('aria-checked', 'true');
  expect(today).toHaveAttribute('data-state', 'on');
  expect(strip().filter((r) => r.getAttribute('aria-checked') === 'true')).toHaveLength(1);
  // A past day with rows carries text and an icon, not only a color.
  const monday = radio('Monday, November 16, 2026: 1 task (1 To do), overdue tasks');
  expect(monday.querySelectorAll('[data-status="todo"]')).toHaveLength(1);
  expect(radio('Thursday, November 19, 2026: 0 tasks')).toBeInTheDocument();
});

it('shows only dates in the strip while the list loads or fails', () => {
  taskList({ isPending: true });
  mount();
  expect(strip()).toHaveLength(7);
  expect(radio('Monday, November 16, 2026')).toBeInTheDocument();
  expect(screen.queryByText('0')).toBeNull();
  expect(screen.getByText('Loading…')).toBeInTheDocument();
  cleanup();
  taskList({ error: new ApiClientError('INTERNAL_ERROR', 500), data: { items: [task()] } });
  mount();
  expect(strip()).toHaveLength(7);
  expect(screen.queryByText('0')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Fix export' })).toBeNull();
  expect(screen.queryByText('No tasks assigned to you.')).toBeNull();
  expect(screen.getAllByRole('alert')).toHaveLength(1);
});

it('shows the empty state with zero counts and no day groups for an empty list', () => {
  mount();
  expect(screen.getByText('No tasks assigned to you.')).toBeInTheDocument();
  expect(screen.queryByText('No tasks due.')).toBeNull();
  expect(screen.getByRole('radio', { name: /Monday, November 16, 2026: 0 tasks/ })).toBeTruthy();
});

// ---------------------------------------------------------------- completeness (P8, P9, H3)

it('X3: at the cap the boundary day is "at least", later days are "Not loaded", no false empty', () => {
  withTasks([
    ...many(150, '2026-11-01', 1000),
    ...many(10, '2026-11-16', 2000),
    ...many(40, '2026-11-19', 3000),
  ]);
  mount();
  expect(
    screen.getByText(
      /Only your first 200 open tasks by due date are loaded; tasks due on or after Nov 19, 2026 may be missing\./,
    ),
  ).toBeInTheDocument();
  expect(radio('Thursday, November 19, 2026: at least 40 tasks (40 To do)')).toBeInTheDocument();
  expect(radio('Friday, November 20, 2026: Not loaded')).toBeInTheDocument();
  // Earlier days are complete and really empty.
  expect(radio('Tuesday, November 17, 2026: 0 tasks')).toBeInTheDocument();
  // An empty complete day shows its header and count only, with no text of its own.
  expect(within(group(/^Tue, Nov 17$/)).getByText('0 tasks')).toBeInTheDocument();
  expect(group(/^Tue, Nov 17$/).querySelector('p')).toBeNull();
  expect(
    within(group(/^Fri, Nov 20$/)).getByText('Tasks for these dates were not loaded.'),
  ).toBeInTheDocument();
  expect(within(group(/^Fri, Nov 20$/)).queryByText('No tasks due.')).toBeNull();
  expect(within(group('Later')).getByText('Not loaded')).toBeInTheDocument();
  expect(within(group('No due date')).getByText('Not loaded')).toBeInTheDocument();
  expect(within(group('Overdue')).getByText('150 tasks')).toBeInTheDocument();
  expect(within(radio(/Friday/)).getByText('–')).toBeInTheDocument();
  const boundary = radio(/Thursday/);
  expect(boundary.querySelectorAll('[data-status]')).toHaveLength(4);
  expect(within(boundary).getByText('+')).toBeInTheDocument();
});

it('shows no banner and complete counts below the cap', () => {
  withTasks(many(150, '2026-11-17'));
  mount();
  expect(screen.queryByText(/Only your first/)).toBeNull();
  expect(
    radio('Tuesday, November 17, 2026: 150 tasks (150 To do), overdue tasks'),
  ).toBeInTheDocument();
  expect(screen.queryByText('Not loaded')).toBeNull();
});

it('X10: an unordered response at the cap is all incomplete with only the unordered banner', () => {
  withTasks([...many(100, '2026-11-20', 1000), ...many(100, '2026-11-17', 2000)]);
  mount();
  expect(screen.getByText('The task list may be incomplete.')).toBeInTheDocument();
  expect(screen.queryByText(/Only your first/)).toBeNull();
  expect(
    radio('Tuesday, November 17, 2026: at least 100 tasks (100 To do), overdue tasks'),
  ).toBeInTheDocument();
  expect(radio('Monday, November 16, 2026: Not loaded')).toBeInTheDocument();
});

it('a task due when all dated tasks are loaded at the cap names the undated gap', () => {
  withTasks([...many(150, '2026-11-18', 1000), ...many(50, null, 2000)]);
  mount();
  expect(
    screen.getByText('All dated tasks are loaded; some tasks without a due date may be missing.'),
  ).toBeInTheDocument();
  expect(radio('Wednesday, November 18, 2026: 150 tasks (150 To do), today')).toBeInTheDocument();
  expect(within(group('No due date')).getByText('at least 50 tasks')).toBeInTheDocument();
});

// ---------------------------------------------------------------- navigation (P5, P6, P7, P15)

it('navigates weeks without any query change, write or URL change', () => {
  withTasks([task({ id: uid(1), title: 'Later task', dueDate: '2026-11-25' })]);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
  expect(heading(/^Schedule · week of Nov 23, 2026/)).toBeInTheDocument();
  // Today is outside the shown week: the day is the new Monday and Today has its own group.
  expect(radio(/^Monday, November 23, 2026/)).toHaveAttribute('aria-checked', 'true');
  expect(radio('Wednesday, November 25, 2026: 1 task (1 To do)')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Today · Wed, Nov 18' })).toBeInTheDocument();
  expect(
    screen.getByText('Schedule · week of Nov 23, 2026', { selector: '[aria-live] *, [aria-live]' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
  fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
  expect(heading(/^Schedule · week of Nov 9, 2026/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'This week' }));
  expect(heading(/^Schedule · week of Nov 16, 2026/)).toBeInTheDocument();
  expect(radio(/^Wednesday, November 18, 2026/)).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('button', { name: 'This week' })).toBeDisabled();
  expect(screen.getByTestId('location')).toHaveTextContent('');
  expect(update).not.toHaveBeenCalled();
  for (const call of vi.mocked(useProjectTasks).mock.calls)
    expect(call).toEqual([undefined, 'me', false, { statuses: ['todo', 'doing', 'blocked'] }]);
});

it('selecting a day scrolls its group to the top once and keeps focus on the strip', () => {
  withTasks([task({ id: uid(1), title: 'Friday task', dueDate: '2026-11-20' })]);
  const view = mount();
  expect(scrollIntoView).not.toHaveBeenCalled();
  const friday = radio(/^Friday, November 20, 2026/);
  friday.focus();
  fireEvent.click(friday);
  expect(friday).toHaveAttribute('aria-checked', 'true');
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById('agenda-day-2026-11-20'));
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
  expect(document.activeElement).toBe(friday);
  // A rerender (or any refetch) repeats nothing; re-clicking the selected day keeps it selected.
  view.rerender(
    <MemoryRouter>
      <DashboardPage />
      <Search />
    </MemoryRouter>,
  );
  fireEvent.click(friday);
  expect(friday).toHaveAttribute('aria-checked', 'true');
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
});

it('keeps the week, day and open task editor across a rerender and a list refetch', () => {
  const items = [task({ id: uid(1), title: 'Keep me', dueDate: '2026-11-25' })];
  withTasks(items);
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
  fireEvent.click(screen.getByRole('button', { name: 'Keep me' }));
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(1));
  withTasks([...items]);
  view.rerender(
    <MemoryRouter>
      <DashboardPage />
      <Search />
    </MemoryRouter>,
  );
  expect(heading(/^Schedule · week of Nov 23, 2026/)).toBeInTheDocument();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('moves focus between days with the arrows, Home and End, and selects only on Enter or click', async () => {
  mount();
  const wednesday = radio(/^Wednesday/);
  // Roving focus: the focused day is the only day radio in the tab sequence.
  act(() => wednesday.focus());
  expect(strip().filter((r) => r.tabIndex === 0)).toEqual([wednesday]);
  expect(strip().filter((r) => r.tabIndex === -1)).toHaveLength(6);
  fireEvent.keyDown(wednesday, { key: 'ArrowRight' });
  await waitFor(() => expect(document.activeElement).toBe(radio(/^Thursday/)));
  expect(wednesday).toHaveAttribute('aria-checked', 'true');
  fireEvent.keyDown(document.activeElement!, { key: 'End' });
  await waitFor(() => expect(document.activeElement).toBe(radio(/^Sunday/)));
  fireEvent.keyDown(document.activeElement!, { key: 'Home' });
  await waitFor(() => expect(document.activeElement).toBe(radio(/^Monday/)));
  expect(wednesday).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(document.activeElement!);
  expect(radio(/^Monday/)).toHaveAttribute('aria-checked', 'true');
});

// ---------------------------------------------------------------- rows and the task editor

it('opens the task editor for the clicked row without navigating or writing', () => {
  withTasks([task({ id: uid(1), title: 'Alpha task' }), task({ id: uid(2), title: 'Beta task' })]);
  mount();
  expect(screen.queryByRole('dialog')).toBeNull();
  const title = screen.getByRole('button', { name: 'Alpha task' });
  expect(title).toHaveAttribute('aria-haspopup', 'dialog');
  expect(title).not.toHaveAttribute('aria-expanded');
  expect(title).not.toHaveAttribute('aria-current');
  fireEvent.click(title);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(1));
  // A plain click does not select or highlight the row, and never navigates or writes.
  expect(title).not.toHaveAttribute('aria-current');
  expect(title.closest('li')).not.toHaveClass('bg-muted');
  expect(screen.getByTestId('location')).toHaveTextContent(`?task=${uid(1)}`);
  expect(update).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: /^Selected task/ })).toBeNull();
});

it('closing the task editor leaves the dashboard as it was', () => {
  withTasks([task({ id: uid(1), title: 'Alpha task', dueDate: '2026-11-25' })]);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
  fireEvent.click(radio(/^Thursday, November 26, 2026/));
  fireEvent.click(screen.getByRole('button', { name: 'Alpha task' }));
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(heading(/^Schedule · week of Nov 23, 2026/)).toBeInTheDocument();
  expect(radio(/^Thursday, November 26, 2026/)).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('button', { name: 'Alpha task' })).toBeInTheDocument();
  expect(screen.getByTestId('location')).toHaveTextContent('');
});

it('never nests interactive elements with an open task editor and an open notification', () => {
  const items = [task({ id: uid(201), title: 'Fix export' })];
  withTasks(items);
  notifications({ data: { items: [notification(1)], unreadCount: 1 } });
  mount();
  fireEvent.click(screen.getAllByRole('button', { name: /^Preview / })[0]!);
  expect(document.querySelector('button button, button a, a button, a a')).toBeNull();
  fireEvent.click(agendaRow('Fix export'));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(document.querySelector('button button, button a, a button, a a')).toBeNull();
});

it('shares one task editor between agenda rows and notification titles', () => {
  const items = [
    task({ id: uid(5), title: 'Other task' }),
    task({ id: uid(201), title: 'Fix export' }),
  ];
  withTasks(items);
  notifications({
    data: { items: [{ ...notification(1), resourceId: uid(201) }], unreadCount: 1 },
  });
  mount();
  fireEvent.click(agendaRow('Other task'));
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(5));
  fireEvent.click(screen.getByRole('button', { name: 'Task 1' }));
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(201));
  expect(screen.getByTestId('location')).toHaveTextContent(`?task=${uid(201)}`);
});

it('wraps long titles in rows without overflow classes', () => {
  const longName = 'P'.repeat(120);
  const items = [task({ id: uid(1), title: 'x'.repeat(200), projectName: longName })];
  withTasks(items);
  mount();
  const title = screen.getByRole('button', { name: 'x'.repeat(200) });
  expect(title).toHaveClass('[overflow-wrap:anywhere]', 'max-w-full');
  expect(title.closest('li')).toHaveClass('min-w-0');
});

it('marks overdue rows and groups with text, not only color', () => {
  withTasks([
    task({ id: uid(1), title: 'Old', dueDate: '2026-10-01' }),
    task({ id: uid(2), title: 'Earlier this week', dueDate: '2026-11-16' }),
    task({ id: uid(3), title: 'Due today', dueDate: '2026-11-18' }),
    task({ id: uid(4), title: 'Soon', dueDate: '2026-11-20' }),
  ]);
  mount();
  const overdueOf = (title: string) =>
    within(screen.getByRole('button', { name: title }).closest('li')!).queryByText('Overdue');
  expect(overdueOf('Old')).toBeInTheDocument();
  expect(overdueOf('Earlier this week')).toBeInTheDocument();
  expect(overdueOf('Due today')).toBeNull();
  expect(overdueOf('Soon')).toBeNull();
});

// ---------------------------------------------------------------- rollover (P16)

it('follows today across midnight, but keeps a week the user navigated to', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(2026, 10, 22, 23, 59, 30));
  withTasks([]);
  mount();
  expect(radio(/^Sunday, November 22, 2026/)).toHaveAttribute('aria-checked', 'true');
  act(() => {
    vi.advanceTimersByTime(31_000);
  });
  // Today moved to Monday of the next week, and the followed view moved with it.
  expect(heading(/^Schedule · week of Nov 23, 2026/)).toBeInTheDocument();
  expect(radio(/^Monday, November 23, 2026/)).toHaveAttribute('aria-checked', 'true');
});

it('keeps a navigated week and day when the local day changes', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(2026, 10, 22, 23, 59, 30));
  withTasks([task({ id: uid(1), title: 'Old week', dueDate: '2026-11-17' })]);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
  act(() => {
    vi.advanceTimersByTime(31_000);
  });
  expect(heading(/^Schedule · week of Nov 9, 2026/)).toBeInTheDocument();
  expect(radio(/^Monday, November 9, 2026/)).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('heading', { name: 'Today · Mon, Nov 23' })).toBeInTheDocument();
});

// ---------------------------------------------------------------- undated shortcut

it('links the agenda title to the undated group, focusing its heading without touching the URL', () => {
  withTasks([
    task({ id: uid(1), title: 'Today A' }),
    task({ id: uid(2), title: 'U1', dueDate: null }),
    task({ id: uid(3), title: 'U2', dueDate: null }),
  ]);
  mount();
  const link = screen.getByRole('link', { name: '2 tasks without a due date' });
  fireEvent.click(link);
  const target = heading('No due date');
  expect(document.activeElement).toBe(target);
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(target);
  expect(screen.getByTestId('location')).toHaveTextContent('');
});

it('shows no undated link when every task has a due date', () => {
  withTasks([task({ id: uid(1), title: 'Today A' })]);
  mount();
  expect(screen.queryByRole('link', { name: /without a due date/ })).toBeNull();
});

// ---------------------------------------------------------------- Italian (P19)

it('renders Italian weekday labels, plural counts and copy', async () => {
  await i18n.changeLanguage('it');
  withTasks([
    task({ id: uid(1), title: 'Uno' }),
    task({ id: uid(2), title: 'Due' }),
    task({ id: uid(3), title: 'Lunedì', dueDate: '2026-11-16' }),
  ]);
  mount();
  expect(
    screen.getByRole('heading', { name: /^Programma · settimana del 16 nov 2026$/ }),
  ).toBeInTheDocument();
  expect(radio('mercoledì 18 novembre 2026: 2 attività (2 Da fare), oggi')).toBeInTheDocument();
  expect(
    radio('lunedì 16 novembre 2026: 1 attività (1 Da fare), attività scadute'),
  ).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Oggi · mer 18 nov' })).toBeInTheDocument();
  expect(screen.getByText('Scaduta')).toBeInTheDocument();
  expect(screen.getAllByText('Nessuna stima').length).toBeGreaterThan(0);
});

// ---------------------------------------------------------------- notification link (N1–N5)

const linked = (n = 1) => ({ ...notification(n), resourceId: uid(201) });

function openFirstNotification() {
  fireEvent.click(screen.getAllByRole('button', { name: /^Preview / })[0]!);
}

it('N1: shows the detail-only agenda link for a readable, dated, listed task and highlights its row', () => {
  const items = [task({ id: uid(201), title: 'Fix export', dueDate: '2026-12-03' })];
  withTasks(items);
  notifications({ data: { items: [linked()], unreadCount: 1 } });
  mount();
  // Not on the closed row.
  expect(screen.queryByRole('button', { name: /Show in agenda/ })).toBeNull();
  openFirstNotification();
  fireEvent.click(screen.getByRole('button', { name: 'Show in agenda (Dec 3, 2026)' }));
  expect(heading(/^Schedule · week of Nov 30, 2026/)).toBeInTheDocument();
  expect(radio(/^Thursday, December 3, 2026/)).toHaveAttribute('aria-checked', 'true');
  const row = agendaRow('Fix export');
  expect(row).toHaveAttribute('aria-current', 'true');
  expect(row.closest('li')).toHaveClass('bg-muted');
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(
    document.getElementById(`agenda-task-${uid(201)}`),
  );
  expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(update).not.toHaveBeenCalled();
  expect(screen.getByTestId('location')).toHaveTextContent('');
});

it('N2: hides the link for a missing or forbidden task', () => {
  const items = [task({ id: uid(201), title: 'Fix export' })];
  taskList({ data: { items } });
  taskDetails([], {});
  notifications({ data: { items: [linked()], unreadCount: 1 } });
  mount();
  openFirstNotification();
  expect(screen.queryByRole('button', { name: /Show in agenda/ })).toBeNull();
  cleanup();
  taskDetails(items, { [uid(201)]: new ApiClientError('FORBIDDEN', 403) });
  notifications({ data: { items: [linked()], unreadCount: 1 } });
  mount();
  openFirstNotification();
  expect(screen.queryByRole('button', { name: /Show in agenda/ })).toBeNull();
});

it('N3: hides the link for an undated task or one that is not in the loaded list', () => {
  const undated = task({ id: uid(201), dueDate: null });
  taskList({ data: { items: [undated] } });
  taskDetails([undated]);
  notifications({ data: { items: [linked()], unreadCount: 1 } });
  mount();
  openFirstNotification();
  expect(screen.queryByRole('button', { name: /Show in agenda/ })).toBeNull();
  cleanup();
  const dated = task({ id: uid(201) });
  taskList({ data: { items: [] } });
  taskDetails([dated]);
  mount();
  openFirstNotification();
  expect(screen.queryByRole('button', { name: /Show in agenda/ })).toBeNull();
});

it('N4: hides the link for note and project notifications', () => {
  const items = [task({ id: uid(201) })];
  withTasks(items);
  notifications({
    data: {
      items: [
        notification(1, 'project_shared'),
        { ...notification(2, 'note_mentioned'), resourceType: 'note' } as Notification,
      ],
      unreadCount: 2,
    },
  });
  mount();
  for (const row of screen.getAllByRole('button', { name: /^Preview / })) {
    fireEvent.click(row);
    expect(screen.queryByRole('button', { name: /Show in agenda/ })).toBeNull();
  }
});

it('N5: hides the link when the task detail or the list is stale after an error', () => {
  const items = [task({ id: uid(201) })];
  taskList({ data: { items } });
  taskDetails(items, { [uid(201)]: new Error('down') });
  notifications({ data: { items: [linked()], unreadCount: 1 } });
  mount();
  openFirstNotification();
  expect(screen.queryByRole('button', { name: /Show in agenda/ })).toBeNull();
  cleanup();
  taskList({ data: { items }, error: new Error('down') });
  taskDetails(items);
  mount();
  openFirstNotification();
  expect(screen.queryByRole('button', { name: /Show in agenda/ })).toBeNull();
});

// ---------------------------------------------------------------- range boundaries

it('shows the last storable week for a task due 9999-12-31 and disables Next', () => {
  const last = task({ id: uid(201), title: 'Far future', dueDate: '9999-12-31' });
  withTasks([last]);
  notifications({ data: { items: [linked()], unreadCount: 1 } });
  mount();
  openFirstNotification();
  fireEvent.click(screen.getByRole('button', { name: /^Show in agenda/ }));
  expect(strip()).toHaveLength(7);
  expect(radio(/^Friday, December 31, 9999: 1 task/)).toHaveAttribute('aria-checked', 'true');
  // The week ends on the canonical derived days of year 10000.
  expect(radio(/^Saturday, January 1, 10000: 0 tasks/)).toBeInTheDocument();
  expect(radio(/^Sunday, January 2, 10000: 0 tasks/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Next week' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Previous week' })).toBeEnabled();
  expect(agendaRow('Far future')).toHaveAttribute('aria-current', 'true');
  // Explicit day requests find anchors with "+" in them by ID, never by selector.
  fireEvent.click(radio(/^Saturday, January 1, 10000/));
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(
    document.getElementById('agenda-day-+010000-01-01'),
  );
  expect(document.getElementById('agenda-day-+010000-01-01')).not.toBeNull();
  // No lexical ordering: nothing is flagged overdue in a future week.
  expect(screen.queryByText('Overdue')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
  expect(screen.getByRole('radio', { name: /^Saturday, January 1, 10000/ })).toBeInTheDocument();
});

it('shows the first storable week for a task due 0001-01-03 and disables Previous', () => {
  const first = task({ id: uid(201), title: 'Year one', dueDate: '0001-01-03' });
  withTasks([first]);
  notifications({ data: { items: [linked()], unreadCount: 1 } });
  mount();
  openFirstNotification();
  fireEvent.click(screen.getByRole('button', { name: /^Show in agenda/ }));
  expect(radio(/^Wednesday, January 3, 1: 1 task/)).toHaveAttribute('aria-checked', 'true');
  expect(radio(/^Monday, January 1, 1/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Previous week' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Next week' })).toBeEnabled();
  expect(agendaRow('Year one')).toHaveAttribute('aria-current', 'true');
});

// ---------------------------------------------------------------- drag to another day

const drop = (id: string, over: string | null) =>
  act(() => dnd.context!.onDragEnd({ active: { id }, over: over ? { id: over } : null }));

it('dropping a task on another day sends only that due date through the task update', () => {
  withTasks([task({ id: uid(1), title: 'Alpha task', dueDate: '2026-11-18' })]);
  mount();
  drop(uid(1), '2026-11-20');
  expect(update).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith({ id: uid(1), dueDate: '2026-11-20' }, expect.anything());
  expect(screen.getByTestId('location')).toHaveTextContent('');
});

it('dropping on the same day, outside any day or on an unknown task does nothing', () => {
  withTasks([task({ id: uid(1), title: 'Alpha task', dueDate: '2026-11-18' })]);
  mount();
  drop(uid(1), '2026-11-18');
  drop(uid(1), null);
  drop(uid(99), '2026-11-20');
  expect(update).not.toHaveBeenCalled();
});

it('only today and future day groups are drop targets; past days and other groups are not', () => {
  withTasks([
    task({ id: uid(1), title: 'Old', dueDate: '2026-10-01' }),
    task({ id: uid(2), title: 'Undated', dueDate: null }),
    task({ id: uid(3), title: 'Later', dueDate: '2027-03-01' }),
    task({ id: uid(4), title: 'Today', dueDate: '2026-11-18' }),
  ]);
  mount();
  const enabled = dnd.droppables.filter((d) => !d.disabled).map((d) => d.id);
  // Wed 18 – Sun 22 Nov; Mon and Tue are past, so they and the other three groups are disabled.
  expect(new Set(enabled)).toEqual(new Set([18, 19, 20, 21, 22].map((day) => `2026-11-${day}`)));
  expect(dnd.droppables.filter((d) => d.disabled)).toHaveLength(5);
  expect(new Set(dnd.droppables.map((d) => d.id)).size).toBe(10);
});

it('drops on a past day send nothing', () => {
  withTasks([task({ id: uid(1), title: 'Alpha task', dueDate: '2026-11-18' })]);
  mount();
  // A disabled target is never reported as `over`; a stray event for a past day must not write.
  expect(dnd.droppables.some((d) => d.id === '2026-11-16')).toBe(false);
  drop(uid(1), null);
  expect(update).not.toHaveBeenCalled();
});

it.each([
  ['Overdue', 'border-destructive'],
  [/^Mon, Nov 16$/, 'border-destructive'],
  [/^Today · Wed, Nov 18$/, 'border-status-on-hold'],
  [/^Fri, Nov 20$/, 'border-status-active'],
  ['Later', 'border-status-active'],
] as const)('colours the %s group border by its time state', (name, expected) => {
  withTasks([
    task({ id: uid(1), title: 'Old', dueDate: '2026-10-01' }),
    task({ id: uid(2), title: 'Later', dueDate: '2027-03-01' }),
  ]);
  mount();
  expect(group(name)).toHaveClass(expected);
});

it('keeps the undated group border neutral', () => {
  withTasks([task({ id: uid(2), title: 'Undated', dueDate: null })]);
  mount();
  const undated = group('No due date');
  expect(undated).toHaveClass('border');
  expect(undated.className).not.toMatch(/border-(destructive|status)/);
});

it('colours the groups of another week and the today group relative to local today', () => {
  withTasks([task({ id: uid(1), title: 'Alpha task' })]);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
  expect(group(/^Today · Wed, Nov 18$/)).toHaveClass('border-status-on-hold');
  expect(group(/^Tue, Nov 24$/)).toHaveClass('border-status-active');
  fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
  fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
  expect(group(/^Tue, Nov 10$/)).toHaveClass('border-destructive');
});

it('offers the drag grip only for writable tasks, and the title still opens the editor', () => {
  withTasks([
    task({ id: uid(1), title: 'Writable' }),
    task({ id: uid(2), title: 'Read only', canWrite: false }),
  ]);
  mount();
  expect(
    screen.getByRole('button', { name: 'Reorder Writable or move it to another day' }),
  ).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Read only (to|or)/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Read only' }));
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(2));
  fireEvent.click(screen.getByRole('button', { name: 'Writable', hidden: true }));
  expect(screen.getByRole('dialog')).toHaveAttribute('data-task-id', uid(1));
  expect(update).not.toHaveBeenCalled();
  // The grip is its own control, never nested in the title button.
  expect(document.querySelector('button button')).toBeNull();
});

it('announces a keyboard drag with the task title and the day', () => {
  withTasks([task({ id: uid(1), title: 'Alpha task' })]);
  mount();
  const grip = screen.getByRole('button', { name: 'Reorder Alpha task or move it to another day' });
  expect(grip).toHaveAttribute('aria-roledescription', 'sortable');
  fireEvent.keyDown(grip, { code: 'Space', key: ' ' });
  // The keyboard pick-up reaches the agenda's context: the overlay shows the dragged title.
  expect(screen.getAllByText('Alpha task')).toHaveLength(2);
  const { announcements } = dnd.context!.accessibility;
  expect(announcements.onDragStart!({ active: { id: uid(1) } })).toBe('Picked up Alpha task.');
  expect(announcements.onDragOver!({ active: { id: uid(1) }, over: { id: '2026-11-20' } })).toBe(
    'Alpha task is over Fri, Nov 20.',
  );
  expect(announcements.onDragEnd!({ active: { id: uid(1) }, over: { id: '2026-11-20' } })).toBe(
    'Dropped Alpha task on Fri, Nov 20; its due date is being changed.',
  );
  expect(announcements.onDragEnd!({ active: { id: uid(1) }, over: { id: '2026-11-18' } })).toBe(
    'Dropped Alpha task; its due date did not change.',
  );
  expect(announcements.onDragCancel!({ active: { id: uid(1) } })).toBe(
    'Move of Alpha task cancelled.',
  );
  expect(document.body).toHaveTextContent('Press Space or Enter to pick up the task');
});

// ---------------------------------------------------------------- reorder within a group

it('reorders within a day, past days included, sending the task now after the moved one', () => {
  withTasks([
    task({ id: uid(1), title: 'A', dueDate: '2026-11-20' }),
    task({ id: uid(2), title: 'B', dueDate: '2026-11-20' }),
    task({ id: uid(3), title: 'C', dueDate: '2026-11-20' }),
    task({ id: uid(4), title: 'X', dueDate: '2026-11-16' }),
    task({ id: uid(5), title: 'Y', dueDate: '2026-11-16' }),
  ]);
  mount();
  drop(uid(1), uid(3));
  drop(uid(3), uid(1));
  drop(uid(1), uid(2));
  drop(uid(5), uid(4));
  expect(rank.mock.calls.map(([input]) => input)).toEqual([
    { id: uid(1), beforeId: null },
    { id: uid(3), beforeId: uid(1) },
    { id: uid(1), beforeId: uid(3) },
    { id: uid(5), beforeId: uid(4) },
  ]);
  drop(uid(1), uid(1));
  expect(rank).toHaveBeenCalledTimes(4);
  expect(update).not.toHaveBeenCalled();
});

it('reorders undated tasks among themselves', () => {
  withTasks([
    task({ id: uid(1), title: 'U1', dueDate: null }),
    task({ id: uid(2), title: 'U2', dueDate: null }),
  ]);
  mount();
  expect(
    screen.getByRole('button', { name: 'Reorder U1 or move it to another day' }),
  ).toBeInTheDocument();
  drop(uid(2), uid(1));
  drop(uid(1), uid(2));
  expect(rank.mock.calls.map(([input]) => input)).toEqual([
    { id: uid(2), beforeId: uid(1) },
    { id: uid(1), beforeId: null },
  ]);
  expect(update).not.toHaveBeenCalled();
});

it('dropping on a row of another day changes the due date, never the order', () => {
  withTasks([
    task({ id: uid(1), title: 'Today task', dueDate: '2026-11-18' }),
    task({ id: uid(2), title: 'Friday task', dueDate: '2026-11-20' }),
    task({ id: uid(3), title: 'Past task', dueDate: '2026-11-16' }),
    task({ id: uid(4), title: 'Undated', dueDate: null }),
  ]);
  mount();
  drop(uid(1), uid(2));
  expect(update).toHaveBeenCalledWith({ id: uid(1), dueDate: '2026-11-20' }, expect.anything());
  // A past day and the undated group are not drop targets, through their rows either.
  drop(uid(2), uid(3));
  drop(uid(2), uid(4));
  expect(update).toHaveBeenCalledTimes(1);
  expect(rank).not.toHaveBeenCalled();
});

it('does not reorder groups that mix dates', () => {
  withTasks([
    task({ id: uid(1), title: 'Old one', dueDate: '2026-10-01' }),
    task({ id: uid(2), title: 'Old two', dueDate: '2026-10-02' }),
    task({ id: uid(3), title: 'Later one', dueDate: '2027-03-01' }),
    task({ id: uid(4), title: 'Later two', dueDate: '2027-03-02' }),
  ]);
  mount();
  expect(screen.getByRole('button', { name: 'Move Old one to another day' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Move Later one to another day' })).toBeInTheDocument();
  drop(uid(2), uid(1));
  drop(uid(4), uid(3));
  expect(rank).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  const { announcements } = dnd.context!.accessibility;
  expect(announcements.onDragEnd!({ active: { id: uid(2) }, over: { id: uid(1) } })).toBe(
    'Dropped Old two; its due date did not change.',
  );
});

it('announces a reorder within the group', () => {
  withTasks([
    task({ id: uid(1), title: 'A', dueDate: '2026-11-20' }),
    task({ id: uid(2), title: 'B', dueDate: '2026-11-20' }),
    task({ id: uid(3), title: 'Today task', dueDate: '2026-11-18' }),
  ]);
  mount();
  const { announcements } = dnd.context!.accessibility;
  expect(announcements.onDragOver!({ active: { id: uid(1) }, over: { id: uid(2) } })).toBe(
    'A is over B.',
  );
  expect(announcements.onDragEnd!({ active: { id: uid(1) }, over: { id: uid(2) } })).toBe(
    'Dropped A; its position in the group is being changed.',
  );
  // Over a row of another day, the day is announced.
  expect(announcements.onDragOver!({ active: { id: uid(3) }, over: { id: uid(2) } })).toBe(
    'Today task is over Fri, Nov 20.',
  );
  expect(announcements.onDragEnd!({ active: { id: uid(3) }, over: { id: uid(2) } })).toBe(
    'Dropped Today task on Fri, Nov 20; its due date is being changed.',
  );
});

it('shows the update error and leaves the task on its day', () => {
  withTasks([task({ id: uid(1), title: 'Alpha task', dueDate: '2026-11-18' })]);
  vi.mocked(useUpdateTask).mockReturnValue({
    mutate: update,
    isPending: false,
    error: new ApiClientError('FORBIDDEN', 403),
  } as unknown as ReturnType<typeof useUpdateTask>);
  mount();
  // The row's own date control shows the same hook error, so count the extra one from the drop.
  const before = screen.queryAllByRole('alert').length;
  drop(uid(1), '2026-11-20');
  expect(screen.getAllByRole('alert')).toHaveLength(before + 1);
  expect(
    within(group(/^Today · Wed, Nov 18$/)).getByRole('button', { name: 'Alpha task' }),
  ).toBeInTheDocument();
});

// ---------------------------------------------------------------- inline due date

it('edits a writable task due date in place without opening the editor', () => {
  withTasks([task({ id: uid(1), title: 'Alpha task', dueDate: '2026-11-18' })]);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Due date for Alpha task' }));
  fireEvent.click(
    document.querySelector<HTMLElement>('[role="gridcell"][data-day="2026-11-20"] button')!,
  );
  expect(update).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith({ id: uid(1), dueDate: '2026-11-20' }, expect.anything());
  expect(screen.queryByRole('dialog', { name: /./ })).toBeNull();
  expect(screen.queryByText('editor')).toBeNull();
  expect(document.querySelector('[data-task-id]')).toBeNull();
});

it('clears the due date through the picker', () => {
  withTasks([task({ id: uid(1), title: 'Alpha task', dueDate: '2026-11-18' })]);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Due date for Alpha task' }));
  fireEvent.click(screen.getByRole('button', { name: 'Clear due date' }));
  expect(update).toHaveBeenCalledWith({ id: uid(1), dueDate: null }, expect.anything());
});

it('shows a non-writable task due date as plain text', () => {
  withTasks([task({ id: uid(2), title: 'Read only', dueDate: '2026-11-18', canWrite: false })]);
  mount();
  expect(screen.queryByRole('button', { name: /^Due date for/ })).toBeNull();
  const row = screen.getByRole('button', { name: 'Read only' }).closest('li')!;
  expect(within(row).getByText(/^Nov 18, 2026/)).toBeInTheDocument();
});

it('keeps every row control in a compact row with no block element inside a paragraph', () => {
  withTasks([
    task({ id: uid(1), title: 'Old', dueDate: '2026-11-16', durationMinutes: 90 }),
    task({ id: uid(2), title: 'Read only', canWrite: false }),
  ]);
  mount();
  const row = screen.getByRole('button', { name: 'Old' }).closest('li')!;
  expect(row).toHaveClass('px-2', 'py-1.5');
  expect(
    within(row).getByRole('button', { name: 'Reorder Old or move it to another day' }),
  ).toBeInTheDocument();
  expect(within(row).getByRole('button', { name: 'Due date for Old' })).toBeInTheDocument();
  expect(within(row).getByText('Overdue')).toBeInTheDocument();
  expect(within(row).getByText('1.5 h')).toBeInTheDocument();
  expect(row.querySelector('.w-12.shrink-0')).not.toBeNull();
  expect(document.querySelector('p div, p p, p ul, p section, p [role="alert"]')).toBeNull();
});

// ---------------------------------------------------------------- month view

const month = () => fireEvent.click(screen.getByRole('button', { name: 'Month' }));
const dayRadio = (name: RegExp | string) => screen.getByRole('radio', { name });

it('switches between the week strip and the month grid', () => {
  mount();
  expect(strip()).toHaveLength(7);
  month();
  expect(screen.getByRole('button', { name: 'Month' })).toHaveAttribute('aria-pressed', 'true');
  expect(heading('Schedule · November 2026')).toBeInTheDocument();
  expect(screen.getByRole('radiogroup', { name: 'Days of November 2026' })).toBeInTheDocument();
  // Monday-first rows: Oct 26 – Dec 6 padding included (6 weeks), every day a labelled radio.
  expect(strip()).toHaveLength(42);
  expect(dayRadio(/^Monday, October 26, 2026/)).toBeInTheDocument();
  expect(dayRadio(/^Monday, November 30, 2026/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Next month' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Next week' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Week' }));
  expect(strip()).toHaveLength(7);
  expect(heading(/^Schedule · week of Nov 16, 2026/)).toBeInTheDocument();
});

it('marks today, the selected day and days with tasks from the loaded list', () => {
  withTasks([
    task({ id: uid(1), title: 'A', dueDate: '2026-11-03' }),
    task({ id: uid(2), title: 'B', dueDate: '2026-11-03' }),
    task({ id: uid(3), title: 'C', dueDate: '2026-11-25' }),
  ]);
  mount();
  month();
  const today = dayRadio(/^Wednesday, November 18, 2026: 0 tasks, today/);
  expect(today).toHaveAttribute('aria-checked', 'true');
  expect(today).toHaveClass('border-primary');
  const busy = dayRadio('Tuesday, November 3, 2026: 2 tasks (2 To do), overdue tasks');
  expect(busy.querySelectorAll('[data-status="todo"]')).toHaveLength(2);
  expect(
    dayRadio('Wednesday, November 25, 2026: 1 task (1 To do)').querySelectorAll('[data-status]'),
  ).toHaveLength(1);
  // A day outside the month is dimmed, not hidden.
  expect(dayRadio(/^Monday, October 26, 2026/)).toHaveClass('opacity-60');
});

it('shows the not-loaded mark for days the capped list may be missing', () => {
  withTasks(many(200, '2026-11-10'));
  mount();
  month();
  // At least four dots and a plus: the day may hold more than the capped list shows.
  const capped = dayRadio(/^Tuesday, November 10, 2026: at least 200 tasks/);
  expect(capped.querySelectorAll('[data-status]')).toHaveLength(4);
  expect(within(capped).getByText('+')).toBeInTheDocument();
  expect(
    within(dayRadio(/^Friday, November 20, 2026: Not loaded/)).getByText('–'),
  ).toBeInTheDocument();
});

it('navigates months without changing the agenda, with this month back to today', () => {
  withTasks([task({ id: uid(1), title: 'Dec task', dueDate: '2026-12-10' })]);
  mount();
  month();
  expect(screen.getByRole('button', { name: 'This month' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
  expect(heading('Schedule · December 2026')).toBeInTheDocument();
  expect(dayRadio(/^Thursday, December 10, 2026/).querySelectorAll('[data-status]')).toHaveLength(
    1,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
  fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
  expect(heading('Schedule · October 2026')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'This month' }));
  expect(heading('Schedule · November 2026')).toBeInTheDocument();
  // The agenda below still shows the week of the selected day.
  fireEvent.click(screen.getByRole('button', { name: 'Week' }));
  expect(heading(/^Schedule · week of Nov 16, 2026/)).toBeInTheDocument();
});

it('picking a day on the month grid moves the agenda to its week and day and scrolls to it', () => {
  withTasks([task({ id: uid(1), title: 'Dec task', dueDate: '2026-12-10' })]);
  mount();
  month();
  fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
  fireEvent.click(dayRadio(/^Thursday, December 10, 2026/));
  expect(dayRadio(/^Thursday, December 10, 2026/)).toHaveAttribute('aria-checked', 'true');
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(
    document.getElementById('agenda-day-2026-12-10'),
  );
  expect(screen.getByRole('button', { name: 'Dec task' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Week' }));
  expect(heading(/^Schedule · week of Dec 7, 2026/)).toBeInTheDocument();
  expect(radio(/^Thursday, December 10, 2026/)).toHaveAttribute('aria-checked', 'true');
  // Picking a padding day of the next month follows its month.
  month();
  fireEvent.click(dayRadio(/^Thursday, December 31, 2026/));
  fireEvent.click(dayRadio(/^Friday, January 1, 2027/));
  expect(heading('Schedule · January 2027')).toBeInTheDocument();
  expect(update).not.toHaveBeenCalled();
  expect(screen.getByTestId('location')).toHaveTextContent('');
});

it('shows dates only in the month grid while the list loads', () => {
  taskList({ isPending: true });
  mount();
  month();
  expect(dayRadio('Wednesday, November 18, 2026, today')).toBeInTheDocument();
});

// ---------------------------------------------------------------- statuses in the agenda

it('shows doing and blocked tasks next to to-do ones', () => {
  withTasks([
    task({ id: uid(1), title: 'Todo one', status: 'todo' }),
    task({ id: uid(2), title: 'Doing one', status: 'doing' }),
    task({ id: uid(3), title: 'Blocked one', status: 'blocked' }),
  ]);
  mount();
  for (const title of ['Todo one', 'Doing one', 'Blocked one'])
    expect(screen.getByRole('button', { name: title })).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Status for Doing one' })).toHaveTextContent('Doing');
  expect(screen.getByRole('combobox', { name: 'Status for Blocked one' })).toHaveTextContent(
    'Blocked',
  );
});

it('changes a writable task status in place without opening the editor', async () => {
  withTasks([task({ id: uid(1), title: 'Alpha task', status: 'todo' })]);
  mount();
  fireEvent.click(screen.getByRole('combobox', { name: 'Status for Alpha task' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Doing' }));
  expect(update).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith({ id: uid(1), status: 'doing' }, expect.anything());
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows a plain status badge, not a selector, for a non-writable task', () => {
  withTasks([task({ id: uid(2), title: 'Read only', status: 'doing', canWrite: false })]);
  mount();
  const row = screen.getByRole('button', { name: 'Read only' }).closest('li')!;
  expect(within(row).queryByRole('combobox')).toBeNull();
  expect(within(row).getByText('Doing')).toBeInTheDocument();
});

it('keeps the not-loaded text for an incomplete empty day and shows nothing for a complete one', () => {
  withTasks(many(200, '2026-11-17'));
  mount();
  expect(
    within(group(/^Fri, Nov 20$/)).getByText('Tasks for these dates were not loaded.'),
  ).toBeInTheDocument();
  expect(screen.queryByText('No tasks due.')).toBeNull();
});

// ---------------------------------------------------------------- weekends and status dots

it('fades Saturday and Sunday in the strip and the month grid, never weekdays or today', () => {
  mount();
  for (const name of [/^Saturday, November 21/, /^Sunday, November 22/])
    expect(radio(name)).toHaveClass('bg-muted/50', 'text-muted-foreground');
  for (const name of [/^Monday, November 16/, /^Wednesday, November 18/, /^Friday, November 20/])
    expect(radio(name).className).not.toMatch(/bg-muted\/50/);
  month();
  expect(dayRadio(/^Saturday, November 7/)).toHaveClass('bg-muted/50');
  expect(dayRadio(/^Sunday, November 8/)).toHaveClass('bg-muted/50');
  expect(dayRadio(/^Tuesday, November 10/).className).not.toMatch(/bg-muted\/50/);
});

it('does not fade today when it falls on a weekend', () => {
  vi.setSystemTime(new Date(2026, 10, 21, 10, 0));
  mount();
  const today = radio(/^Saturday, November 21, 2026.*today/);
  expect(today.className).not.toMatch(/bg-muted\/50/);
  expect(today).toHaveClass('border-primary');
});

it('fades weekend day groups in the agenda, not weekdays or the today group', () => {
  withTasks([task({ id: uid(1), title: 'Sat task', dueDate: '2026-11-21' })]);
  mount();
  const saturday = group(/^Sat, Nov 21$/);
  expect(saturday).toHaveClass('bg-muted/30');
  expect(within(saturday).getByRole('heading', { level: 3 }).parentElement).toHaveClass(
    'bg-muted/50',
    'text-muted-foreground',
  );
  expect(group(/^Fri, Nov 20$/).className).not.toMatch(/bg-muted\/30/);
  expect(group(/^Today · Wed, Nov 18$/).className).not.toMatch(/bg-muted\/30/);
  // The state border and the weekend fade coexist.
  expect(saturday).toHaveClass('border-status-active');
});

it('shows one status-coloured dot per task, in status order, with per-status counts in the label', () => {
  withTasks([
    task({ id: uid(1), title: 'B', status: 'blocked', dueDate: '2026-11-20' }),
    task({ id: uid(2), title: 'T', status: 'todo', dueDate: '2026-11-20' }),
    task({ id: uid(3), title: 'D', status: 'doing', dueDate: '2026-11-20' }),
    task({ id: uid(4), title: 'D2', status: 'doing', dueDate: '2026-11-20' }),
  ]);
  mount();
  const friday = radio('Friday, November 20, 2026: 4 tasks (1 To do, 2 Doing, 1 Blocked)');
  const dots = [...friday.querySelectorAll('[data-status]')];
  expect(dots.map((dot) => dot.getAttribute('data-status'))).toEqual([
    'todo',
    'doing',
    'doing',
    'blocked',
  ]);
  expect(dots[0]).toHaveClass('bg-task-status-todo');
  expect(dots[1]).toHaveClass('bg-task-status-doing');
  expect(dots[3]).toHaveClass('bg-task-status-blocked');
  expect(dots.every((dot) => dot.getAttribute('aria-hidden') === 'true')).toBe(true);
  expect(within(friday).queryByText('+')).toBeNull();
});

it('caps the dots at four and adds a plus for more tasks, in the strip and the month grid', () => {
  withTasks(many(6, '2026-11-20'));
  mount();
  const friday = radio(/^Friday, November 20, 2026: 6 tasks \(6 To do\)/);
  expect(friday.querySelectorAll('[data-status]')).toHaveLength(4);
  expect(within(friday).getByText('+')).toBeInTheDocument();
  month();
  const cell = dayRadio(/^Friday, November 20, 2026: 6 tasks/);
  expect(cell.querySelectorAll('[data-status]')).toHaveLength(4);
  expect(within(cell).getByText('+')).toBeInTheDocument();
});

it('keeps the not-loaded and at-least markers dot-compatible', () => {
  withTasks([...many(160, '2026-11-01', 1000), ...many(40, '2026-11-19', 3000)]);
  mount();
  const boundary = radio(/^Thursday, November 19, 2026: at least 40 tasks/);
  expect(boundary.querySelectorAll('[data-status]')).toHaveLength(4);
  expect(within(boundary).getByText('+')).toBeInTheDocument();
  const unknown = radio(/^Friday, November 20, 2026: Not loaded/);
  expect(unknown.querySelectorAll('[data-status]')).toHaveLength(0);
  expect(within(unknown).getByText('–')).toBeInTheDocument();
});

it('shows no dots for a complete empty day', () => {
  mount();
  expect(radio('Thursday, November 19, 2026: 0 tasks').querySelector('[data-status]')).toBeNull();
});

// ---------------------------------------------------------------- remembered calendar view

it('remembers the month view across a remount', () => {
  const view = mount();
  month();
  expect(localStorage.getItem('prismage-dashboard-calendar-view')).toBe('month');
  view.unmount();
  mount();
  expect(screen.getByRole('button', { name: 'Month' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('radiogroup', { name: 'Days of November 2026' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Week' }));
  expect(localStorage.getItem('prismage-dashboard-calendar-view')).toBe('week');
  cleanup();
  mount();
  expect(strip()).toHaveLength(7);
});

it.each([[null], ['year'], [''], ['Month']])(
  'starts on the week view for a missing or invalid stored value (%s)',
  (stored) => {
    if (stored !== null) localStorage.setItem('prismage-dashboard-calendar-view', stored);
    mount();
    expect(screen.getByRole('button', { name: 'Week' })).toHaveAttribute('aria-pressed', 'true');
    expect(strip()).toHaveLength(7);
  },
);

it('still works when the storage throws on every read and write', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  mount();
  expect(strip()).toHaveLength(7);
  month();
  expect(screen.getByRole('radiogroup', { name: 'Days of November 2026' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Week' }));
  expect(strip()).toHaveLength(7);
});
