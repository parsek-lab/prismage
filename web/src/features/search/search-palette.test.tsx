import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { SearchPalette } from './search-palette';
import { searchResultPath } from './search-result-path';

const projectId = '00000000-0000-4000-8000-000000000001';
const noteId = '00000000-0000-4000-8000-000000000002';

function Where() {
  const { pathname, search } = useLocation();
  return (
    <output data-testid="where">
      {pathname}
      {search}
    </output>
  );
}
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
Element.prototype.scrollIntoView = vi.fn();
afterEach(() => {
  cleanup();
  queryClient.clear();
});

it.each([
  ['project', `/projects/${noteId}`],
  ['property', `/projects/${projectId}?tab=properties`],
  ['asset', `/projects/${projectId}?tab=assets`],
  ['note', `/projects/${projectId}?tab=notes`],
  ['task', `/projects/${projectId}?tab=tasks`],
] as const)('routes %s search results to their section', (type, expected) => {
  expect(
    searchResultPath({
      type,
      id: noteId,
      projectId: type === 'project' ? null : projectId,
      title: 'Result',
      snippet: '',
    }),
  ).toBe(expected);
});

it('opens with Ctrl+K, searches after 2 characters and opens the project of a note', async () => {
  const fetchMock = vi.fn<typeof fetch>(
    async () =>
      new Response(
        JSON.stringify({
          items: [
            { type: 'note', id: noteId, projectId, title: 'Weekly sync', snippet: 'agenda items' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SearchPalette />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
  const input = await screen.findByPlaceholderText('Search…');
  fireEvent.change(input, { target: { value: 'w' } });
  expect(screen.getByText('Type at least 2 characters.')).toBeInTheDocument();
  fireEvent.change(input, { target: { value: 'weekly' } });
  fireEvent.click(await screen.findByText('Weekly sync'));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/search?q=weekly');
  await waitFor(() =>
    expect(screen.getByTestId('where')).toHaveTextContent(`/projects/${projectId}?tab=notes`),
  );
});
