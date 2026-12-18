import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Project } from 'shared';
import '@/i18n';
import { SEARCH_DEBOUNCE_MS } from '@/lib/use-debounced-value';
import { ProjectsPage } from './projects-page';
import { uid } from '@/test/http';

const date = '2026-01-01T00:00:00.000Z';
const rows: Project[] = [
  {
    id: uid(2),
    name: 'Alpha 100%_release',
    status: 'active',
    cover: null,
    parent: null,
    todoCount: 0,
    description: null,
    createdAt: date,
    updatedAt: date,
  },
  {
    id: uid(3),
    name: 'Alpha plan',
    status: 'planned',
    cover: null,
    parent: null,
    todoCount: 0,
    description: null,
    createdAt: date,
    updatedAt: date,
  },
];
function mount(dataset: Project[] = rows) {
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input), 'http://localhost');
    let items: unknown[] = [];
    if (url.pathname === '/api/projects') {
      const q = url.searchParams.get('q')?.toLowerCase();
      const status = url.searchParams.get('status');
      items = dataset.filter(
        (row) => (!q || row.name.toLowerCase().includes(q)) && (!status || row.status === status),
      );
    }
    return new Response(JSON.stringify({ items }), {
      headers: { 'Content-Type': 'application/json' },
    });
  });
  renderWith(fetcher);
  return fetcher;
}
function renderWith(fetcher: typeof fetch) {
  vi.stubGlobal('fetch', fetcher);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <ProjectsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});
/** Types a search and fires exactly one debounce interval on a controlled clock, then restores it. */
function typeSearch(input: HTMLElement, value: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent.change(input, { target: { value } });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
}
/** Asserts the exact request URL and reports every URL actually requested when it is missing. */
function expectRequested(fetcher: ReturnType<typeof mount>, url: string) {
  const urls = fetcher.mock.calls.map(([input]) => String(input));
  expect(urls.includes(url), `Expected ${url}. Observed URLs: ${JSON.stringify(urls)}`).toBe(true);
}
async function select(name: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('option', { name: option }));
}
it('retains one bounded, named project search and sends literal trimmed text to the API', async () => {
  const fetcher = mount();
  await screen.findByRole('link', { name: rows[0]!.name });
  const search = screen.getByRole('textbox', { name: 'Search projects' });
  expect(search).toHaveAttribute('maxlength', '100');
  expect(screen.getAllByRole('textbox', { name: 'Search projects' })).toHaveLength(1);
  typeSearch(search, '  100%_RELEASE  ');
  await waitFor(() => expectRequested(fetcher, '/api/projects?q=100%25_RELEASE'));
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: 'Alpha plan' })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole('link', { name: rows[0]!.name })).toBeInTheDocument();
});
it('negative control: the search URL assertion rejects a wrong query or encoding', async () => {
  const fetcher = mount();
  await screen.findByRole('link', { name: rows[0]!.name });
  typeSearch(screen.getByRole('textbox', { name: 'Search projects' }), '  100%_RELEASE  ');
  expectRequested(fetcher, '/api/projects?q=100%25_RELEASE');
  for (const wrong of [
    '/api/projects?q=100%_RELEASE',
    '/api/projects?q=++100%25_RELEASE++',
    '/api/projects?q=100%25_release',
  ])
    expect(() => expectRequested(fetcher, wrong)).toThrow(
      'Observed URLs: ["/api/teams?mine=true","/api/teams","/api/projects","/api/projects?q=100%25_RELEASE"]',
    );
});
it('combines search/status, distinguishes no results, and clears every filter', async () => {
  const fetcher = mount();
  await screen.findByRole('link', { name: 'Alpha plan' });
  expect(fetcher.mock.calls.some(([url]) => String(url) === '/api/projects')).toBe(true);
  fireEvent.change(screen.getByRole('textbox', { name: 'Search projects' }), {
    target: { value: '100%_release' },
  });
  await select('Filter by status', 'Planned');
  expect(await screen.findByText('No projects match these filters')).toBeInTheDocument();
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some(([url]) => {
        const params = new URL(String(url), 'http://localhost').searchParams;
        return (
          params.get('q') === '100%_release' &&
          params.get('status') === 'planned' &&
          !params.has('clientId') &&
          !params.has('hasOpenTasks')
        );
      }),
    ).toBe(true),
  );
  fireEvent.click(
    within(
      screen
        .getByText('No projects match these filters')
        .closest('[data-slot=empty]') as HTMLElement,
    ).getByRole('button', { name: 'Clear filters' }),
  );
  expect(await screen.findByRole('link', { name: 'Alpha plan' })).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Search projects' })).toHaveValue('');
  expect(screen.getByRole('combobox', { name: 'Filter by status' })).toHaveTextContent(
    'All statuses',
  );
  expect(screen.queryByRole('combobox', { name: 'Filter by client' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
});
it('sends one request for a typing burst and keeps the previous rows until it lands', async () => {
  const pending: (() => void)[] = [];
  const fetcher = vi.fn<typeof fetch>((input) => {
    const url = new URL(String(input), 'http://localhost');
    const q = url.searchParams.get('q')?.toLowerCase();
    const items = rows.filter((row) => !q || row.name.toLowerCase().includes(q));
    const body = JSON.stringify({ items });
    if (!q)
      return Promise.resolve(
        new Response(body, { headers: { 'Content-Type': 'application/json' } }),
      );
    // A searched response stays in flight until the test releases it.
    return new Promise((resolve) => {
      pending.push(() =>
        resolve(new Response(body, { headers: { 'Content-Type': 'application/json' } })),
      );
    });
  });
  renderWith(fetcher);
  await screen.findByRole('link', { name: 'Alpha plan' });
  const searches = () =>
    fetcher.mock.calls.filter(([url]) =>
      new URL(String(url), 'http://localhost').searchParams.has('q'),
    );
  const box = screen.getByRole('textbox', { name: 'Search projects' });
  fireEvent.change(box, { target: { value: '1' } });
  fireEvent.change(box, { target: { value: '10' } });
  fireEvent.change(box, { target: { value: '100' } });
  expect(searches()).toHaveLength(0);
  // Nothing is blanked while the paused burst is still only local state.
  expect(screen.getByRole('link', { name: 'Alpha plan' })).toBeInTheDocument();
  await waitFor(() => expect(searches()).toHaveLength(1));
  expect(String(searches()[0]![0])).toBe('/api/projects?q=100');
  // The request is still in flight: the previous rows stay on screen.
  expect(screen.getByRole('link', { name: 'Alpha plan' })).toBeInTheDocument();
  pending[0]!();
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: 'Alpha plan' })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole('link', { name: rows[0]!.name })).toBeInTheDocument();
});

it('omits whitespace-only search without changing normal discovery', async () => {
  mount();
  await screen.findByRole('link', { name: 'Alpha plan' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Search projects' }), {
    target: { value: '   ' },
  });
  expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Alpha plan' })).toBeInTheDocument();
});
it('has no edit column: only the cover and the name link to the project', async () => {
  mount();
  await screen.findByRole('link', { name: 'Alpha plan' });
  expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
    'Cover',
    'Name',
    'Status',
    'Updated',
  ]);
  expect(screen.queryByRole('link', { name: /^Edit project/ })).not.toBeInTheDocument();
  const row = screen.getByRole('link', { name: rows[0]!.name }).closest('tr') as HTMLElement;
  expect(within(row).getAllByRole('link')).toHaveLength(2);
});
it('links every thumbnail, image or placeholder, to its project and keeps the title link separate', async () => {
  const withCover: Project = {
    ...rows[1]!,
    id: uid(4),
    name: 'Alpha cover',
    cover: { linkId: uid(5), assetId: uid(6) },
  };
  mount([withCover, rows[0]!]);
  const table = await screen.findByRole('table');
  const renderedRows = within(table).getAllByRole('row').slice(1);
  expect(renderedRows).toHaveLength(2);

  const coverLink = within(renderedRows[0]!).getByRole('link', {
    name: 'Open project Alpha cover',
  });
  expect(coverLink).toHaveAttribute('href', `/projects/${uid(4)}`);
  expect(coverLink).toHaveClass('min-h-11', 'focus-visible:ring-3');
  const image = within(coverLink).getByRole('img');
  expect(image.tagName).toBe('IMG');
  expect(image).toHaveAttribute('alt', 'Alpha cover');
  expect(image).toHaveClass('h-9', 'w-16', 'p-1', 'object-contain');
  expect(image).not.toHaveClass('bg-zinc-600');
  expect(image).not.toHaveClass('dark:bg-muted');
  expect(coverLink.querySelector('a, button')).toBeNull();

  const placeholderLink = within(renderedRows[1]!).getByRole('link', {
    name: `Open project ${rows[0]!.name}`,
  });
  expect(placeholderLink).toHaveAttribute('href', `/projects/${rows[0]!.id}`);
  const placeholder = within(placeholderLink).getByRole('img', { name: 'No cover' });
  expect(placeholder).toHaveClass('h-9', 'w-16', 'p-1');
  expect(placeholder).not.toHaveClass('bg-zinc-600');
  expect(placeholder).not.toHaveClass('dark:bg-muted');

  // The title links stay distinct from the thumbnail links.
  expect(within(renderedRows[0]!).getByRole('link', { name: 'Alpha cover' })).toHaveAttribute(
    'href',
    `/projects/${uid(4)}`,
  );
  expect(within(renderedRows[1]!).getByRole('link', { name: rows[0]!.name })).toHaveAttribute(
    'href',
    `/projects/${rows[0]!.id}`,
  );
  expect(table.querySelector('a a')).toBeNull();
});
it('groups children after their parent in server order with child-only indentation and no subtitle', async () => {
  const parent = rows[0]!;
  const otherRoot = rows[1]!;
  const firstChild: Project = {
    ...parent,
    id: uid(4),
    name: 'First child',
    parent: { id: parent.id, name: parent.name },
  };
  const secondChild: Project = { ...firstChild, id: uid(5), name: 'Second child' };
  const otherChild: Project = {
    ...firstChild,
    id: uid(6),
    name: 'Other child',
    parent: { id: otherRoot.id, name: otherRoot.name },
  };
  mount([firstChild, otherRoot, secondChild, parent, otherChild]);
  await screen.findByRole('link', { name: parent.name });
  const table = screen.getByRole('table');
  expect(table.querySelectorAll('tbody')).toHaveLength(1);
  const renderedRows = within(table).getAllByRole('row').slice(1);
  const expected = [otherRoot, otherChild, parent, firstChild, secondChild];
  expect(renderedRows).toHaveLength(expected.length);
  for (const [index, project] of expected.entries()) {
    const row = renderedRows[index]!;
    const name = within(row).getByRole('link', { name: project.name });
    expect(name).toHaveAttribute('href', `/projects/${project.id}`);
    const nameCell = name.closest('td')!;
    if (project.parent) {
      expect(nameCell).toHaveClass('pl-6');
      expect(nameCell.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
    } else {
      expect(nameCell).not.toHaveClass('pl-6');
      expect(nameCell.querySelector('[aria-hidden="true"]')).toBeNull();
    }
  }
  expect(within(table).queryByText(/^Part of /)).not.toBeInTheDocument();
});
it('keeps a child whose parent is missing in server order as an unindented top-level row', async () => {
  const orphan: Project = {
    ...rows[0]!,
    parent: { id: uid(99), name: 'Missing parent' },
  };
  mount([orphan, rows[1]!]);
  await screen.findByRole('link', { name: orphan.name });
  const table = screen.getByRole('table');
  const renderedRows = within(table).getAllByRole('row').slice(1);
  expect(renderedRows).toHaveLength(2);
  const name = within(renderedRows[0]!).getByRole('link', { name: orphan.name });
  expect(name.closest('td')).not.toHaveClass('pl-6');
  expect(name.closest('td')!.querySelector('[aria-hidden="true"]')).toBeNull();
  expect(within(renderedRows[1]!).getByRole('link', { name: rows[1]!.name })).toBeInTheDocument();
  expect(within(table).queryByText(/^Part of /)).not.toBeInTheDocument();
});
it('shows the load error, not the empty state, when the project list fails', async () => {
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }), { status: 500 }),
  );
  vi.stubGlobal('fetch', fetcher);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <ProjectsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText('The request failed. Try again.')).toBeInTheDocument();
  expect(screen.queryByText('No projects yet')).not.toBeInTheDocument();
});

it('shows the empty state when there are genuinely no projects', async () => {
  mount([]);
  expect(await screen.findByText('No projects yet')).toBeInTheDocument();
});
