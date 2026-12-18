import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useProjects } from './use-projects';

afterEach(() => vi.unstubAllGlobals());

it('serializes hasTodoTasks, hasMyTodoTasks and hasOpenTasks separately', async () => {
  const fetcher = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify({ items: [] }), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const todo = renderHook(() => useProjects({ hasTodoTasks: true }), { wrapper });
  const open = renderHook(() => useProjects({ hasOpenTasks: true }), { wrapper });
  const mine = renderHook(() => useProjects({ hasMyTodoTasks: true }), { wrapper });
  await waitFor(() =>
    expect(
      todo.result.current.isSuccess &&
        open.result.current.isSuccess &&
        mine.result.current.isSuccess,
    ).toBe(true),
  );
  const urls = fetcher.mock.calls.map(([p]) => String(p));
  expect(urls).toContain('/api/projects?hasTodoTasks=true');
  expect(urls).toContain('/api/projects?hasOpenTasks=true');
  expect(urls).toContain('/api/projects?hasMyTodoTasks=true');
});
