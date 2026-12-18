import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Task, TaskRef, TaskStatus } from 'shared';
import '@/i18n';
import { api } from '@/lib/api';
import { TaskParentPicker } from './task-parent';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const projectId = '00000000-0000-4000-8000-000000000101';
const childId = '00000000-0000-4000-8000-000000000102';
const parentId = '00000000-0000-4000-8000-000000000103';
const crossProject: TaskRef = { id: parentId, title: 'Programme', projectName: 'Other project' };
const sameProject: TaskRef = { ...crossProject, projectName: 'Task features' };
const otherOption: TaskRef = {
  id: '00000000-0000-4000-8000-000000000104',
  title: 'Second parent',
  projectName: 'Task features',
};
const person = { id: childId, name: 'Member', email: 'member@example.test', avatarUrl: null };
const mockedApi = vi.mocked(api);
let refs: Map<string, TaskRef>;
let parentStatus: TaskStatus;
let failDetail: boolean;

function detail(ref: TaskRef): Task {
  return {
    ...ref,
    projectId,
    description: null,
    status: parentStatus,
    assignee: null,
    dueDate: null,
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
  };
}

async function response(path: string) {
  const id = /^\/tasks\/([\da-f-]+)$/.exec(path)?.[1];
  if (id) {
    if (failDetail) throw new Error('Parent unavailable');
    const ref = refs.get(id);
    if (!ref) throw new Error('Unknown parent');
    return detail(ref);
  }
  return { items: [sameProject, otherOption] };
}

function Location() {
  const location = useLocation();
  return <output aria-label="Location">{`${location.pathname}${location.search}`}</output>;
}

function mount({
  current = crossProject,
  initialValue = crossProject.id as string | null,
  canEdit = true,
  onOpenTask,
}: {
  current?: TaskRef | null;
  initialValue?: string | null;
  canEdit?: boolean;
  onOpenTask?: (id: string) => void;
} = {}) {
  if (current) refs.set(current.id, current);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Field() {
    const [value, setValue] = useState<string | null>(initialValue);
    return (
      <TaskParentPicker
        id="task-parent"
        taskId={childId}
        projectId={projectId}
        current={current}
        value={value}
        onChange={setValue}
        onOpenTask={onOpenTask}
        disabled={false}
        canEdit={canEdit}
      />
    );
  }
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/projects/${projectId}?tab=tasks&task=${childId}`]}>
        <Field />
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}
const optionsCalls = () =>
  mockedApi.mock.calls.filter(([path]) => path.startsWith('/tasks/parent-options'));
const expectNoWrites = () =>
  expect(mockedApi.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(
    true,
  );

beforeEach(() => {
  refs = new Map([crossProject, otherOption].map((ref) => [ref.id, ref]));
  parentStatus = 'doing';
  failDetail = false;
  mockedApi.mockReset();
  mockedApi.mockImplementation(response);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  for (const [name, value] of [
    ['scrollIntoView', vi.fn()],
    ['hasPointerCapture', () => false],
    ['setPointerCapture', vi.fn()],
    ['releasePointerCapture', vi.fn()],
  ] as const)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  for (const name of [
    'scrollIntoView',
    'hasPointerCapture',
    'setPointerCapture',
    'releasePointerCapture',
  ])
    Reflect.deleteProperty(HTMLElement.prototype, name);
});

it('shows status then the parent title link, with edit and unlink on the label row', async () => {
  mount();
  const link = await screen.findByRole('button', { name: 'Programme' });
  const row = link.parentElement!;
  expect(row).toHaveClass('items-baseline', 'gap-2');
  expect(link.previousElementSibling).toHaveTextContent('Doing');
  const label = screen.getByText('Belongs to');
  const header = label.parentElement!;
  expect(
    within(header)
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label')),
  ).toEqual(['Change parent', 'Remove parent']);
  expect(row.previousElementSibling).toBe(header);
  expect(header.contains(link)).toBe(false);
  expect(document.querySelector('.lucide-eye')).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Belongs to' })).toBeNull();
  expect(optionsCalls()).toHaveLength(0);
  expect(mockedApi).toHaveBeenCalledWith(`/tasks/${parentId}`);
});

it.each([
  ['todo', 'To do'],
  ['doing', 'Doing'],
  ['done', 'Done'],
  ['archived', 'Archived'],
] as const)(
  'reads the parent %s status instead of assuming the child status',
  async (status, label) => {
    parentStatus = status;
    mount();
    const link = await screen.findByRole('button', { name: 'Programme' });
    expect(link.previousElementSibling).toHaveTextContent(label);
  },
);

it('reuses the scoped chooser and resolves the newly selected parent', async () => {
  mount();
  await screen.findByRole('button', { name: 'Programme' });
  fireEvent.click(screen.getByRole('button', { name: 'Change parent' }));
  const list = await screen.findByRole('listbox');
  expect(await within(list).findByText('Programme — Task features')).toBeInTheDocument();
  expect(optionsCalls().map(([path]) => path)).toEqual([
    `/tasks/parent-options?taskId=${childId}&projectId=${projectId}`,
  ]);
  fireEvent.click(within(list).getByText('Second parent — Task features'));
  expect(await screen.findByRole('button', { name: 'Second parent' })).toBeInTheDocument();
  expect(mockedApi).toHaveBeenCalledWith(`/tasks/${otherOption.id}`);
  expectNoWrites();
});

it('unlinks only the local draft, leaving the empty chooser usable', async () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Remove parent' }));
  const chooser = await screen.findByRole('combobox', { name: 'Belongs to' });
  expect(chooser).toHaveTextContent('None');
  expect(screen.queryByRole('button', { name: 'Remove parent' })).toBeNull();
  fireEvent.click(chooser);
  const list = await screen.findByRole('listbox');
  fireEvent.click(await within(list).findByText('Programme — Task features'));
  expect(await screen.findByRole('button', { name: 'Programme' })).toBeInTheDocument();
  expectNoWrites();
});

it('opens the parent through its title using the existing handler', async () => {
  const onOpenTask = vi.fn();
  mount({ onOpenTask });
  fireEvent.click(await screen.findByRole('button', { name: 'Programme' }));
  expect(onOpenTask).toHaveBeenCalledWith(parentId);
  expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${childId}`);
  expectNoWrites();
});

it('uses the global deep link when no in-place handler is available', async () => {
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Programme' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Location')).toHaveTextContent(`/tasks?task=${parentId}`),
  );
  expectNoWrites();
});

it('keeps a read-only parent status and link without editing controls', async () => {
  mount({ canEdit: false });
  const link = await screen.findByRole('button', { name: 'Programme' });
  expect(link.previousElementSibling).toHaveTextContent('Doing');
  expect(screen.queryByRole('button', { name: 'Change parent' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Remove parent' })).toBeNull();
});

it('shows the empty chooser or None without fetching a nonexistent parent', () => {
  mount({ current: null, initialValue: null });
  expect(screen.getByRole('combobox', { name: 'Belongs to' })).toHaveTextContent('None');
  expect(mockedApi).not.toHaveBeenCalled();
  cleanup();
  mount({ current: null, initialValue: null, canEdit: false });
  expect(screen.getByText('None')).toBeInTheDocument();
  expect(screen.queryByRole('combobox')).toBeNull();
});

it('wraps long titles and keeps the status in its fixed-width column', async () => {
  const title = 'Long parent '.repeat(25);
  mount({ current: { ...crossProject, title } });
  const link = await screen.findByRole('button', { name: title.trim() });
  expect(link).toHaveClass(
    'min-w-0',
    'shrink',
    'whitespace-normal',
    'text-left',
    '[overflow-wrap:anywhere]',
  );
  expect(link.previousElementSibling).toHaveClass('w-14', 'shrink-0');
});

it('shows loading without inventing a parent status', async () => {
  mockedApi.mockImplementation(() => new Promise(() => {}));
  mount();
  expect(await screen.findByRole('status', { busy: true })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Programme' })).toBeNull();
  expect(screen.queryByText('To do')).toBeNull();
});

it('hides cached status and navigation after a failed parent refetch', async () => {
  const client = mount();
  await screen.findByRole('button', { name: 'Programme' });
  failDetail = true;
  await client.refetchQueries({ queryKey: ['tasks', 'detail', parentId], exact: true });
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Programme' })).toBeNull();
  expect(screen.queryByText('Doing')).toBeNull();
  expect(screen.getByRole('button', { name: 'Remove parent' })).toBeInTheDocument();
});

it('keeps the parent row when only candidate loading fails', async () => {
  mockedApi.mockImplementation((path) =>
    path.startsWith('/tasks/parent-options')
      ? Promise.reject(new Error('Candidates unavailable'))
      : response(path),
  );
  mount();
  await screen.findByRole('button', { name: 'Programme' });
  fireEvent.click(screen.getByRole('button', { name: 'Change parent' }));
  expect(await screen.findByText('The request failed. Try again.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Programme' })).toBeInTheDocument();
});
