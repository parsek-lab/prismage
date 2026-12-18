import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TaskFilterOptions } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { TaskFilters } from './task-filters';
import { readTaskFilters } from './task-filter-state';

const projectA = '00000000-0000-4000-8000-0000000000a1';
const user = '00000000-0000-4000-8000-0000000000a2';
const options: TaskFilterOptions = {
  projects: [
    { id: projectA, name: 'Atlas' },
    { id: '00000000-0000-4000-8000-0000000000a3', name: 'Nimbus' },
  ],
  assignees: [{ id: user, name: 'Mara', email: 'mara@example.com', avatarUrl: null }],
};
let patches: Record<string, string | null>[] = [];

function Harness({ query, scoped = false }: { query: string; scoped?: boolean }) {
  const [params, setParams] = useState(new URLSearchParams(query));
  return (
    <TaskFilters
      filters={readTaskFilters(params, scoped ? projectA : undefined, false)}
      search=""
      options={options}
      projectScoped={scoped}
      projectId={scoped ? projectA : undefined}
      includeChildren={false}
      change={(patch) => {
        patches.push(patch);
        const next = new URLSearchParams(params);
        for (const [key, value] of Object.entries(patch))
          if (value) next.set(key, value);
          else next.delete(key);
        setParams(next);
      }}
      clear={() => setParams(new URLSearchParams('assignee=all'))}
    />
  );
}
const renderFilters = (query: string, scoped = false) => {
  patches = [];
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness query={query} scoped={scoped} />
    </QueryClientProvider>,
  );
};
const filtersButton = () => screen.getByRole('button', { name: /^Filters/ });

beforeEach(() => {
  queryClient.clear();
  for (const [name, value] of Object.entries({
    scrollIntoView: vi.fn(),
    hasPointerCapture: () => false,
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
  }))
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ items: ['ui'] }), { status: 200 }),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('counts panel chips in the badge and the popover header, not search or statuses', async () => {
  renderFilters(`assignee=all&project=${projectA}&assigneeId=${user}&tags=ui&statuses=done`);
  expect(filtersButton()).toHaveTextContent('3');
  fireEvent.click(filtersButton());
  expect(within(await screen.findByRole('dialog')).getByText('3 active')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Reset panel' })).toBeVisible();
});

it('offers Project only when it applies: always globally, never in a root-only project', async () => {
  const global = renderFilters('assignee=all');
  fireEvent.click(filtersButton());
  expect(await screen.findByRole('combobox', { name: 'Filter by project' })).toBeVisible();
  global.unmount();
  renderFilters('assignee=all', true);
  fireEvent.click(filtersButton());
  await screen.findByRole('combobox', { name: 'Filter by assignee' });
  expect(screen.queryByRole('combobox', { name: 'Filter by project' })).not.toBeInTheDocument();
});

it('applies a choice at once and keeps the popover open while a Select closes', async () => {
  renderFilters('assignee=all');
  fireEvent.click(filtersButton());
  fireEvent.click(await screen.findByRole('combobox', { name: 'Filter by assignee' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Mara' }));
  await waitFor(() => expect(patches).toEqual([{ assignee: 'all', assigneeId: user }]));
  expect(screen.getByRole('button', { name: 'Reset panel' })).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Filter by assignee' })).toHaveTextContent('Mara');
});

it('resets only the panel fields', async () => {
  renderFilters(`assignee=all&assigneeId=${user}&project=${projectA}&tags=ui&q=x&statuses=done`);
  fireEvent.click(filtersButton());
  fireEvent.click(await screen.findByRole('button', { name: 'Reset panel' }));
  expect(patches).toEqual([
    { project: null, taskProject: null, tags: null, assignee: 'all', assigneeId: null },
  ]);
  await waitFor(() => expect(screen.queryByText(/Active:/)).not.toBeInTheDocument());
  expect(screen.getByRole('button', { name: /^Status: Done/ })).toBeVisible();
});

it('closes with Done and with Escape, returning focus to the Filters button', async () => {
  renderFilters('assignee=all');
  fireEvent.click(filtersButton());
  fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument(),
  );
  expect(filtersButton()).toHaveFocus();
  fireEvent.click(filtersButton());
  const reset = await screen.findByRole('button', { name: 'Reset panel' });
  fireEvent.keyDown(reset, { key: 'Escape' });
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument(),
  );
  expect(filtersButton()).toHaveFocus();
});
