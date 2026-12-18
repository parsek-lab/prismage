import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import type { Property } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { PropertiesTab } from './properties-tab';
import { reply } from '@/test/http';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const projectId = '00000000-0000-4000-8000-000000000001';
const prod: Property = {
  id: '00000000-0000-4000-8000-000000000010',
  projectId,
  projectName: 'Website',
  key: 'public-url',
  value: 'http://website.com',
  tags: ['prod'],
  canWrite: true,
  teamOverride: false,
  teams: [],
  createdBy: '00000000-0000-4000-8000-000000000002',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const dev: Property = {
  ...prod,
  id: '00000000-0000-4000-8000-000000000011',
  value: 'http://dev.website.com',
  tags: ['dev'],
};

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
});

function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}
function renderTab(url = '/', canWrite = true) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <PropertiesTab projectId={projectId} canWrite={canWrite} />
        <Search />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const requested = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>) =>
  fetcher.mock.calls.map(([url]) => String(url));
const listUrl = (query = '') => `/api/projects/${projectId}/properties${query}`;
const optionsUrl = `${listUrl()}/filter-options`;

it('renders Key | Value rows with their columns and links', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => reply({ items: [prod, dev] })),
  );
  renderTab();

  const links = await screen.findAllByRole('link');
  expect(links.map((link) => link.textContent)).toEqual([
    'http://website.com',
    'http://dev.website.com',
  ]);
  expect(links[0]).toHaveAttribute('href', 'http://website.com/');
  expect(links[0]).toHaveAttribute('target', '_blank');
  expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
  expect(screen.getByRole('columnheader', { name: 'Key' })).toBeInTheDocument();
  expect(screen.getByRole('columnheader', { name: 'Value' })).toBeInTheDocument();
  expect(screen.getByRole('columnheader', { name: 'Tags' })).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Edit public-url' })[0]).toHaveClass(
    'font-mono',
    'text-muted-foreground',
  );
  expect(links[0]).toHaveClass('font-mono');
});

it('searches on the server, keeps unrelated params and clears only its own', async () => {
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    const path = String(url);
    if (path === optionsUrl) return reply({ tags: ['dev', 'prod', 'rare'] });
    return reply({ items: path.includes('q=nomatch') ? [] : [prod] });
  });
  vi.stubGlobal('fetch', fetcher);
  renderTab('/?tab=properties&task=t1&children=off&asset_q=keep&note_q=keep');

  fireEvent.change(await screen.findByLabelText('Search keys and values'), {
    target: { value: 'nomatch' },
  });
  await waitFor(() => expect(requested(fetcher)).toContain(listUrl('?q=nomatch')));
  const search = new URLSearchParams(screen.getByTestId('search').textContent ?? '');
  expect(Object.fromEntries(search)).toEqual({
    tab: 'properties',
    task: 't1',
    children: 'off',
    asset_q: 'keep',
    note_q: 'keep',
    prop_q: 'nomatch',
  });

  expect(await screen.findByText('No properties match the filters')).toBeInTheDocument();
  // Only the header action remains: the empty state offers no create button while filtering.
  expect(screen.getAllByRole('button', { name: 'New property' })).toHaveLength(1);
  fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
  await waitFor(() =>
    expect(
      Object.fromEntries(new URLSearchParams(screen.getByTestId('search').textContent ?? '')),
    ).toEqual({ tab: 'properties', task: 't1', children: 'off', asset_q: 'keep', note_q: 'keep' }),
  );
});

it('offers every facet tag and filters by the chosen tag on the server', async () => {
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    const path = String(url);
    if (path === optionsUrl) return reply({ tags: ['dev', 'prod', 'rare'] });
    return reply({ items: [path.includes('tag=dev') ? dev : prod] });
  });
  vi.stubGlobal('fetch', fetcher);
  renderTab();

  // `rare` is in no loaded row: the options come from the facet endpoint, not the list.
  expect(await screen.findByRole('button', { name: 'rare' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'dev' }));
  await waitFor(() => expect(requested(fetcher)).toContain(listUrl('?tag=dev')));
  await waitFor(() => expect(screen.getByRole('link').textContent).toBe('http://dev.website.com'));
  expect(screen.getByTestId('search')).toHaveTextContent('?prop_tag=dev');
});

it('keeps a selected tag visible when the facet no longer lists it', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url) =>
      String(url) === optionsUrl ? reply({ tags: [] }) : reply({ items: [] }),
    ),
  );
  renderTab('/?prop_tag=gone');
  expect(await screen.findByRole('button', { name: 'gone' })).toBeInTheDocument();
});

it('puts tags in their own column and opens Edit from the key or the overflow menu', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url) =>
      reply({ items: String(url).includes('suggestions') ? [] : [prod] }),
    ),
  );
  renderTab();
  const row = (await screen.findByRole('link')).closest('tr')!;
  const cells = within(row).getAllByRole('cell');
  expect(cells).toHaveLength(3);
  expect(within(cells[1]!).queryByText('prod')).not.toBeInTheDocument();
  expect(within(cells[2]!).getByText('prod')).toBeInTheDocument();
  expect(within(row).queryByText('Private')).not.toBeInTheDocument();

  fireEvent.click(within(row).getByRole('button', { name: 'Edit public-url' }));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  expect(screen.getByLabelText('Key')).toHaveValue('public-url');
  expect(screen.queryByLabelText('Visibility')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  fireEvent.keyDown(within(row).getByRole('button', { name: 'Actions for public-url' }), {
    key: 'Enter',
  });
  expect(await screen.findByRole('menuitem', { name: 'Copy ID' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Copy link' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  expect(screen.getByLabelText('Key')).toHaveValue('public-url');
});

it('renders unsafe URL schemes as plain text and hides editing actions for readers', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () =>
      reply({ items: [{ ...prod, canWrite: false, value: 'javascript:alert(1)' }] }),
    ),
  );
  renderTab('/', false);
  expect(await screen.findByText('javascript:alert(1)')).toHaveClass('font-mono');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.getByText('public-url')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Edit public-url' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'New property' })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Actions for public-url' }), {
    key: 'Enter',
  });
  expect(await screen.findByRole('menuitem', { name: 'Copy ID' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Copy link' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Edit' })).not.toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
});

it('holds suggestion queries while the property dialog is closed', async () => {
  const fetcher = vi.fn<typeof fetch>(async (url) =>
    String(url).includes('filter-options') ? reply({ tags: ['prod'] }) : reply({ items: [prod] }),
  );
  vi.stubGlobal('fetch', fetcher);
  const suggestions = () =>
    requested(fetcher).filter((url) => url.includes('/suggestions/')).length;
  renderTab();
  await screen.findByText('public-url');
  expect(suggestions()).toBe(0);

  fireEvent.click(screen.getByRole('button', { name: 'New property' }));
  await waitFor(() => expect(suggestions()).toBe(2));

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  // Closing disables the queries: nothing is re-requested for a dialog nobody can see.
  await new Promise((done) => setTimeout(done, 300));
  expect(suggestions()).toBe(2);
});

it('creates a property with a normalized key and tag from the dialog', async () => {
  const fetchMock = vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input);
    if (options?.method === 'POST') return reply({ ...prod }, 201);
    if (path.includes('/suggestions/keys')) return reply({ items: ['public-url'] });
    if (path.includes('/suggestions/tags')) return reply({ items: ['prod'] });
    return reply({ items: [prod] });
  });
  vi.stubGlobal('fetch', fetchMock);
  renderTab();

  fireEvent.click(await screen.findByRole('button', { name: 'New property' }));
  const keyInput = screen.getByLabelText('Key');
  fireEvent.change(keyInput, { target: { value: ' Public-URL ' } });
  fireEvent.click(await screen.findByRole('button', { name: 'public-url' }));
  expect(keyInput).toHaveValue('public-url');

  fireEvent.change(screen.getByLabelText('Value'), {
    target: { value: 'http://dev.website.com' },
  });
  const tagInput = screen.getByLabelText('Tags');
  fireEvent.change(tagInput, { target: { value: ' DEV ' } });
  fireEvent.keyDown(tagInput, { key: 'Enter' });
  expect(await screen.findByLabelText('Remove tag dev')).toBeInTheDocument();

  fireEvent.submit(screen.getByLabelText('Key').closest('form')!);

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(true),
  );
  const call = fetchMock.mock.calls.find(([, options]) => options?.method === 'POST');
  expect(call?.[0]).toBe(`/api/projects/${projectId}/properties`);
  expect(new Headers(call?.[1]?.headers).get('X-Requested-With')).toBe('prismage');
  expect(JSON.parse(call?.[1]?.body as string)).toEqual({
    key: 'public-url',
    value: 'http://dev.website.com',
    tags: ['dev'],
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('marks items with a team override', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => reply({ items: [{ ...prod, teamOverride: true }, dev] })),
  );
  renderTab();
  expect(await screen.findAllByText('Restricted')).toHaveLength(1);
});

it('starts a new property from a blank form after saving one', async () => {
  const fetchMock = vi.fn<typeof fetch>(async (input, options) => {
    if (options?.method === 'POST') return reply({ ...prod }, 201);
    if (String(input).includes('/suggestions/')) return reply({ items: [] });
    return reply({ items: [prod] });
  });
  vi.stubGlobal('fetch', fetchMock);
  renderTab();

  fireEvent.click(await screen.findByRole('button', { name: 'New property' }));
  fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'first-key' } });
  fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'first-value' } });
  fireEvent.change(screen.getByLabelText('Tags'), { target: { value: 'first-tag' } });
  fireEvent.keyDown(screen.getByLabelText('Tags'), { key: 'Enter' });
  fireEvent.submit(screen.getByLabelText('Key').closest('form')!);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  // Closing after a save is programmatic: the draft must not leak into the next dialog.
  fireEvent.click(screen.getByRole('button', { name: 'New property' }));
  expect(await screen.findByLabelText('Key')).toHaveValue('');
  expect(screen.getByLabelText('Value')).toHaveValue('');
  expect(screen.getByLabelText('Tags')).toHaveValue('');
  expect(screen.queryByLabelText('Remove tag first-tag')).not.toBeInTheDocument();
});

it('copies a value from the grid and confirms the outcome', async () => {
  const copy = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url) =>
      String(url) === optionsUrl ? reply({ tags: [] }) : reply({ items: [prod, dev] }),
    ),
  );
  renderTab();

  const buttons = await screen.findAllByRole('button', { name: /^Copy value of / });
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
    'Copy value of public-url',
    'Copy value of public-url',
  ]);
  fireEvent.click(buttons[1]!);
  await waitFor(() => expect(copy).toHaveBeenCalledWith('http://dev.website.com'));
  expect(toast.success).toHaveBeenCalledWith('Value copied');
  expect(toast.error).not.toHaveBeenCalled();
});

it('reports a clipboard failure instead of claiming the copy succeeded', async () => {
  const copy = vi.fn(async () => {
    throw new Error('denied');
  });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url) =>
      String(url) === optionsUrl ? reply({ tags: [] }) : reply({ items: [prod] }),
    ),
  );
  renderTab();

  fireEvent.click(await screen.findByRole('button', { name: 'Copy value of public-url' }));
  await waitFor(() => expect(copy).toHaveBeenCalledWith('http://website.com'));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('Copy failed. Check clipboard permissions.'),
  );
  expect(toast.success).not.toHaveBeenCalled();
});
