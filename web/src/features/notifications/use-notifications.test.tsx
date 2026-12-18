import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useMarkNotificationRead, useNotifications } from './use-notifications';

afterEach(() => vi.unstubAllGlobals());

it('uses separate keys and the unread URL, and one mark-read refreshes both lists', async () => {
  const fetcher = vi.fn<typeof fetch>(
    async (path) =>
      new Response(
        JSON.stringify(
          String(path).includes('read') && !String(path).includes('unread=')
            ? { unreadCount: 0 }
            : { items: [], unreadCount: 0 },
        ),
        { status: 200 },
      ),
  );
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => ({
      all: useNotifications(),
      unread: useNotifications({ unread: true }),
      mark: useMarkNotificationRead(),
    }),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.all.isSuccess && result.current.unread.isSuccess).toBe(true),
  );
  const urls = () => fetcher.mock.calls.map(([p]) => String(p));
  expect(urls().filter((u) => u.endsWith('/notifications'))).toHaveLength(1);
  expect(urls().filter((u) => u.endsWith('/notifications?unread=true'))).toHaveLength(1);
  expect(client.getQueryCache().findAll({ queryKey: ['notifications'] })).toHaveLength(2);
  result.current.mark.mutate('00000000-0000-4000-8000-000000000001');
  await waitFor(() => expect(urls().filter((u) => u.endsWith('?unread=true'))).toHaveLength(2));
  expect(urls().filter((u) => u.endsWith('/notifications'))).toHaveLength(2);
});
