import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { AVATAR_MAX_BYTES, type Me } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { ProfilePage } from './profile-page';

const me: Me = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'me@example.com',
  name: 'Old Name',
  avatarUrl: null,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
};
const reply = (value: unknown, status = 200) =>
  value === null
    ? new Response(null, { status: 204 })
    : new Response(JSON.stringify(value), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

function mount(
  handle: (path: string, init?: RequestInit) => Response | undefined,
  { passwordLogin = true, profile = me }: { passwordLogin?: boolean; profile?: Me } = {},
) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input);
    if (path === '/api/auth/me') return reply(profile);
    if (path === '/api/auth/config') return reply({ passwordLogin });
    return handle(path, init) ?? reply({ error: { code: 'NOT_FOUND' } }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ProfilePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const calls = (method: string) =>
    fetchMock.mock.calls.filter(([, init]) => init?.method === method);
  return { calls };
}
const fileInput = () => screen.getByLabelText('Upload picture', { selector: 'input' });

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('saves the trimmed name and updates the signed-in user', async () => {
  const { calls } = mount((_, init) =>
    init?.method === 'PATCH' ? reply({ ...me, name: 'New Name' }) : undefined,
  );
  const input = await screen.findByRole('textbox', { name: 'Name' });
  expect(input).toHaveValue('Old Name');
  fireEvent.change(input, { target: { value: '  New Name ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved.')).toBeInTheDocument();
  const [path, init] = calls('PATCH')[0]!;
  expect(path).toBe('/api/users/me');
  expect(JSON.parse(init!.body as string)).toEqual({ name: 'New Name' });
  expect(queryClient.getQueryData(['me'])).toMatchObject({ name: 'New Name' });
});

it('changes the password with the current one and maps a wrong current password', async () => {
  let wrong = true;
  const { calls } = mount((path, init) =>
    path === '/api/users/me/password' && init?.method === 'POST'
      ? wrong
        ? reply({ error: { code: 'FORBIDDEN' } }, 403)
        : reply(null)
      : undefined,
  );
  const current = await screen.findByLabelText('Current password');
  const next = screen.getByLabelText('New password');
  fireEvent.change(current, { target: { value: 'bad-password' } });
  fireEvent.change(next, { target: { value: 'new-password-1' } });
  fireEvent.submit(next.closest('form')!);
  expect(await screen.findByText('The current password is wrong.')).toBeInTheDocument();
  expect(JSON.parse(calls('POST')[0]![1]!.body as string)).toEqual({
    currentPassword: 'bad-password',
    newPassword: 'new-password-1',
  });
  wrong = false;
  fireEvent.change(current, { target: { value: 'old-password-1' } });
  fireEvent.submit(next.closest('form')!);
  expect(await screen.findByText(/Password changed/)).toBeInTheDocument();
  expect(current).toHaveValue('');
  expect(next).toHaveValue('');
});

it('does not send a new password below the policy', async () => {
  const { calls } = mount(() => undefined);
  const next = await screen.findByLabelText('New password');
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'x' } });
  fireEvent.change(next, { target: { value: 'short' } });
  fireEvent.submit(next.closest('form')!);
  expect(await screen.findByText('Check the entered fields.')).toBeInTheDocument();
  expect(calls('POST')).toHaveLength(0);
});

it('hides the password form without password login', async () => {
  mount(() => undefined, { passwordLogin: false });
  expect(await screen.findByRole('textbox', { name: 'Name' })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByLabelText('Current password')).toBeNull());
});

it('uploads a valid image as the raw body and refuses others before sending', async () => {
  const uploaded = { ...me, avatarUrl: `/api/users/${me.id}/avatar/a.png` };
  const { calls } = mount((path, init) =>
    path === '/api/users/me/avatar' && init?.method === 'PUT' ? reply(uploaded) : undefined,
  );
  await screen.findByRole('textbox', { name: 'Name' });
  const svg = new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' });
  fireEvent.change(fileInput(), { target: { files: [svg] } });
  const big = new File([new Uint8Array(AVATAR_MAX_BYTES + 1)], 'big.png', { type: 'image/png' });
  fireEvent.change(fileInput(), { target: { files: [big] } });
  expect(
    await screen.findByText(/up to 1 MB/, { selector: '[data-slot=alert-description]' }),
  ).toBeInTheDocument();
  expect(calls('PUT')).toHaveLength(0);
  const png = new File([new Uint8Array([0x89, 0x50])], 'a.png', { type: 'image/png' });
  fireEvent.change(fileInput(), { target: { files: [png] } });
  await waitFor(() => expect(calls('PUT')).toHaveLength(1));
  const [, init] = calls('PUT')[0]!;
  expect(init!.body).toBe(png);
  expect(new Headers(init!.headers).get('Content-Type')).toBe('image/png');
  expect(new Headers(init!.headers).get('X-Requested-With')).toBe('prismage');
  await waitFor(() =>
    expect(queryClient.getQueryData(['me'])).toMatchObject({ avatarUrl: uploaded.avatarUrl }),
  );
});

it('removes the current avatar', async () => {
  const profile = { ...me, avatarUrl: 'https://example.com/a.png' };
  const { calls } = mount(
    (path, init) =>
      path === '/api/users/me/avatar' && init?.method === 'DELETE'
        ? reply({ ...me, avatarUrl: null })
        : undefined,
    { profile },
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Remove picture' }));
  await waitFor(() => expect(calls('DELETE')).toHaveLength(1));
  expect(await screen.findByRole('button', { name: 'Upload picture' })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove picture' })).toBeNull());
});
