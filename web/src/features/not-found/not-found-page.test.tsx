import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { ThemeProvider } from '@/features/theme/theme-provider';
import { routes } from '@/routes';
import { reply } from '@/test/http';

const me = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Route User',
  email: 'route@example.com',
  avatarUrl: null,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
};

/** Mounts the production route tree so an unknown URL exercises the real registration. */
function mount(path: string) {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  cache.setQueryData(['me'], me);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply({ items: [], unreadCount: 0 })),
  );
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={cache}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return router;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('renders the not-found page with the app shell for an unknown nested URL', async () => {
  mount('/projects/00000000-0000-4000-8000-000000000009/unknown-section');

  expect(
    await screen.findByRole('heading', { level: 1, name: 'Page not found' }),
  ).toBeInTheDocument();
  expect(screen.getByText('This page does not exist')).toBeInTheDocument();
  expect(
    screen.getByText('The address may be mistyped, or the page may have moved or been deleted.'),
  ).toBeInTheDocument();
  // App shell navigation is still available.
  expect(screen.getByRole('img', { name: 'Prismage logo mark' })).toBeInTheDocument();
  for (const [name, path] of [
    ['Dashboard', '/'],
    ['Projects', '/projects'],
    ['Tasks', '/tasks'],
  ])
    expect(screen.getAllByRole('link', { name })[0]).toHaveAttribute('href', path);
  // Recovery link back to the dashboard.
  expect(screen.getByRole('link', { name: 'Back to Dashboard' })).toHaveAttribute('href', '/');
});

it.each(['/no-such-page', '/clients', '/clients/00000000-0000-4000-8000-000000000009'])(
  'renders the not-found page for %s without framework errors or Clients navigation',
  async (path) => {
    const router = mount(path);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Page not found' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Dashboard' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Clients' })).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe(path);
    expect(screen.queryByText(/unexpected application error/i)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/404 not found/i);
  },
);
