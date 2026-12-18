import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me, Task } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { TasksTab } from './tasks-tab';

// The sheet resolves the id it receives outside the current list filters; only that id matters here.
vi.mock('./task-sheet', () => ({
  TaskSheet: ({ id }: { id: string | null }) =>
    id ? (
      <div role="dialog" aria-label="Task sheet">
        <p>{`Open task ${id}`}</p>
      </div>
    ) : null,
}));

const member: Me = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Member',
  email: 'member@example.com',
  avatarUrl: null,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
};
const person = { id: member.id, name: member.name, email: member.email, avatarUrl: null };
const projectId = '00000000-0000-4000-8000-0000000000aa';
const parentId = '00000000-0000-4000-8000-0000000000c1';
const childId = '00000000-0000-4000-8000-0000000000c2';
const undatedId = '00000000-0000-4000-8000-0000000000c3';
const archivedId = '00000000-0000-4000-8000-0000000000c4';
const orphanId = '00000000-0000-4000-8000-0000000000c5';

const parent = {
  id: parentId,
  title: 'Release the quarter',
  // A cross-project parent: its own project must never be guessed from the child's.
  projectName: 'Beta',
};

const task = (overrides: Partial<Task> & Pick<Task, 'id' | 'title'>): Task => ({
  projectId,
  projectName: 'Alpha',
  description: null,
  tags: [],
  status: 'todo',
  teamOverride: false,
  teams: [],
  assignee: { id: member.id, name: member.name, email: member.email, avatarUrl: null },
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 1, ownIgnored: false },
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite: true,
  createdBy: { id: member.id, name: member.name, email: member.email, avatarUrl: null },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const datedChild = task({
  id: childId,
  title: 'Ship the release notes',
  dueDate: '2026-01-02',
  parent,
});
const undatedChild = task({ id: undatedId, title: 'Write the postmortem', parent });
// Read-only: an archived child is navigation-only, so its parent link still works.
const archivedChild = task({
  id: archivedId,
  title: 'Retired chore',
  status: 'archived',
  canWrite: false,
  parent,
});
const orphan = task({ id: orphanId, title: 'Standalone task' });

const items = () => [datedChild, undatedChild, archivedChild, orphan];

function stubApi(tasks: Task[] = items()) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      const parsed = new URL(path, 'http://localhost');
      if (parsed.pathname === '/api/tasks/filter-options')
        return json({ projects: [], assignees: [person] });
      if (parsed.pathname === `/api/projects/${projectId}/tasks/assignees`)
        return json({ items: [person] });
      if (
        parsed.pathname === `/api/projects/${projectId}/tasks` ||
        parsed.pathname === '/api/tasks'
      )
        return json({ items: tasks });
      if (parsed.pathname === '/api/suggestions/tags') return json({ items: [] });
      if (init?.method && init.method !== 'GET')
        throw new Error(`Unexpected test write: ${init.method} ${path}`);
      throw new Error(`Unexpected test request: ${path}`);
    }),
  );
}

function Location() {
  const location = useLocation();
  return <output aria-label="Location">{`${location.pathname}${location.search}`}</output>;
}

function renderTab(search = '', project?: string) {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`${project ? `/projects/${project}` : '/tasks'}${search}`]}>
        <TasksTab projectId={project} />
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const location = () => screen.getByLabelText('Location').textContent ?? '';
const taskParam = () => new URLSearchParams(location().split('?')[1]).get('task');
const rowOf = (title: string) =>
  screen.getByRole('button', { name: title }).closest<HTMLElement>('[role="row"]')!;
const requests = () => vi.mocked(fetch).mock.calls;
const writeRequests = () => requests().filter(([, init]) => init?.method && init.method !== 'GET');

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  for (const key of ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture'])
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      value: key === 'hasPointerCapture' ? () => false : vi.fn(),
    });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  queryClient.setQueryData(['me'], member);
  stubApi();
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

it('opens the parent task from a dated row, never the child, keeping the list filters', async () => {
  renderTab('?assignee=all&statuses=doing&tab=tasks', projectId);
  await screen.findByText('Ship the release notes');
  fireEvent.click(
    within(rowOf('Ship the release notes')).getByRole('button', { name: 'Release the quarter' }),
  );

  expect(taskParam()).toBe(parentId);
  // The source list context survives the navigation.
  expect(location()).toContain('assignee=all');
  expect(location()).toContain('statuses=doing');
  expect(location()).toContain('tab=tasks');
  expect(screen.getByRole('dialog', { name: 'Task sheet' })).toHaveTextContent(
    `Open task ${parentId}`,
  );
});

it('keeps the child title opening the child itself', async () => {
  renderTab('?assignee=all', projectId);
  await screen.findByText('Ship the release notes');
  fireEvent.click(
    within(rowOf('Ship the release notes')).getByRole('button', { name: 'Ship the release notes' }),
  );

  expect(taskParam()).toBe(childId);
  expect(screen.getByRole('dialog', { name: 'Task sheet' })).toHaveTextContent(
    `Open task ${childId}`,
  );
});

it('opens the parent from a sortable undated row without ranking or editing anything', async () => {
  renderTab('?assignee=all');
  await screen.findByText('Write the postmortem');
  fireEvent.click(
    within(rowOf('Write the postmortem')).getByRole('button', { name: 'Release the quarter' }),
  );

  expect(taskParam()).toBe(parentId);
  expect(writeRequests()).toEqual([]);
});

it('keeps the parent reachable from an archived, read-only child', async () => {
  renderTab('?assignee=all');
  await screen.findByText('Retired chore');
  const row = rowOf('Retired chore');
  // Read-only means no edits, not a dead end: the parent link is navigation.
  fireEvent.click(within(row).getByRole('button', { name: 'Release the quarter' }));

  expect(taskParam()).toBe(parentId);
  expect(writeRequests()).toEqual([]);
});

it('renders no focusable control when the child has no parent', async () => {
  renderTab('?assignee=all');
  await screen.findByText('Standalone task');
  const row = rowOf('Standalone task');

  expect(within(row).queryByRole('button', { name: 'Release the quarter' })).toBeNull();
  expect(within(row).queryByRole('button', { name: '—' })).toBeNull();
  expect(within(row).queryByRole('link', { name: '—' })).toBeNull();
});

it('exposes the parent title as a keyboard-activatable text-style button', async () => {
  renderTab('?assignee=all', projectId);
  await screen.findByText('Ship the release notes');
  const button = within(rowOf('Ship the release notes')).getByRole('button', {
    name: 'Release the quarter',
  });

  expect(button.tagName).toBe('BUTTON');
  expect(button).toHaveAttribute('type', 'button');
  // A native button: focusable and activatable with Enter/Space by the platform, no role shim.
  button.focus();
  expect(document.activeElement).toBe(button);
  expect(button.className).toContain('focus-visible:outline-2');
  expect(button.className).toContain('text-left');
  // Text-style: no fill, border or shadow that would read as a filled control.
  expect(button.className).not.toMatch(/\bbg-(?!transparent)/);
  expect(button.className).not.toMatch(/\bborder(-|\b)/);
});

it('truncates a long parent title and names the parent project in the tooltip', async () => {
  const longParent = {
    id: parentId,
    title: 'A very long parent task title that cannot fit the narrow grid column',
    projectName: 'Beta',
  };
  const child = task({ id: childId, title: 'Ship the release notes', parent: longParent });
  stubApi([child]);
  renderTab('?assignee=all', projectId);
  await screen.findByText('Ship the release notes');
  const row = rowOf('Ship the release notes');
  const button = within(row).getByRole('button', { name: longParent.title });

  // The phone keeps its "Belongs to" label, and the title itself clips instead of overflowing.
  expect(within(row).getByText('Belongs to')).toBeInTheDocument();
  const label = within(button).getByText(longParent.title);
  expect(label).toHaveClass('truncate');
  expect(label).toHaveAttribute('title', `${longParent.title} — ${longParent.projectName}`);
  // A usable touch target on phones, a plain text line from `sm` up.
  expect(button.className).toContain('min-h-11');
  expect(button.className).toContain('sm:min-h-0');
  expect(button.className).toContain('max-w-full');
});
