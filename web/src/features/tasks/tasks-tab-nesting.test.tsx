import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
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
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ref = (t: Task) => ({ id: t.id, title: t.title, projectName: t.projectName });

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

const parent = task({ id: id(1), title: 'Plan the launch' });
const child = task({ id: id(2), title: 'Draft the copy', parent: ref(parent) });
const grandchild = task({ id: id(3), title: 'Pick the slogan', parent: ref(child) });
const sibling = task({ id: id(4), title: 'Book the venue', parent: ref(parent) });
const loose = task({ id: id(5), title: 'Water the plants' });

function stubApi(tasks: Task[]) {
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

function renderTab() {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/tasks?assignee=all']}>
        <TasksTab />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const titles = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map(
      (row) =>
        row.querySelector('[data-slot=item-title] button[title]:not([aria-label])')?.textContent,
    );
const rowOf = (title: string) => screen.getByTitle(title).closest<HTMLElement>('[role="row"]')!;
const titleCell = (title: string) =>
  rowOf(title).querySelector<HTMLElement>('[data-slot=item-title]')!;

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

it('lists subtasks under their parent, indented by depth, in server order among siblings', async () => {
  // Server order: subtasks before their parents, a loose task in between.
  stubApi([grandchild, sibling, loose, child, parent]);
  renderTab();
  await screen.findAllByText('Plan the launch');

  expect(titles()).toEqual([
    'Water the plants',
    'Plan the launch',
    'Book the venue',
    'Draft the copy',
    'Pick the slogan',
  ]);
  expect(titleCell('Plan the launch').style.paddingInlineStart).toBe('0rem');
  expect(titleCell('Draft the copy').style.paddingInlineStart).toBe('0.75rem');
  expect(titleCell('Pick the slogan').style.paddingInlineStart).toBe('1.5rem');
  // Leaf subtasks get the decorative tree corner, never a control.
  const cue = titleCell('Pick the slogan').querySelector('[aria-hidden=true]');
  expect(cue?.querySelector('svg')).not.toBeNull();
  expect(within(titleCell('Pick the slogan')).getAllByRole('button')).toHaveLength(1);
});

it('collapses and expands a parent with an accessible toggle, hiding the whole subtree', async () => {
  stubApi([parent, child, grandchild, sibling]);
  renderTab();
  const toggle = await screen.findByRole('button', {
    name: 'Collapse subtasks of Plan the launch',
  });
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(toggle.tagName).toBe('BUTTON');

  fireEvent.click(toggle);
  expect(titles()).toEqual(['Plan the launch']);
  const expand = screen.getByRole('button', { name: 'Expand subtasks of Plan the launch' });
  expect(expand).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(expand);
  expect(titles()).toEqual([
    'Plan the launch',
    'Draft the copy',
    'Pick the slogan',
    'Book the venue',
  ]);
  // A nested parent has its own toggle; collapsing it keeps its siblings.
  fireEvent.click(screen.getByRole('button', { name: 'Collapse subtasks of Draft the copy' }));
  expect(titles()).toEqual(['Plan the launch', 'Draft the copy', 'Book the venue']);
});

it('keeps a subtask flat with its parent link when the parent is not in the list', async () => {
  // The parent is filtered out (readable: the row still names it), or unreadable (no parent sent).
  const hidden = task({ id: id(6), title: 'Filtered parent' });
  const filtered = task({ id: id(7), title: 'Visible subtask', parent: ref(hidden) });
  const unreadable = task({ id: id(8), title: 'Secret parent child', parent: null });
  stubApi([filtered, unreadable]);
  renderTab();
  await screen.findByText('Visible subtask');

  expect(titles()).toEqual(['Visible subtask', 'Secret parent child']);
  expect(
    within(rowOf('Visible subtask')).getByRole('button', { name: 'Filtered parent' }),
  ).toBeVisible();
  // No nesting in the section: no toggle, no cue slot, the title cell is unchanged.
  expect(screen.queryByRole('button', { name: /subtasks of/ })).toBeNull();
  expect(titleCell('Visible subtask').getAttribute('style')).toBeNull();
});

it('nests within each due-date section only: a dated subtask of an undated parent stays flat', async () => {
  const dated = task({
    id: id(9),
    title: 'Dated subtask',
    dueDate: '2026-01-02',
    parent: ref(parent),
  });
  stubApi([dated, parent, child]);
  renderTab();
  await screen.findByText('Dated subtask');

  const datedTable = screen.getByRole('table', { name: 'With a due date' });
  const undatedTable = screen.getByRole('table', { name: 'No due date (drag to reorder)' });
  expect(within(datedTable).getByRole('button', { name: 'Plan the launch' })).toBeVisible();
  expect(within(datedTable).queryByRole('button', { name: /subtasks of/ })).toBeNull();
  expect(
    within(undatedTable).getByRole('button', { name: 'Collapse subtasks of Plan the launch' }),
  ).toBeVisible();
});
