import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useNote } from './use-notes';

const projectId = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
afterEach(() => vi.unstubAllGlobals());

it('requests the exact note and refreshes it under the existing project-note prefix', async () => {
  let body = 'Mentioned note';
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(
        JSON.stringify({
          id,
          projectId,
          projectName: 'Project',
          taskId: null,
          task: null,
          body,
          teamOverride: false,
          teams: [],
          canWrite: false,
          createdBy: { id, name: 'Writer', email: 'writer@example.com', avatarUrl: null },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
        { status: 200 },
      ),
  );
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(() => useNote(projectId, id), { wrapper });
  await waitFor(() => expect(view.result.current.data?.body).toBe('Mentioned note'));
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(`/api/notes/${id}`);
  body = 'Updated mentioned note';
  await client.invalidateQueries({ queryKey: ['notes', projectId] });
  await waitFor(() => expect(view.result.current.data?.body).toBe(body));
  expect(fetcher).toHaveBeenCalledTimes(2);
  view.unmount();
  client.clear();
});
