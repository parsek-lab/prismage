import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me, Task } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { TasksPage } from './tasks-page';
import { TasksTab } from './tasks-tab';

// The sheet's own behaviour is covered in task-sheet.test.tsx; here only its open id matters.
vi.mock('./task-sheet', () => ({
  TaskSheet: ({ id, close }: { id: string | null; close: () => void }) =>
    id ? (
      <div role="dialog" aria-label="Task sheet">
        <p>{`Open task ${id}`}</p>
        {/* eslint-disable-next-line i18next/no-literal-string -- test-only stub, never shipped */}
        <button type="button" onClick={close}>
          Close sheet
        </button>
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
const projectId = '00000000-0000-4000-8000-0000000000aa';
const task = (overrides: Partial<Task> & Pick<Task, 'id' | 'title'>): Task => ({
  projectId,
  projectName: 'Alpha',
  description: null,
  tags: [],
  status: 'todo',
  teamOverride: false,
  teams: [],
  assignee: {
    id: member.id,
    name: member.name,
    email: member.email,
    avatarUrl: null,
  },
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 1, ownIgnored: false },
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite: true,
  createdBy: {
    id: member.id,
    name: member.name,
    email: member.email,
    avatarUrl: null,
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});
const dueTask = task({
  id: '00000000-0000-4000-8000-0000000000b1',
  title: 'Ship release notes',
  dueDate: '2026-01-02',
  description: 'This description belongs in the sheet, not the row.',
  tags: ['function', 'layout'],
});
const laterTask = task({
  id: '00000000-0000-4000-8000-0000000000b2',
  title: 'Write the postmortem',
  status: 'doing',
  noteCount: 1,
  assetCount: 2,
});

const openFilters = () => fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
const statusTrigger = () => screen.getByRole('button', { name: /^Status:/ });
const openStatus = () => fireEvent.keyDown(statusTrigger(), { key: 'Enter' });
const rowOf = (title: string) =>
  screen.getByRole('button', { name: title }).closest<HTMLElement>('[role="row"]')!;
const markedRows = () =>
  screen.queryAllByRole('row').filter((row) => row.getAttribute('aria-current') === 'true');
/** Bodies of the PATCH requests the page sent, in call order. */
const patches = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([, init]) => init?.method === 'PATCH')
    .map(([url, init]) => ({
      url: String(url),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    }));

function Navigation() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Location">{location.search}</output>
      <button aria-label="Back" onClick={() => navigate(-1)} />
    </>
  );
}

function renderPage(search = '') {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/tasks${search}`]}>
        <TasksPage />
        <Navigation />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const otherTask = task({
  id: '00000000-0000-4000-8000-0000000000b3',
  title: 'Unassigned chore',
  projectId: '00000000-0000-4000-8000-0000000000bb',
  projectName: 'Beta',
  assignee: null,
});

const estimatedTask = task({
  id: '00000000-0000-4000-8000-0000000000b4',
  title: 'Estimate the migration',
  durationMinutes: 90,
  effort: { minutes: 90, unestimated: 0, ownIgnored: false },
  parent: {
    id: '00000000-0000-4000-8000-0000000000b5',
    title: 'Release the quarter',
    projectName: 'Alpha',
  },
});

const person = { id: member.id, name: member.name, email: member.email, avatarUrl: null };

/** Mock API: `items` are the tasks of every list, `directory` the project's assignable people. */
function stubApi(items: Task[], directory = [person]) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      const parsed = new URL(path, 'http://localhost');
      if (parsed.pathname === '/api/tasks/filter-options')
        return json({
          projects: [
            { id: projectId, name: 'Alpha' },
            { id: otherTask.projectId, name: 'Beta' },
          ],
          assignees: directory,
        });
      if (
        parsed.pathname === '/api/tasks' ||
        parsed.pathname === `/api/projects/${projectId}/tasks`
      ) {
        const search = parsed.searchParams;
        return json({
          items: items.filter(
            (item) =>
              (search.get('assignee') !== 'me' || item.assignee?.id === member.id) &&
              (search.get('statuses') ?? 'todo,doing,blocked').split(',').includes(item.status) &&
              (!search.get('q') || item.title.includes(search.get('q')!)) &&
              (!search.get('projectId') || item.projectId === search.get('projectId')) &&
              (!search.get('taskProjectId') || item.projectId === search.get('taskProjectId')) &&
              (!search.get('assigneeId') ||
                (search.get('assigneeId') === 'unassigned'
                  ? !item.assignee
                  : item.assignee?.id === search.get('assigneeId'))) &&
              (!search.get('tags') ||
                search
                  .get('tags')!
                  .split(',')
                  .some((tag) => item.tags.includes(tag))),
          ),
        });
      }
      if (path.endsWith('/tasks/assignees')) return json({ items: directory });
      if (/\/api\/tasks\/[^/]+$/.test(parsed.pathname) && init?.method === 'PATCH')
        return json(items.find((item) => item.id === parsed.pathname.split('/').at(-1)));
      if (parsed.pathname === '/api/suggestions/tags')
        return json({ items: ['function', 'layout'] });
      throw new Error(`Unexpected test request: ${path}`);
    }),
  );
}

beforeEach(() => {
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
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  queryClient.setQueryData(['me'], member);
  stubApi([dueTask, laterTask, otherTask]);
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

it('debounces list searches: the URL keeps every keystroke, the request waits for the pause', async () => {
  renderPage('?assignee=all&q=Ship');
  await screen.findByText('Ship release notes');
  const searches = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => new URL(String(url), 'http://localhost').searchParams.has('q'));
  const box = screen.getByRole('searchbox', { name: 'Search tasks' });
  const sent = searches().length;
  // A burst of keystrokes: each one reaches the URL at once, no request is sent mid-burst.
  fireEvent.change(box, { target: { value: 'W' } });
  expect(screen.getByLabelText('Location')).toHaveTextContent('q=W');
  fireEvent.change(box, { target: { value: 'Wr' } });
  fireEvent.change(box, { target: { value: 'Write' } });
  expect(screen.getByLabelText('Location')).toHaveTextContent('q=Write');
  expect(searches()).toHaveLength(sent);
  // The trailing edge sends the last term exactly once.
  await waitFor(() => expect(searches()).toHaveLength(sent + 1));
  expect(String(searches().at(-1)![0])).toContain('q=Write');
  await waitFor(() => expect(screen.queryByText('Ship release notes')).not.toBeInTheDocument());
  expect(screen.getByText('Write the postmortem')).toBeInTheDocument();
});

it('titles the page Tasks and lists tasks in server (due date) order with project names', async () => {
  renderPage();
  expect(await screen.findByRole('heading', { name: 'Tasks' })).toBeInTheDocument();
  expect(await screen.findByText('Ship release notes')).toBeInTheDocument();
  expect(screen.getByText('Write the postmortem')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Doing' })).not.toBeInTheDocument();
  expect(screen.getAllByRole('link', { name: 'Alpha' })).toHaveLength(2);
});

it('shows tasks of every project once the assigned-to-me filter is off', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  expect(screen.queryByText('Unassigned chore')).not.toBeInTheDocument();
  openFilters();
  fireEvent.click(screen.getByRole('combobox', { name: 'Filter by assignee' }));
  fireEvent.click(await screen.findByRole('option', { name: 'All assignees' }));
  expect(await screen.findByText('Unassigned chore')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Beta' })).toBeInTheDocument();
});

it('splits dated tasks from undated ones; only undated rows have a reorder handle', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  expect(screen.getByRole('heading', { name: 'With a due date' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: /^No due date/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reorder Write the postmortem' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Reorder Ship release notes' })).toBeNull();
});

it('shows tags, positive counters and the row status selector, not a status filter', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  expect(screen.getByText('function')).toBeInTheDocument();
  expect(screen.getByText('layout')).toBeInTheDocument();
  expect(screen.queryByText(dueTask.description!)).not.toBeInTheDocument();
  expect(screen.queryByText('0 notes')).not.toBeInTheDocument();
  expect(screen.queryByText('0 assets')).not.toBeInTheDocument();
  expect(screen.getByText('1 note')).toBeInTheDocument();
  expect(screen.getByText('2 assets')).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Status for Ship release notes' })).toHaveTextContent(
    'To do',
  );
  expect(
    screen.getByRole('combobox', { name: 'Status for Write the postmortem' }),
  ).toHaveTextContent('Doing');
  expect(screen.queryByRole('combobox', { name: 'Filter by status' })).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Due date for Ship release notes' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Actions for Ship release notes' }),
  ).toBeInTheDocument();
});

const parentTask = task({
  id: '00000000-0000-4000-8000-0000000000b6',
  title: 'Plan the release',
  // 12 h of its own, replaced by 6 h of open subtasks, 2 of them without an estimate.
  durationMinutes: 720,
  effort: { minutes: 360, unestimated: 2, ownIgnored: true },
});

it('labels every column with an accessible header in each section, aligned with the rows', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  const tables = screen.getAllByRole('table');
  expect(tables.map((table) => table.getAttribute('aria-labelledby'))).toHaveLength(2);
  expect(screen.getByRole('table', { name: 'With a due date' })).toBeInTheDocument();
  const undated = screen.getByRole('table', { name: /^No due date/ });
  const headers = within(undated).getAllByRole('columnheader');
  expect(headers.map((header) => header.textContent)).toEqual([
    'Reorder',
    'Status',
    'Title',
    'Project',
    'Tags',
    'Assignee',
    'Due date',
    'Effort',
    'Belongs to',
    'Actions',
  ]);
  // Same tracks as the rows, so the header lines up; one cell per header in every row.
  const [headerRow, ...rows] = within(undated).getAllByRole('row');
  for (const row of rows) {
    expect(row.className).toContain(headerRow!.className.match(/xl:grid-cols-\S+/)![0]);
    expect(within(row).getAllByRole('cell')).toHaveLength(headers.length);
  }
  // Phones hide the header visually only: it stays in the accessibility tree.
  expect(headerRow).toHaveClass('max-sm:sr-only');
  // The dated section has no drag handles, so its first header has no label.
  const datedHeaders = within(screen.getByRole('table', { name: 'With a due date' })).getAllByRole(
    'columnheader',
  );
  expect(datedHeaders[0]).toHaveTextContent('');
});

it('drops the project column from a single-project list and keeps it with child projects', async () => {
  const tab = (includeChildren: boolean) =>
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TasksTab projectId={projectId} includeChildren={includeChildren} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  tab(false);
  await screen.findByText('Ship release notes');
  expect(screen.queryByRole('columnheader', { name: 'Project' })).not.toBeInTheDocument();
  const [, row] = within(screen.getByRole('table', { name: /^No due date/ })).getAllByRole('row');
  expect(within(row!).getAllByRole('cell')).toHaveLength(9);
  cleanup();
  tab(true);
  await screen.findByText('Ship release notes');
  expect(screen.getAllByRole('columnheader', { name: 'Project' })).toHaveLength(2);
});

it('shows the rolled-up effort, not the own estimate, and marks missing estimates', async () => {
  stubApi([parentTask]);
  renderPage();
  await screen.findByText('Plan the release');
  const row = rowOf('Plan the release');
  expect(within(row).queryByText(/12 h/)).not.toBeInTheDocument();
  expect(within(row).getByText('6 h+')).toHaveAttribute('aria-hidden', 'true');
  expect(within(row).getByText('6 h, 2 tasks without an estimate')).toHaveClass('sr-only');
  expect(within(row).getByText('6 h+').closest('[role="cell"]')).toHaveAttribute(
    'title',
    '6 h, 2 tasks without an estimate',
  );
});

it('mutes the empty due date of an editable row', async () => {
  renderPage();
  await screen.findByText('Write the postmortem');
  expect(screen.getByRole('button', { name: 'Due date for Write the postmortem' })).toHaveClass(
    'text-muted-foreground',
    'font-normal',
  );
});

it('shows the estimated effort and the parent task of each row from the task DTO', async () => {
  stubApi([dueTask, estimatedTask, laterTask]);
  renderPage();
  await screen.findByText('Estimate the migration');
  const estimated = rowOf('Estimate the migration');
  // 90 whole minutes read as hours, the same format the task sheet uses.
  expect(within(estimated).getByText('1.5 h')).toBeInTheDocument();
  expect(within(estimated).getByText('Release the quarter')).toHaveAttribute(
    'title',
    'Release the quarter — Alpha',
  );
  // Missing estimate and missing parent share the empty placeholder of every other column.
  const plain = rowOf('Write the postmortem');
  expect(within(plain).getAllByText('—')).toHaveLength(2);
});

it('filters tasks by one or more tags kept in the URL', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  openFilters();
  const sent = () =>
    vi
      .mocked(fetch)
      .mock.calls.map(([url]) => String(url))
      .filter((url) => url.includes('/api/tasks?') || url.includes('/tasks?'))
      .at(-1) ?? '';
  fireEvent.click(await screen.findByRole('checkbox', { name: 'layout' }));
  await waitFor(() => expect(sent()).toContain('tags=layout'));
  await waitFor(() => expect(screen.queryByText('Write the postmortem')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('checkbox', { name: 'function' }));
  await waitFor(() =>
    expect(decodeURIComponent(sent())).toMatch(/tags=(layout,function|function,layout)/),
  );
  await waitFor(() => expect(screen.getByText('Ship release notes')).toBeInTheDocument());
  fireEvent.click(screen.getByRole('checkbox', { name: 'layout' }));
  await waitFor(() => expect(sent()).toContain('tags=function'));
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  await waitFor(() => expect(sent()).not.toContain('tags='));
  expect(screen.getByText('Write the postmortem')).toBeInTheDocument();
});

it('changes the status from the row selector instead of the filter bar', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  fireEvent.click(screen.getByRole('combobox', { name: 'Status for Ship release notes' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Doing' }));
  await waitFor(() =>
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([url, init]) =>
            String(url) === `/api/tasks/${dueTask.id}` &&
            init?.method === 'PATCH' &&
            JSON.parse(String(init.body)).status === 'doing',
        ),
    ).toBe(true),
  );
});

it('shows an Assign link on unassigned rows and only the assignee avatar once assigned', async () => {
  renderPage('?assignee=all');
  await screen.findByText('Ship release notes');
  const assigned = rowOf('Ship release notes');
  const unassignedRow = rowOf('Unassigned chore');
  const link = await within(unassignedRow).findByRole('button', {
    name: 'Assignee for Unassigned chore',
  });
  expect(link).toHaveTextContent('Assign');
  expect(unassignedRow.querySelector('[data-slot="avatar"]')).toBeNull();
  const avatar = await within(assigned).findByRole('button', {
    name: 'Assignee for Ship release notes',
  });
  expect(avatar).toHaveAccessibleName('Assignee for Ship release notes');
  expect(avatar.querySelector('[data-slot="avatar"]')).not.toBeNull();
  expect(within(assigned).queryByText('Member')).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Assignee for Ship release notes' })).toBeNull();
});

it('assigns a task from the row picker', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  const trigger = await within(rowOf('Ship release notes')).findByRole('button', {
    name: 'Assignee for Ship release notes',
  });
  // Radix opens the menu on pointer down, the same way a mouse click starts.
  fireEvent.pointerDown(trigger);
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Member' }));
  await waitFor(() =>
    expect(patches().at(-1)).toEqual({
      url: `/api/tasks/${dueTask.id}`,
      body: { assigneeId: member.id },
    }),
  );
});

it('clears the assignee back to Unassigned from the row picker', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  const trigger = await within(rowOf('Ship release notes')).findByRole('button', {
    name: 'Assignee for Ship release notes',
  });
  fireEvent.pointerDown(trigger);
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Unassigned' }));
  await waitFor(() =>
    expect(patches().at(-1)).toEqual({
      url: `/api/tasks/${dueTask.id}`,
      body: { assigneeId: null },
    }),
  );
});

it('opens the row picker from the keyboard and returns focus to the trigger on Escape', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  const trigger = await within(rowOf('Ship release notes')).findByRole('button', {
    name: 'Assignee for Ship release notes',
  });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  expect(await screen.findByRole('menuitemradio', { name: 'Member' })).toBeInTheDocument();
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() =>
    expect(screen.queryByRole('menuitemradio', { name: 'Member' })).not.toBeInTheDocument(),
  );
  expect(trigger).toHaveFocus();
});

it('renders no editable assignee control for a read-only task', async () => {
  stubApi([
    task({
      id: '00000000-0000-4000-8000-0000000000c1',
      title: 'Locked chore',
      assignee: null,
      canWrite: false,
    }),
    task({ id: '00000000-0000-4000-8000-0000000000c2', title: 'Locked assigned', canWrite: false }),
  ]);
  renderPage('?assignee=all');
  await screen.findByText('Locked chore');
  expect(screen.queryByRole('button', { name: 'Assignee for Locked chore' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Assignee for Locked assigned' })).toBeNull();
  expect(rowOf('Locked assigned').querySelector('[data-slot="avatar"]')).not.toBeNull();
  expect(rowOf('Locked chore').querySelector('[data-slot="avatar"]')).toBeNull();
});

it('restores combined URL filters and maps the project selector to the server request', async () => {
  renderPage(
    `?assignee=all&assigneeId=unassigned&project=${otherTask.projectId}&status=todo&q=chore&showDone=true&children=true`,
  );
  expect(await screen.findByText('Unassigned chore')).toBeInTheDocument();
  expect(screen.queryByText('Ship release notes')).not.toBeInTheDocument();
  expect(screen.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('chore');
  // The legacy Show done link reads as To do + Doing + Done.
  expect(statusTrigger()).toHaveTextContent('Status: To do, Doing, Done');
  expect(screen.getByRole('button', { name: 'Remove filter: Assignee Unassigned' })).toBeVisible();
  openFilters();
  expect(screen.getByRole('combobox', { name: 'Filter by assignee' })).toHaveTextContent(
    'Unassigned',
  );
  await waitFor(() =>
    expect(screen.getByRole('combobox', { name: 'Filter by project' })).toHaveTextContent('Beta'),
  );
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => String(url).includes(`projectId=${otherTask.projectId}`)),
  ).toBe(true);
});

it('hides done and archived tasks by default; the Status menu reveals them and Back restores', async () => {
  const done = task({
    id: '00000000-0000-4000-8000-0000000000b4',
    title: 'Shipped',
    status: 'done',
  });
  stubApi([dueTask, laterTask, done]);
  renderPage('?assignee=all');
  await screen.findByText('Ship release notes');
  expect(screen.queryByText('Shipped')).not.toBeInTheDocument();
  expect(statusTrigger()).toHaveTextContent('Status: To do, Doing, Blocked');
  openStatus();
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /^Done/ }));
  expect(await screen.findByText('Shipped')).toBeInTheDocument();
  // The menu stays open after a toggle; Esc closes it and returns focus to the trigger.
  expect(screen.getByRole('menu')).toBeVisible();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  expect(statusTrigger()).toHaveFocus();
  expect(statusTrigger()).toHaveTextContent('Status: To do, Doing, Blocked, Done');
  expect(screen.getByLabelText('Location')).toHaveTextContent(
    'statuses=todo%2Cdoing%2Cblocked%2Cdone',
  );
  expect(screen.getByLabelText('Location')).not.toHaveTextContent('showDone');
  expect(screen.getByText('3 tasks shown')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  await waitFor(() => expect(statusTrigger()).toHaveTextContent('Status: To do, Doing, Blocked'));
  await waitFor(() => expect(screen.queryByText('Shipped')).not.toBeInTheDocument());
  expect(screen.getByLabelText('Location')).not.toHaveTextContent('statuses');
});

it('starts with the Assignee Me chip, badge and Clear filters, and clearing sets assignee=all', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  expect(screen.getByRole('group', { name: 'Active filters' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Remove filter: Assignee Me' })).toBeVisible();
  expect(screen.getByRole('button', { name: /^Filters/ })).toHaveTextContent('1');
  expect(screen.getByText('Active:')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  await waitFor(() =>
    expect(screen.queryByRole('group', { name: 'Active filters' })).not.toBeInTheDocument(),
  );
  expect(screen.getByLabelText('Location')).toHaveTextContent('?assignee=all');
  expect(screen.getByRole('searchbox', { name: 'Search tasks' })).toHaveFocus();
  expect(screen.getByRole('button', { name: /^Filters/ })).not.toHaveTextContent('1');
});

it('counts the loaded rows and shows no chip for search or statuses', async () => {
  stubApi([dueTask, laterTask, otherTask]);
  renderPage('?assignee=all&q=Ship&statuses=todo');
  await screen.findByText('Ship release notes');
  expect(screen.getByText('1 task shown')).toBeInTheDocument();
  expect(statusTrigger()).toHaveTextContent('Status: To do');
  // Search and statuses are active filters, but their own controls are the indicator.
  expect(screen.getByRole('button', { name: 'Clear filters' })).toBeVisible();
  expect(screen.queryByText('Active:')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Remove filter/ })).not.toBeInTheDocument();
});

it('removes one chip at a time and moves focus to the next chip, then the Filters button', async () => {
  renderPage('?assignee=all&tags=layout,function');
  await screen.findByText('Ship release notes');
  const remove = (name: string) =>
    screen.getByRole('button', { name: `Remove filter: Tag ${name}` });
  fireEvent.click(remove('layout'));
  await waitFor(() => expect(remove('function')).toHaveFocus());
  expect(screen.getByLabelText('Location')).toHaveTextContent('tags=function');
  fireEvent.click(remove('function'));
  await waitFor(() => expect(screen.getByRole('button', { name: /^Filters/ })).toHaveFocus());
  expect(screen.queryByRole('group', { name: 'Active filters' })).not.toBeInTheDocument();
});

it('clears search, project and assignee filters, dropping a legacy status value, while preserving navigation', async () => {
  renderPage(
    '?assignee=all&assigneeId=unassigned&q=missing&status=doing&showDone=true&statuses=done&children=true&tab=tasks',
  );
  await screen.findByText('No tasks match these filters');
  const clearButton = screen.getAllByRole('button', { name: 'Clear filters' })[0]!;
  // A visible, bordered affordance: the icon is decorative, the label stays the accessible name.
  expect(clearButton.querySelector('svg')).not.toBeNull();
  fireEvent.click(clearButton);
  expect(await screen.findByText('Unassigned chore')).toBeInTheDocument();
  expect(screen.getByLabelText('Location')).toHaveTextContent(
    '?children=true&tab=tasks&assignee=all',
  );
  expect(screen.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('');
  expect(statusTrigger()).toHaveTextContent('Status: To do, Doing, Blocked');
  expect(screen.queryByRole('group', { name: 'Active filters' })).not.toBeInTheDocument();
  openFilters();
  expect(screen.getByRole('combobox', { name: 'Filter by assignee' })).toHaveTextContent(
    'All assignees',
  );
});

it('offers a child-project selector only inside the enabled project scope', async () => {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter
        initialEntries={[`/projects/${projectId}?tab=tasks&children=true&assignee=all`]}
      >
        <TasksTab projectId={projectId} includeChildren />
        <Navigation />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: /^Filters/ });
  openFilters();
  fireEvent.click(await screen.findByRole('combobox', { name: 'Filter by project' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Beta' }));
  expect(await screen.findByText('Unassigned chore')).toBeInTheDocument();
  // Previous rows stay on screen while the narrowed scope loads, then they are replaced.
  await waitFor(() => expect(screen.queryByText('Ship release notes')).not.toBeInTheDocument());
  expect(screen.getByLabelText('Location')).toHaveTextContent(`taskProject=${otherTask.projectId}`);
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(
        ([url]) =>
          String(url).startsWith(`/api/projects/${projectId}/tasks?`) &&
          String(url).includes(`taskProjectId=${otherTask.projectId}`),
      ),
  ).toBe(true);
});

it('does not offer an irrelevant project selector on a root-only project tab', async () => {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TasksTab projectId={projectId} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('Ship release notes');
  expect(screen.queryByRole('combobox', { name: 'Filter by project' })).not.toBeInTheDocument();
});

it('marks only the row whose sheet is open, and clears it when the sheet closes', async () => {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Ship release notes' }));
  expect(await screen.findByRole('dialog', { name: 'Task sheet' })).toHaveTextContent(
    `Open task ${dueTask.id}`,
  );
  expect(markedRows()).toEqual([rowOf('Ship release notes')]);
  expect(rowOf('Ship release notes')).toHaveClass('bg-primary/5');
  expect(rowOf('Write the postmortem')).not.toHaveAttribute('aria-current');
  fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(markedRows()).toEqual([]);
  expect(screen.getByLabelText('Location')).not.toHaveTextContent('task=');
});

it('marks the reorderable row from a deep link before any interaction', async () => {
  renderPage(`?task=${laterTask.id}`);
  await screen.findByRole('button', { name: 'Write the postmortem' });
  expect(screen.getByRole('dialog', { name: 'Task sheet' })).toHaveTextContent(
    `Open task ${laterTask.id}`,
  );
  expect(markedRows()).toEqual([rowOf('Write the postmortem')]);
  expect(rowOf('Write the postmortem')).toHaveClass('bg-primary/5');
  expect(rowOf('Ship release notes')).not.toHaveAttribute('aria-current');
});

it('opens a deep-linked task that the list filters out without marking any row', async () => {
  renderPage(`?q=missing&task=${dueTask.id}`);
  expect(await screen.findByRole('dialog', { name: 'Task sheet' })).toHaveTextContent(
    `Open task ${dueTask.id}`,
  );
  expect(await screen.findByText('No tasks match these filters')).toBeInTheDocument();
  expect(screen.queryAllByRole('row')).toEqual([]);
  expect(markedRows()).toEqual([]);
});

it('keeps filter choices from the complete scope available when the result page is empty', async () => {
  renderPage('?q=missing');
  await screen.findByText('No tasks match these filters');
  openFilters();
  fireEvent.click(screen.getByRole('combobox', { name: 'Filter by project' }));
  expect(await screen.findByRole('option', { name: 'Beta' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('option', { name: 'Beta' }));
  expect(screen.getByLabelText('Location')).toHaveTextContent(`project=${otherTask.projectId}`);
});

/** A day of the month the calendar opens on (today's), so the picker test is not date-dependent. */
const dayOfCurrentMonth = (day: number) => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const dueDateTrigger = (title: string) =>
  within(rowOf(title)).findByRole('button', { name: `Due date for ${title}` });

/** The popover calendar cell of one ISO day, independent of the rendered locale. */
const dayCell = (container: HTMLElement, iso: string) =>
  container.querySelector<HTMLElement>(`[role="gridcell"][data-day="${iso}"] button`)!;

it('shows the row due date as plain text: no fill, border, shadow or icon', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  const trigger = await dueDateTrigger('Ship release notes');
  expect(trigger).toHaveTextContent(/^Jan 2, 2026 \(\d+m\)$/);
  // Nothing that reads as a filled control: transparent background, no border, no shadow, no icon.
  expect(trigger.querySelector('svg')).toBeNull();
  const classes = trigger.className.split(/\s+/);
  expect(classes.filter((name) => name.startsWith('bg-'))).toEqual(['bg-transparent']);
  expect(classes.filter((name) => name.startsWith('shadow-'))).toEqual(['shadow-none']);
  expect(classes.filter((name) => name === 'border' || name.startsWith('border-'))).toEqual([]);
  // Overdue emphasis stays a text colour.
  expect(trigger).toHaveClass('text-destructive');
});

/** A local calendar day `offset` days from today, as the grid's `YYYY-MM-DD` dates. */
const dayFromToday = (offset: number) => {
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
};

it('marks a task due today apart from overdue and later ones, and not by colour alone', async () => {
  stubApi([
    task({
      id: '00000000-0000-4000-8000-0000000000e1',
      title: 'Yesterday',
      dueDate: dayFromToday(-1),
    }),
    task({ id: '00000000-0000-4000-8000-0000000000e2', title: 'Today', dueDate: dayFromToday(0) }),
    task({
      id: '00000000-0000-4000-8000-0000000000e3',
      title: 'Tomorrow',
      dueDate: dayFromToday(1),
    }),
    task({
      id: '00000000-0000-4000-8000-0000000000e4',
      title: 'Next week',
      dueDate: dayFromToday(7),
    }),
  ]);
  renderPage('?assignee=all');
  await screen.findByRole('button', { name: 'Today' });
  const todayTrigger = await dueDateTrigger('Today');
  // A visible label carries the state, so it never depends on colour alone.
  expect(within(rowOf('Today')).getByText('Due today')).toBeVisible();
  expect(within(rowOf('Yesterday')).queryByText('Due today')).toBeNull();
  expect(within(rowOf('Tomorrow')).queryByText('Due today')).toBeNull();
  expect(within(rowOf('Next week')).queryByText('Due today')).toBeNull();
  // Theme tokens only: amber attention for today, destructive for overdue, neutral for later.
  expect(todayTrigger).toHaveClass('text-status-on-hold');
  expect(todayTrigger).not.toHaveClass('text-destructive');
  const overdueTrigger = await dueDateTrigger('Yesterday');
  expect(overdueTrigger).toHaveClass('text-destructive');
  expect(overdueTrigger).not.toHaveClass('text-status-on-hold');
  for (const title of ['Tomorrow', 'Next week']) {
    const trigger = await dueDateTrigger(title);
    expect(trigger).not.toHaveClass('text-status-on-hold');
    expect(trigger).not.toHaveClass('text-destructive');
  }
});

it('never highlights a done or archived task due today as open', async () => {
  stubApi([
    task({
      id: '00000000-0000-4000-8000-0000000000f1',
      title: 'Finished today',
      status: 'done',
      dueDate: dayFromToday(0),
    }),
    task({
      id: '00000000-0000-4000-8000-0000000000f2',
      title: 'Archived today',
      status: 'archived',
      dueDate: dayFromToday(0),
    }),
  ]);
  renderPage('?assignee=all&statuses=todo,doing,done,archived');
  await screen.findByText('Finished today');
  await screen.findByText('Archived today');
  for (const title of ['Finished today', 'Archived today']) {
    const row = rowOf(title);
    expect(within(row).queryByText('Due today')).toBeNull();
    expect(within(row).queryByText('Overdue')).toBeNull();
    expect(row.querySelector('.text-status-on-hold')).toBeNull();
    expect(row.querySelector('.text-destructive')).toBeNull();
  }
});

it('keeps the plain trigger a focusable button with a phone-sized touch target', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  const trigger = await dueDateTrigger('Ship release notes');
  expect(trigger.tagName).toBe('BUTTON');
  expect(trigger).toHaveAttribute('type', 'button');
  // Keyboard-activatable natively, with a visible focus ring and a phone-sized hit area.
  expect(trigger).toHaveClass('focus-visible:outline-2', 'min-h-11');
  trigger.focus();
  expect(trigger).toHaveFocus();
});

it('still edits the due date from the row calendar', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  fireEvent.click(await dueDateTrigger('Ship release notes'));
  const popover = await screen.findByRole('dialog');
  const iso = dayOfCurrentMonth(15);
  fireEvent.click(dayCell(popover, iso));
  await waitFor(() =>
    expect(patches().at(-1)).toEqual({ url: `/api/tasks/${dueTask.id}`, body: { dueDate: iso } }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('still clears the due date from the row popover', async () => {
  renderPage();
  await screen.findByText('Ship release notes');
  fireEvent.click(await dueDateTrigger('Ship release notes'));
  fireEvent.click(await screen.findByRole('button', { name: 'Clear due date' }));
  await waitFor(() =>
    expect(patches().at(-1)).toEqual({
      url: `/api/tasks/${dueTask.id}`,
      body: { dueDate: null },
    }),
  );
});

it('renders the due date of a read-only task as plain text, with no trigger', async () => {
  stubApi([
    task({
      id: '00000000-0000-4000-8000-0000000000d1',
      title: 'Locked dated',
      dueDate: '2026-01-02',
      canWrite: false,
    }),
    task({ id: '00000000-0000-4000-8000-0000000000d2', title: 'Locked undated', canWrite: false }),
  ]);
  renderPage('?assignee=all');
  await screen.findByText('Locked dated');
  for (const title of ['Locked dated', 'Locked undated'])
    expect(
      within(rowOf(title)).queryByRole('button', { name: `Due date for ${title}` }),
    ).toBeNull();
  const dated = rowOf('Locked dated');
  expect(dated).toHaveTextContent(/Jan 2, 2026/);
  expect(dated.querySelector('[aria-haspopup="dialog"]')).toBeNull();
  // A read-only task with no date shows a dash, not an invitation to set one.
  expect(within(rowOf('Locked undated')).queryByText('Set due date')).toBeNull();
  expect(rowOf('Locked undated')).toHaveTextContent('—');
});

it('shows the load error, not the empty state, when the task list fails', async () => {
  const inner = fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) =>
      new URL(String(input), 'http://localhost').pathname === '/api/tasks'
        ? new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }), { status: 500 })
        : inner(input, init),
    ),
  );
  renderPage();
  expect(await screen.findByText('The request failed. Try again.')).toBeInTheDocument();
  expect(screen.queryByText(/^No tasks/)).not.toBeInTheDocument();
});

it('shows the empty state when the task list is genuinely empty', async () => {
  stubApi([]);
  renderPage();
  expect(await screen.findByText(/^No tasks/)).toBeInTheDocument();
});
