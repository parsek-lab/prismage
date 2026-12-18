import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Me } from 'shared';
import { queryClient } from '@/lib/api';
import { MentionMarkdown } from './mention-markdown';

const me: Me = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Current Reader',
  email: 'reader@example.com',
  avatarUrl: null,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
};
const renderMarkdown = (text: string) =>
  render(
    <QueryClientProvider client={queryClient}>
      <MentionMarkdown>{text}</MentionMarkdown>
    </QueryClientProvider>,
  );
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('renders the reader without a shared-team directory entry, including uppercase email', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      async (path) =>
        new Response(JSON.stringify(path === '/api/auth/me' ? me : { items: [] }), { status: 200 }),
    ),
  );
  renderMarkdown('Hello @READER@EXAMPLE.COM and @unknown@example.com');
  expect(await screen.findByTitle('reader@example.com')).toHaveTextContent('@Current Reader');
  expect(screen.getByText(/@unknown@example.com/)).toBeInTheDocument();
});

it('updates after the current-user query resolves and falls back to the email', async () => {
  let resolveMe!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/me'
        ? new Promise<Response>((resolve) => {
            resolveMe = resolve;
          })
        : new Response(JSON.stringify({ items: [] }), { status: 200 }),
    ),
  );
  renderMarkdown('Hi @reader@example.com');
  expect(screen.queryByTitle('reader@example.com')).toBeNull();
  await waitFor(() => expect(resolveMe).toBeTypeOf('function'));
  resolveMe(new Response(JSON.stringify({ ...me, name: null }), { status: 200 }));
  expect(await screen.findByTitle('reader@example.com')).toHaveTextContent('@reader@example.com');
});

it('keeps link and code text literal and treats names as text, not HTML', async () => {
  queryClient.setQueryData(['me'], { ...me, name: '<img src=x onerror=alert(1)>' });
  queryClient.setQueryData(['users', 'mentionable'], { items: [] });
  const { container } = renderMarkdown(
    '@reader@example.com [@reader@example.com](https://example.com) `@reader@example.com`\n\n```\n@reader@example.com\n```\n\n[@reader@example.com][reference]\n\n[reference]: https://example.org',
  );
  expect(await screen.findByTitle('reader@example.com')).toHaveTextContent(
    '@<img src=x onerror=alert(1)>',
  );
  expect(container.querySelectorAll('.mention')).toHaveLength(1);
  expect(container.querySelector('img')).toBeNull();
  for (const link of screen.getAllByRole('link'))
    expect(link).toHaveTextContent('@reader@example.com');
  expect(container.querySelectorAll('code')).toHaveLength(2);
});

it('preserves other known mentions when the current-user query fails', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (path) =>
      path === '/api/auth/me'
        ? new Response('{}', { status: 500 })
        : new Response(
            JSON.stringify({
              items: [
                { id: me.id, avatarUrl: null, email: 'other@example.com', name: 'Other Reader' },
              ],
            }),
            { status: 200 },
          ),
    ),
  );
  renderMarkdown('@other@example.com @reader@example.com');
  expect(await screen.findByTitle('other@example.com')).toHaveTextContent('@Other Reader');
  expect(screen.queryByTitle('reader@example.com')).toBeNull();
  expect(screen.getByText(/@reader@example.com/)).toBeInTheDocument();
});

it('highlights mentions inside GFM table cells', async () => {
  queryClient.setQueryData(['me'], me);
  queryClient.setQueryData(['users', 'mentionable'], { items: [] });
  const { container } = renderMarkdown(
    '| Who | Note |\n| --- | --- |\n| @reader@example.com | hi |',
  );
  expect(await screen.findByTitle('reader@example.com')).toHaveTextContent('@Current Reader');
  expect(container.querySelectorAll('table')).toHaveLength(1);
  expect(container.querySelectorAll('td')).toHaveLength(2);
  expect(container.querySelector('.mention')).toHaveTextContent('@Current Reader');
});
