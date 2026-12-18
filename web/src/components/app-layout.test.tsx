import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { ThemeProvider } from '@/features/theme/theme-provider';
import { ProtectedRoute } from '@/features/auth/protected-route';
import { ADMIN_MODE_KEY } from '@/features/auth/admin-mode';
import { AppLayout } from './app-layout';

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});
function mount(isAdmin?: boolean, path = '/') {
  const me = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Nav User',
    email: 'nav@example.com',
    avatarUrl: null,
    isAdmin: isAdmin ?? false,
    locale: 'en',
    theme: 'system',
  };
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) =>
      isAdmin === undefined
        ? new Response('{}', { status: 401 })
        : json(path === '/api/auth/me' ? me : { items: [], unreadCount: 0 }),
    ),
  );
  if (isAdmin !== undefined) queryClient.setQueryData(['me'], me);
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="/" element={<p>{me.email}</p>} />
              <Route element={<ProtectedRoute admin />}>
                {['users', 'projects', 'settings', 'audit'].map((route) => (
                  <Route key={route} path={`/admin/${route}`} element={<p>{route}</p>} />
                ))}
              </Route>
            </Route>
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}
it('shows the logo mark next to the app name', () => {
  mount();
  expect(screen.getByRole('img', { name: 'Prismage logo mark' })).toHaveAttribute(
    'src',
    expect.stringContaining('0%200%2064%2064'),
  );
  expect(screen.getByText('Prismage')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Clients' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveClass(
    'border-b-2',
    'border-area-dashboard',
  );
});
it('keeps an opaque header stuck to the top of the document scroll', () => {
  mount();
  const header = screen.getByRole('banner');
  // Below the menus and overlays (z-50); the opaque background hides the content scrolling under.
  expect(header).toHaveClass('sticky', 'top-0', 'z-30', 'bg-card');
  expect(screen.getAllByRole('navigation').length).toBeGreaterThan(0);
});

it('defaults admin mode off and exposes its toggle only to admins', async () => {
  mount(true);
  expect(screen.queryByRole('button', { name: 'Admin' })).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Admin mode' })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('button', { name: /Nav User/ }), { key: 'Enter' });
  expect(await screen.findByRole('menuitemcheckbox', { name: 'Admin mode' })).toHaveAttribute(
    'aria-checked',
    'false',
  );
});
it('toggles, persists and exits admin mode with an accent banner and all four admin destinations', async () => {
  const view = mount(true);
  fireEvent.keyDown(screen.getByRole('button', { name: /Nav User/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Admin mode' }));
  expect(localStorage.getItem(ADMIN_MODE_KEY)).toBe('true');
  const banner = screen.getByRole('region', { name: 'Admin mode' });
  expect(banner).toHaveClass('bg-accent', 'border', 'border-area-admin', 'w-full');
  fireEvent.keyDown(screen.getByRole('button', { name: 'Admin' }), { key: 'Enter' });
  for (const [name, path] of [
    ['Users', 'users'],
    ['Projects', 'projects'],
    ['Upload settings', 'settings'],
    ['Audit', 'audit'],
  ])
    expect(await screen.findByRole('menuitem', { name })).toHaveAttribute('href', `/admin/${path}`);
  view.unmount();
  mount(true);
  expect(screen.getByRole('region', { name: 'Admin mode' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Exit admin mode' }));
  expect(screen.queryByRole('button', { name: 'Admin' })).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Admin mode' })).not.toBeInTheDocument();
  expect(localStorage.getItem(ADMIN_MODE_KEY)).toBe('false');
});
it('hides admin UI from normal users even with a saved enabled preference', async () => {
  localStorage.setItem(ADMIN_MODE_KEY, 'true');
  mount(false);
  expect(screen.queryByRole('button', { name: 'Admin' })).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Admin mode' })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('button', { name: /Nav User/ }), { key: 'Enter' });
  await screen.findByRole('menuitem', { name: 'Sign out' });
  expect(screen.queryByRole('menuitemcheckbox', { name: 'Admin mode' })).not.toBeInTheDocument();
});
it.each(['users', 'projects', 'settings', 'audit'])(
  'redirects admin route %s while mode is off',
  async (route) => {
    mount(true, `/admin/${route}`);
    expect(await screen.findByText('nav@example.com')).toBeInTheDocument();
    expect(screen.queryByText(route, { selector: 'p' })).not.toBeInTheDocument();
  },
);
it('leaves an admin page immediately when the banner exits admin mode', async () => {
  localStorage.setItem(ADMIN_MODE_KEY, 'true');
  mount(true, '/admin/projects');
  expect(await screen.findByText('projects', { selector: 'p' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Admin' })).toHaveClass('border-area-admin');
  fireEvent.click(screen.getByRole('button', { name: 'Exit admin mode' }));
  expect(await screen.findByText('nav@example.com')).toBeInTheDocument();
  expect(screen.queryByText('projects', { selector: 'p' })).not.toBeInTheDocument();
});
it('opens product links in a mobile sheet and includes admin links only in admin mode', async () => {
  mount(false);
  fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
  const sheet = await screen.findByRole('dialog');
  expect(sheet).toHaveTextContent('Dashboard');
  expect(sheet).toHaveTextContent('Tasks');
  expect(within(sheet).queryByRole('link', { name: 'Clients' })).not.toBeInTheDocument();
  expect(within(sheet).queryByRole('link', { name: 'Users' })).not.toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole('link', { name: 'Projects' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
