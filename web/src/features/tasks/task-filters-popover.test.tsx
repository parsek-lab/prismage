import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { TaskFilters } from './task-filters';
import type { TaskFilters as Filters } from './task-filter-state';
import type { TaskFilterOptions } from 'shared';

/** `tags` values sent upstream, in call order: the URL payload the filters produce. */
let tagPatches: (string | null)[] = [];

const ME = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Me Myself',
  email: 'me@example.test',
  avatarUrl: null,
  isService: false,
};

function Harness({
  initialTags,
  projectId,
  options,
  assigneeId,
}: {
  initialTags?: string;
  projectId?: string;
  options?: TaskFilterOptions;
  assigneeId?: string;
}) {
  const [tags, setTags] = useState<string | undefined>(initialTags);
  const filters: Filters = {
    assignee: 'all',
    assigneeId,
    tags: tags ? tags.split(',') : undefined,
  };
  return (
    <TaskFilters
      filters={filters}
      search=""
      projectScoped={!!projectId}
      projectId={projectId}
      options={options}
      includeChildren={false}
      change={(patch) => {
        if ('tags' in patch) {
          tagPatches.push(patch.tags);
          setTags(patch.tags ?? undefined);
        }
      }}
      clear={() => {}}
    />
  );
}

function renderFilters(initialTags?: string, projectId?: string) {
  const ui = (id?: string) => (
    <QueryClientProvider client={queryClient}>
      <Harness initialTags={initialTags} projectId={id} />
    </QueryClientProvider>
  );
  const view = render(ui(projectId));
  return { switchTo: (id: string) => view.rerender(ui(id)) };
}

/** Text of every tag checkbox, in display order. */
const tagOptions = () =>
  screen.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent?.trim() ?? '');

const checkedOptions = () =>
  screen
    .getAllByRole('checkbox')
    .filter((box) => box.getAttribute('aria-checked') === 'true')
    .map((box) => box.closest('label')?.textContent?.trim() ?? '');

const option = (tag: string) =>
  screen.getAllByRole('checkbox').find((box) => box.closest('label')?.textContent?.trim() === tag)!;

const toggle = (tag: string) => fireEvent.click(option(tag));

const openPopover = () => fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));

function stubTags(items: string[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      if (new URL(path, 'http://localhost').pathname === '/api/suggestions/tags')
        return new Response(JSON.stringify({ items }), { status: 200 });
      throw new Error(`Unexpected test request: ${path}`);
    }),
  );
}

beforeEach(() => {
  tagPatches = [];
  queryClient.clear();
  // The signed-in user is always cached by the app shell before any page renders.
  queryClient.setQueryData(['me'], ME);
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
  stubTags(['function', 'layout', 'product']);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('keeps suggestion order while tags are selected and deselected', async () => {
  renderFilters();
  openPopover();
  await waitFor(() => expect(tagOptions()).toEqual(['function', 'layout', 'product']));

  toggle('product');
  toggle('function');
  expect(tagOptions()).toEqual(['function', 'layout', 'product']);
  expect(checkedOptions()).toEqual(['function', 'product']);

  toggle('function');
  expect(tagOptions()).toEqual(['function', 'layout', 'product']);
  expect(checkedOptions()).toEqual(['product']);
});

it('encodes the tags payload in selection order', async () => {
  renderFilters();
  openPopover();
  await waitFor(() => expect(tagOptions()).toHaveLength(3));

  toggle('layout');
  toggle('function');
  toggle('function');

  expect(tagPatches).toEqual(['layout', 'layout,function', 'layout']);
});

it('shows a selected tag missing from the suggestions and keeps its position', async () => {
  renderFilters('zebra');
  openPopover();
  // Already-selected tags keep their position; late suggestions are appended after them.
  await waitFor(() => expect(tagOptions()).toEqual(['zebra', 'function', 'layout', 'product']));
  expect(checkedOptions()).toEqual(['zebra']);

  toggle('function');
  toggle('zebra');
  expect(tagOptions()).toEqual(['zebra', 'function', 'layout', 'product']);
  expect(tagPatches).toEqual(['zebra,function', 'function']);
});

it('does not duplicate a selected tag that is also a suggestion', async () => {
  renderFilters('layout,function');
  openPopover();
  await waitFor(() => expect(tagOptions()).toEqual(['layout', 'function', 'product']));
  expect(option('layout')).toBeInTheDocument();
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
});

it('keeps selected tags and stays stocked when suggestions return late', async () => {
  let resolve: (items: string[]) => void = () => {};
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((done) => {
          resolve = (items) => done(new Response(JSON.stringify({ items }), { status: 200 }));
        }),
    ),
  );

  renderFilters('zebra');
  openPopover();
  expect(tagOptions()).toEqual(['zebra']);

  await act(async () => resolve(['function', 'layout']));
  await waitFor(() => expect(tagOptions()).toEqual(['zebra', 'function', 'layout']));
  expect(checkedOptions()).toEqual(['zebra']);
});

it('appends new suggestions without reshuffling the open popover', async () => {
  renderFilters();
  openPopover();
  await waitFor(() => expect(tagOptions()).toEqual(['function', 'layout', 'product']));

  toggle('layout');
  await act(async () => {
    queryClient.setQueryData(['suggestions', 'tags', '', null, false], {
      items: ['product', 'layout', 'function', 'incident'],
    });
  });

  await waitFor(() => expect(tagOptions()).toEqual(['function', 'layout', 'product', 'incident']));
  expect(checkedOptions()).toEqual(['layout']);
});

it('does not request tag suggestions until the tags popover is open', async () => {
  renderFilters();
  expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  openPopover();
  await waitFor(() => expect(tagOptions()).toHaveLength(3));
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
});

it('lists nothing but the selected tags when suggestions are empty', async () => {
  stubTags([]);
  renderFilters('beta,alpha');
  openPopover();
  await waitFor(() => expect(tagOptions()).toEqual(['beta', 'alpha']));
  expect(within(option('beta').closest('label')!).getByText('beta')).toBeVisible();
});

it('never shows another project vocabulary while a new scope loads, but keeps selected tags', async () => {
  let releaseB: () => void = () => {};
  const gateB = new Promise<void>((resolve) => (releaseB = resolve));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'http://localhost');
      expect(url.pathname).toBe('/api/suggestions/tags');
      if (url.searchParams.get('projectId') === 'project-a')
        return new Response(JSON.stringify({ items: ['a-only', 'shared'] }), { status: 200 });
      await gateB;
      return new Response(JSON.stringify({ items: ['b-only', 'shared'] }), { status: 200 });
    }),
  );
  const view = renderFilters('shared', 'project-a');
  openPopover();
  await waitFor(() => expect(tagOptions()).toEqual(['shared', 'a-only']));

  view.switchTo('project-b');
  await waitFor(() => expect(tagOptions()).toEqual(['shared']));
  expect(checkedOptions()).toEqual(['shared']);

  releaseB();
  await waitFor(() => expect(tagOptions()).toEqual(['b-only', 'shared']));
  expect(screen.queryByText('a-only')).toBeNull();
});

it('lists the current user only as "Assigned to me" and projects alphabetically', () => {
  const other = { ...ME, id: '00000000-0000-4000-8000-000000000002', name: 'Other Person' };
  const project = (n: number, name: string) => ({
    id: `00000000-0000-4000-8000-00000000010${n}`,
    name,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <Harness
        options={{
          assignees: [ME, other],
          projects: [project(1, 'beta'), project(2, 'Alpha'), project(3, 'gamma')],
        }}
      />
    </QueryClientProvider>,
  );
  stubTags([]);
  openPopover();
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter by assignee' }), { key: 'Enter' });
  const assignees = screen.getAllByRole('option').map((option) => option.textContent);
  expect(assignees).toContain('Other Person');
  expect(assignees).toContain('Assigned to me');
  expect(assignees).not.toContain('Me Myself');
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Filter by project' }), { key: 'Enter' });
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
    'All projects',
    'Alpha',
    'beta',
    'gamma',
  ]);
});

it('shows a filter on the current user id as "Assigned to me"', () => {
  render(
    <QueryClientProvider client={queryClient}>
      <Harness assigneeId={ME.id} options={{ assignees: [ME], projects: [] }} />
    </QueryClientProvider>,
  );
  stubTags([]);
  openPopover();
  expect(screen.getByRole('combobox', { name: 'Filter by assignee' })).toHaveTextContent(
    'Assigned to me',
  );
});
