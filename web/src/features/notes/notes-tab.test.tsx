import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { NOTE_EXCERPT_LENGTH, NotesTab } from './notes-tab';
import { reply } from '@/test/http';

const projectId = '00000000-0000-4000-8000-000000000001';
const taskId = '00000000-0000-4000-8000-000000000002';
const alice = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Alice',
  email: 'a@x.test',
  avatarUrl: null,
};
const bob = {
  id: '00000000-0000-4000-8000-0000000000b2',
  name: null,
  email: 'bob@x.test',
  avatarUrl: null,
};
const note = (body: string, createdBy = alice) => ({
  id: '00000000-0000-4000-8000-0000000000c3',
  projectId,
  projectName: 'Project',
  taskId: null,
  task: null,
  body,
  teamOverride: false,
  teams: [],
  canWrite: false,
  createdBy,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});
const base = `/api/projects/${projectId}/notes`;
const EXCERPT_MAX = NOTE_EXCERPT_LENGTH;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
const requested = () => fetcher.mock.calls.map(([url]) => String(url));

beforeEach(() => {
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
  fetcher = vi.fn<typeof fetch>(async (url) => {
    const path = String(url);
    if (path.startsWith(`${base}/filter-options`)) return reply({ authors: [alice, bob] });
    if (path.includes('/notes')) return reply({ items: [note('Shipped it')] });
    throw new Error(`Unexpected request ${path}`);
  });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}
function mount(url: string, props: { taskId?: string; highlightNoteId?: string } = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <NotesTab projectId={projectId} canWrite={false} {...props} />
        <Search />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const params = () =>
  Object.fromEntries(new URLSearchParams(screen.getByTestId('search').textContent ?? ''));

it('searches note bodies on the server and keeps unrelated params', async () => {
  mount('/?tab=notes&task=t1&prop_q=keep&asset_q=keep');
  await screen.findByText('Shipped it');
  // Other tabs' params never leak into the notes request.
  expect(requested()).toContain(base);

  fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: 'ship' } });
  await waitFor(() => expect(requested()).toContain(`${base}?q=ship`));
  expect(params()).toEqual({
    tab: 'notes',
    task: 't1',
    prop_q: 'keep',
    asset_q: 'keep',
    note_q: 'ship',
  });
});

it('lists facet authors and filters by the chosen one', async () => {
  mount('/?tab=notes');
  await screen.findByText('Shipped it');
  fireEvent.click(screen.getByRole('combobox', { name: 'Author' }));
  expect(await screen.findByRole('option', { name: 'Alice' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('option', { name: 'bob@x.test' }));
  await waitFor(() => expect(requested()).toContain(`${base}?author=${bob.id}`));
  expect(params()).toEqual({ tab: 'notes', note_author: bob.id });
});

it('shows a no-match state and clears only the note params', async () => {
  fetcher.mockImplementation(async (url) =>
    String(url).endsWith('filter-options') ? reply({ authors: [] }) : reply({ items: [] }),
  );
  mount('/?tab=notes&note_q=zzz&note_author=junk&prop_q=keep');
  expect(await screen.findByText('No notes match the filters')).toBeInTheDocument();
  // A non-uuid author is ignored rather than sent.
  expect(requested()).toContain(`${base}?q=zzz`);
  fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
  await waitFor(() => expect(params()).toEqual({ tab: 'notes', prop_q: 'keep' }));
});

it('renders no filters and sends none for the task-scoped list', async () => {
  mount(`/?note_q=ship&note_author=${alice.id}&note_hideTasks=1`, { taskId });
  await screen.findByText('Shipped it');
  expect(screen.queryByLabelText('Search notes')).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Author' })).not.toBeInTheDocument();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  expect(requested().filter((url) => url.includes('/notes'))).toEqual([
    `/api/tasks/${taskId}/notes`,
  ]);
});

const noteId = note('').id;
const noteRow = async () => (await screen.findByText('Shipped it')).closest('[role="listitem"]')!;

it('marks and scrolls to the note named by the note URL param, and only that note', async () => {
  mount(`/?tab=notes&note=${noteId}`);
  const row = await noteRow();
  expect(row).toHaveAttribute('data-highlighted', 'true');
  expect(row).toHaveClass('ring-2');
  expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts[0]).toBe(row);
  // The URL param stays, so the link remains shareable.
  expect(params()).toEqual({ tab: 'notes', note: noteId });
});

it('marks the note of a task-scoped list from its prop', async () => {
  mount('/', { taskId, highlightNoteId: noteId });
  expect(await noteRow()).toHaveAttribute('data-highlighted', 'true');
  expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
});

it('marks and scrolls nothing without a note, with another note, or with a malformed id', async () => {
  for (const url of ['/?tab=notes', `/?tab=notes&note=${bob.id}`, '/?tab=notes&note=junk']) {
    mount(url);
    expect(await noteRow()).not.toHaveAttribute('data-highlighted');
    cleanup();
    queryClient.clear();
  }
  expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
});

it.each([
  ['a project note', { task: null }, `/projects/${projectId}?tab=notes&note=${noteId}`],
  [
    'a task note',
    { taskId, task: { id: taskId, title: 'Release' } },
    `/projects/${projectId}?task=${taskId}&note=${noteId}`,
  ],
])('copies an absolute link that opens %s marked', async (_name, extra, path) => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  fetcher.mockImplementation(async (url) => {
    const requestPath = String(url);
    if (requestPath.startsWith(`${base}/filter-options`)) return reply({ authors: [alice] });
    return reply({ items: [{ ...note('Shipped it'), ...extra }] });
  });
  mount('/?tab=notes');
  await noteRow();
  fireEvent.pointerDown(await screen.findByRole('button', { name: /^Actions for/ }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy link' }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(new URL(path, window.location.origin).href),
  );
});

it('hides task notes through an accessible, default-off switch and preserves other params', async () => {
  mount('/?tab=notes&task=t1&children=off&prop_q=keep&note_hideTasks=junk');
  await screen.findByText('Shipped it');
  const toggle = screen.getByRole('switch', { name: 'Hide task notes' });
  expect(toggle).not.toBeChecked();
  // A junk value is off, so no flag reaches the server.
  expect(requested()).toContain(base);
  expect(requested()).toContain(`${base}/filter-options`);

  fireEvent.click(toggle);
  await waitFor(() => expect(requested()).toContain(`${base}?hideTaskItems=true`));
  expect(requested()).toContain(`${base}/filter-options?hideTaskItems=true`);
  expect(toggle).toBeChecked();
  expect(params()).toEqual({
    tab: 'notes',
    task: 't1',
    children: 'off',
    prop_q: 'keep',
    note_hideTasks: '1',
  });

  fireEvent.click(toggle);
  await waitFor(() =>
    expect(params()).toEqual({ tab: 'notes', task: 't1', children: 'off', prop_q: 'keep' }),
  );
});

it('treats the note hide flag alone as active and clears only note params', async () => {
  fetcher.mockImplementation(async (url) =>
    String(url).startsWith(`${base}/filter-options`)
      ? reply({ authors: [] })
      : reply({ items: [] }),
  );
  mount('/?tab=notes&note_hideTasks=1&asset_q=keep');
  expect(await screen.findByText('No notes match the filters')).toBeInTheDocument();
  expect(screen.getByRole('switch', { name: 'Hide task notes' })).toBeChecked();
  expect(requested()).toContain(`${base}?hideTaskItems=true`);
  fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
  await waitFor(() => expect(params()).toEqual({ tab: 'notes', asset_q: 'keep' }));
});

const childId = '00000000-0000-4000-8000-000000000009';
const childTeam = {
  id: '00000000-0000-4000-8000-0000000000d4',
  name: 'Child team',
  level: 'write',
};

it('uses the note own project for its team editor and cache when child notes are listed', async () => {
  const childNote = {
    ...note('Child note'),
    projectId: childId,
    projectName: 'Child',
    canWrite: true,
  };
  fetcher.mockImplementation(async (url, init) => {
    const path = String(url);
    if (path === `/api/projects/${childId}/teams`) return reply({ items: [childTeam] });
    if (path === `/api/notes/${childNote.id}` && init?.method === 'PATCH') return reply(childNote);
    if (path.startsWith(`${base}/filter-options`)) return reply({ authors: [] });
    if (path.startsWith(base)) return reply({ items: [childNote] });
    throw new Error(`Unexpected request ${path}`);
  });
  queryClient.setQueryData(['notes', childId, 'probe'], 1);
  mount('/?tab=notes&children=true');
  await screen.findByText('Child note');
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  // The child's teams are offered, and the parent's are never requested.
  expect(await screen.findByText('Child team')).toBeInTheDocument();
  expect(requested()).not.toContain(`/api/projects/${projectId}/teams`);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(queryClient.getQueryState(['notes', childId, 'probe'])?.isInvalidated).toBe(true),
  );
  // The viewed (parent) list is refreshed too.
  await waitFor(() => expect(requested().filter((url) => url === base).length).toBeGreaterThan(1));
});

it('shows the load error, not the empty state, when the notes list fails', async () => {
  fetcher.mockImplementation(async (url) =>
    String(url).startsWith(`${base}/filter-options`)
      ? reply({ authors: [] })
      : new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }), { status: 500 }),
  );
  mount('/?tab=notes');
  expect(await screen.findByText('The request failed. Try again.')).toBeInTheDocument();
  expect(screen.queryByText('No notes yet')).not.toBeInTheDocument();
});

it('shows the empty state when the notes list is genuinely empty', async () => {
  fetcher.mockImplementation(async (url) =>
    String(url).startsWith(`${base}/filter-options`)
      ? reply({ authors: [] })
      : reply({ items: [] }),
  );
  mount('/?tab=notes');
  expect(await screen.findByText('No notes yet')).toBeInTheDocument();
});

const longBody = (label: string) =>
  `# ${label} heading\n\n${'word '.repeat(120)}\n\n| A | B |\n| --- | --- |\n| cell one | cell two |\n\n![Huge image](https://example.test/a.png)\n\n<b>raw html</b>\n\n<script>alert(1)</script>\n\n@bob@x.test`;

const listNote = (id: string, body: string, over: Record<string, unknown> = {}) => ({
  ...note(body),
  id,
  ...over,
});
const writes = () => fetcher.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');

function serveNotes(items: unknown[], extra: (path: string) => Response | null = () => null) {
  fetcher.mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.startsWith(`${base}/filter-options`)) return reply({ authors: [alice, bob] });
    if (path === `/api/projects/${projectId}/teams` && init?.method !== 'POST')
      return reply({ items: [] });
    const custom = extra(path);
    if (custom) return custom;
    if (path.startsWith(base)) return reply({ items });
    throw new Error(`Unexpected request ${path}`);
  });
}

it('starts long notes compactly with a bounded excerpt and an accessible toggle', async () => {
  serveNotes([listNote('00000000-0000-4000-8000-0000000000e1', longBody('Alpha'))]);
  mount('/?tab=notes');
  const row = (await screen.findByRole('listitem')) as HTMLElement;
  const body = row.querySelector<HTMLElement>('[id^="note-body-"]')!;
  expect(body).toHaveClass('line-clamp-2');
  expect(body.textContent!.length).toBeLessThanOrEqual(EXCERPT_MAX + 1);
  expect(body.textContent).toContain('word word');
  // Table pipes and separators disappear from the excerpt instead of widening the row.
  expect(body.textContent).not.toContain('|');
  expect(body.textContent).not.toContain('---');
  // Multiline, table, image and HTML syntax never render inside the collapsed row.
  expect(row.querySelector('img, table, script, b, h1, blockquote')).toBeNull();
  const toggle = within(row).getByRole('button', { name: 'Show more' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(toggle).toHaveAttribute('aria-controls', body.id);
  expect(writes()).toHaveLength(0);
});

it('expands the full safe Markdown for one row only, independently', async () => {
  serveNotes([
    listNote('00000000-0000-4000-8000-0000000000e1', longBody('Alpha')),
    listNote('00000000-0000-4000-8000-0000000000e2', longBody('Beta')),
  ]);
  mount('/?tab=notes');
  const rows = (await screen.findAllByRole('listitem')) as HTMLElement[];
  expect(rows).toHaveLength(2);
  fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Show more' }));
  const [first, second] = rows as HTMLElement[];
  expect(within(first!).getByRole('heading', { name: 'Alpha heading' })).toBeInTheDocument();
  expect(first!.querySelector('table')).toHaveTextContent('cell one');
  expect(first!.querySelector('img')).toHaveAttribute('alt', 'Huge image');
  expect(first!.querySelector('script, b')).toBeNull();
  expect(within(first!).getByRole('button', { name: 'Show less' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  // The other row keeps its compact excerpt and stays collapsed.
  expect(within(second!).queryByRole('heading', { name: 'Beta heading' })).toBeNull();
  expect(within(second!).getByRole('button', { name: 'Show more' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  fireEvent.click(within(first!).getByRole('button', { name: 'Show less' }));
  expect(within(first!).queryByRole('heading', { name: 'Alpha heading' })).toBeNull();
  expect(
    first!.querySelector<HTMLElement>('[id^="note-body-"]')!.textContent!.length,
  ).toBeLessThanOrEqual(EXCERPT_MAX + 1);
  expect(writes()).toHaveLength(0);
  expect(requested().some((url) => url.includes('/notifications'))).toBe(false);
});

it('shows a short note in full without an expansion control', async () => {
  serveNotes([listNote('00000000-0000-4000-8000-0000000000e1', 'Shipped it')]);
  mount('/?tab=notes');
  const row = (await screen.findByRole('listitem')) as HTMLElement;
  expect(within(row).getByText('Shipped it')).toBeInTheDocument();
  expect(within(row).queryByRole('button', { name: 'Show more' })).toBeNull();
  expect(row.querySelector('[id^="note-body-"]')).toHaveClass('line-clamp-2');
});

it('offers expansion when an unformatted note is visually clipped below the excerpt limit', async () => {
  const body = 'A plain note that wraps onto several lines on a narrow phone viewport.';
  const height = vi
    .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
    .mockImplementation(function (this: HTMLElement) {
      return this.id.startsWith('note-body-') ? 80 : 0;
    });
  const client = vi
    .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
    .mockImplementation(function (this: HTMLElement) {
      return this.id.startsWith('note-body-') ? 40 : 0;
    });
  try {
    serveNotes([listNote('00000000-0000-4000-8000-0000000000e1', body)]);
    mount('/?tab=notes');
    const toggle = await screen.findByRole('button', { name: 'Show more' });
    fireEvent.click(toggle);
    expect(await screen.findByRole('button', { name: 'Show less' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText(body)).toBeVisible();
    expect(writes()).toHaveLength(0);
  } finally {
    height.mockRestore();
    client.mockRestore();
  }
});

it('uses distinct body IDs when the same note appears in two mounted views', async () => {
  serveNotes([listNote('00000000-0000-4000-8000-0000000000e1', longBody('Repeated'))]);
  mount('/?tab=notes');
  mount('/?tab=notes');
  const toggles = await screen.findAllByRole('button', { name: 'Show more' });
  expect(toggles).toHaveLength(2);
  const ids = toggles.map((toggle) => toggle.getAttribute('aria-controls'));
  expect(new Set(ids).size).toBe(2);
  for (const id of ids) expect(document.getElementById(id!)).toBeInTheDocument();
});

it('keeps a short formatted note readable and expandable with its body intact', async () => {
  const body = '**bold** and [docs](https://example.test/a)';
  serveNotes([listNote('00000000-0000-4000-8000-0000000000e1', body, { canWrite: true })]);
  mount('/?tab=notes');
  const row = (await screen.findByRole('listitem')) as HTMLElement;
  const excerpt = row.querySelector<HTMLElement>('[id^="note-body-"]')!;
  expect(excerpt).toHaveTextContent('bold and docs');
  const toggle = within(row).getByRole('button', { name: 'Show more' });
  fireEvent.click(toggle);
  expect(within(row).getByText('bold', { selector: 'strong' })).toBeInTheDocument();
  expect(within(row).getByRole('link', { name: 'docs' })).toBeInTheDocument();
  fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
  expect(within(row).getByLabelText('Note body')).toHaveValue(body);
});

it('keeps the exact stored body in the editor and after a failed save', async () => {
  const body = longBody('Alpha');
  serveNotes(
    [listNote('00000000-0000-4000-8000-0000000000e1', body, { canWrite: true })],
    (path) =>
      path === '/api/notes/00000000-0000-4000-8000-0000000000e1'
        ? new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }), { status: 500 })
        : null,
  );
  mount('/?tab=notes');
  const row = (await screen.findByRole('listitem')) as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
  const textarea = within(row).getByLabelText('Note body');
  expect(textarea).toHaveValue(body);
  fireEvent.change(textarea, { target: { value: `${body}\n\nextra draft line` } });
  fireEvent.click(within(row).getByRole('button', { name: 'Save' }));
  expect(await within(row).findByRole('alert')).toBeInTheDocument();
  expect(within(row).getByLabelText('Note body')).toHaveValue(`${body}\n\nextra draft line`);
  // Expanding is irrelevant while editing, and cancelling restores the compact row.
  expect(within(row).queryByRole('button', { name: 'Show more' })).toBeNull();
  fireEvent.click(within(row).getByRole('button', { name: 'Cancel' }));
  expect(within(row).queryByLabelText('Note body')).toBeNull();
  expect(within(row).getByRole('button', { name: 'Show more' })).toBeInTheDocument();
});

it('keeps ACL actions and associations in both states and none for read-only notes', async () => {
  serveNotes([
    listNote('00000000-0000-4000-8000-0000000000e1', longBody('Alpha'), {
      canWrite: true,
      task: { id: taskId, title: 'Listed task' },
    }),
    listNote('00000000-0000-4000-8000-0000000000e2', longBody('Beta')),
  ]);
  mount('/?tab=notes');
  const rows = (await screen.findAllByRole('listitem')) as HTMLElement[];
  const [writable, readOnly] = rows as HTMLElement[];
  for (const state of ['collapsed', 'expanded'] as const) {
    expect(within(writable!).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(
      within(writable!).getByRole('button', { name: /Actions for Alice/ }),
    ).toBeInTheDocument();
    expect(within(writable!).getByRole('link', { name: 'Task: Listed task' })).toHaveAttribute(
      'href',
      `/projects/${projectId}?tab=tasks&task=${taskId}`,
    );
    expect(within(writable!).getByText('Alice')).toBeInTheDocument();
    if (state === 'collapsed')
      fireEvent.click(within(writable!).getByRole('button', { name: 'Show more' }));
  }
  expect(within(readOnly!).queryByRole('button', { name: 'Edit' })).toBeNull();
  // Read-only notes keep the copy menu but no write actions.
  fireEvent.keyDown(within(readOnly!).getByRole('button', { name: /Actions for Alice/ }), {
    key: 'ArrowDown',
  });
  expect(await screen.findByRole('menuitem', { name: 'Copy link' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: 'Move to project' })).toBeNull();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  expect(within(readOnly!).getByRole('button', { name: 'Show more' })).toBeInTheDocument();
});
