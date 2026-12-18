import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { Me } from 'shared';
import '@/i18n';
import { api, queryClient } from '@/lib/api';
import { LoginPage } from './login-page';
import { ProtectedRoute } from './protected-route';
import { UserMenu } from './user-menu';
import { reply } from '@/test/http';

const user: Me = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'admin@example.com',
  name: 'Admin Name',
  avatarUrl: null,
  isAdmin: true,
  locale: 'en',
  theme: 'system',
};
function mount(path = '/') {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<ProtectedRoute />}>
            <Route path="/" element={<UserMenu />} />
          </Route>
          <Route element={<ProtectedRoute admin />}>
            <Route path="/admin/users" element={<p>{user.email}</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});
it('bootstraps me and redirects anonymous users to login without a loading loop', async () => {
  queryClient.setQueryData(['private-data'], { secret: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply({ error: { code: 'UNAUTHENTICATED' } }, 401)),
  );
  mount();
  expect(await screen.findByRole('link', { name: 'Sign in with Google' })).toHaveAttribute(
    'href',
    '/api/auth/google',
  );
  expect(queryClient.getQueryData(['private-data'])).toBeUndefined();
  expect(screen.getByRole('img', { name: 'Prismage logo' })).toHaveAttribute(
    'src',
    expect.stringContaining('0%200%20440%20230'),
  );
});
it('maps known login errors and never renders unknown provider text', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply({ error: { code: 'UNAUTHENTICATED' } }, 401)),
  );
  const first = mount('/login?error=not_invited');
  expect(await screen.findByRole('alert')).toHaveTextContent('This account has not been invited.');
  first.unmount();
  queryClient.clear();
  mount('/login?error=secret-provider-message');
  expect(await screen.findByRole('alert')).toHaveTextContent('Google sign-in failed. Try again.');
  expect(screen.queryByText('secret-provider-message')).not.toBeInTheDocument();
});
it.each([true, false])('shows the password form only when enabled (%s)', async (enabled) => {
  const fetchMock = vi.fn(async (path: string) =>
    path.endsWith('/auth/config')
      ? reply({ passwordLogin: enabled })
      : reply({ error: { code: 'UNAUTHENTICATED' } }, 401),
  );
  vi.stubGlobal('fetch', fetchMock);
  mount('/login');
  expect(await screen.findByRole('link', { name: 'Sign in with Google' })).toBeInTheDocument();
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([path]) => path.endsWith('/auth/config'))).toBe(true),
  );
  if (enabled) {
    expect(await screen.findByLabelText('Email')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Sign in with password' })).toBeInTheDocument();
  } else {
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in with password' })).not.toBeInTheDocument();
  }
});
it('posts the credentials and shows a generic error on 401', async () => {
  const fetchMock = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(async (path) =>
    path.endsWith('/auth/config')
      ? reply({ passwordLogin: true })
      : reply({ error: { code: 'UNAUTHENTICATED' } }, 401),
  );
  vi.stubGlobal('fetch', fetchMock);
  mount('/login');
  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'a@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'whatever-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with password' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password.');
  const call = fetchMock.mock.calls.find(([path]) => path.endsWith('/auth/password'));
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({
    email: 'a@example.com',
    password: 'whatever-1',
  });
});
it('redirects non-admins away from admin routes', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply({ ...user, isAdmin: false })),
  );
  mount('/admin/users');
  expect(await screen.findByRole('button', { name: /Admin Name/ })).toBeInTheDocument();
  expect(screen.queryByText(user.email)).not.toBeInTheDocument();
});
it('adds the CSRF header to every mutation and clears all cached data on 401', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => reply({}, 200));
  vi.stubGlobal('fetch', fetchMock);
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
    await api('/example', { method, body: JSON.stringify({ name: 'test' }) });
    const options = fetchMock.mock.calls.at(-1)?.[1] as RequestInit | undefined;
    expect(new Headers(options?.headers).get('X-Requested-With')).toBe('prismage');
    expect(options?.credentials).toBe('same-origin');
  }
  queryClient.setQueryData(['private'], { secret: true });
  fetchMock.mockResolvedValueOnce(reply({ error: { code: 'UNAUTHENTICATED' } }, 401));
  await expect(api('/example')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect(queryClient.getQueryData(['private'])).toBeUndefined();
  expect(queryClient.getQueryData(['me'])).toBeNull();
});
it('shows admin links and clears the entire cache after logout', async () => {
  const fetchMock = vi.fn(async (path: string) =>
    path.endsWith('/logout') ? reply(null, 204) : reply(user),
  );
  vi.stubGlobal('fetch', fetchMock);
  queryClient.setQueryData(['private'], { secret: true });
  localStorage.setItem(
    'prismage-push-binding-v1',
    JSON.stringify({ userId: user.id, bindingId: 'b', endpoint: 'https://e', keyId: 'k' }),
  );
  mount();
  const trigger = await screen.findByRole('button', { name: /Admin Name/ });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  expect(await screen.findByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Notifications' })).toHaveAttribute(
    'href',
    '/settings/notifications',
  );
  // Admin pages live in the nav "Admin" menu, not in the user menu.
  expect(screen.queryByRole('menuitem', { name: 'Users' })).not.toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Groups' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
  await waitFor(() => expect(queryClient.getQueryData(['private'])).toBeUndefined());
  expect(await screen.findByRole('link', { name: 'Sign in with Google' })).toBeInTheDocument();
  // Best-effort push cleanup follows the sign-out, which itself is never blocked by it.
  await waitFor(() => expect(localStorage.getItem('prismage-push-binding-v1')).toBeNull());
  expect(fetchMock.mock.calls.some(([path]) => String(path).endsWith('/auth/logout'))).toBe(true);
});

const NOTIFICATION_ID = '00000000-0000-4000-8000-0000000000aa';
const notificationReturn = `/?notification=${NOTIFICATION_ID}`;

it('keeps a notification deep link across Google sign-in', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply({ error: { code: 'UNAUTHENTICATED' } }, 401)),
  );
  mount(`/login?next=${encodeURIComponent(notificationReturn)}`);
  expect(await screen.findByRole('link', { name: 'Sign in with Google' })).toHaveAttribute(
    'href',
    `/api/auth/google?${new URLSearchParams({ next: notificationReturn })}`,
  );
});

it('drops a login return to any other page or external origin', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply({ error: { code: 'UNAUTHENTICATED' } }, 401)),
  );
  mount(`/login?next=${encodeURIComponent('/admin/users')}`);
  expect(await screen.findByRole('link', { name: 'Sign in with Google' })).toHaveAttribute(
    'href',
    '/api/auth/google',
  );
  cleanup();
  mount(
    `/login?next=${encodeURIComponent(`https://evil.example/?notification=${NOTIFICATION_ID}`)}`,
  );
  expect(await screen.findByRole('link', { name: 'Sign in with Google' })).toHaveAttribute(
    'href',
    '/api/auth/google',
  );
});
