import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { User } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { UsersPage } from './users-page';
import { reply } from '@/test/http';

const user: User = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'member@example.com',
  name: 'Member Name',
  avatarUrl: null,
  googleSub: null,
  isAdmin: false,
  status: 'active',
  locale: 'en',
  theme: 'system',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastLoginAt: null,
};
function mount() {
  return render(
    <QueryClientProvider client={queryClient}>
      <UsersPage />
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});
it.each([false, true])(
  'invites with the admin checkbox (isAdmin=%s), normalized email and CSRF',
  async (isAdmin) => {
    const fetchMock = vi.fn<typeof fetch>(async (_path, options) =>
      options?.method === 'POST'
        ? reply({ ...user, status: 'invited' }, 201)
        : reply({ items: [user] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    mount();
    expect(await screen.findByText(user.email)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'INVITED@example.com' } });
    expect(screen.getByRole('checkbox', { name: 'Admin' })).not.toBeChecked();
    if (isAdmin) fireEvent.click(screen.getByRole('checkbox', { name: 'Admin' }));
    fireEvent.submit(screen.getByLabelText('Email').closest('form')!);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(true),
    );
    const call = fetchMock.mock.calls.find(([, options]) => options?.method === 'POST');
    expect(JSON.parse(call![1]!.body as string)).toEqual({
      email: 'invited@example.com',
      isAdmin,
    });
    expect(new Headers(call![1]!.headers).get('X-Requested-With')).toBe('prismage');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  },
);
it('sends disable mutations and displays mapped last-admin errors', async () => {
  const fetchMock = vi.fn<typeof fetch>(async (_path, options) =>
    options?.method === 'PATCH'
      ? reply({ error: { code: 'LAST_ADMIN' } }, 409)
      : reply({ items: [user] }),
  );
  vi.stubGlobal('fetch', fetchMock);
  mount();
  fireEvent.keyDown(await screen.findByRole('button', { name: /^Actions for/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Disable' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Disable user' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'At least one active admin must remain.',
  );
  const call = fetchMock.mock.calls.find(([, options]) => options?.method === 'PATCH');
  expect(call?.[0]).toBe(`/api/users/${user.id}`);
  expect(JSON.parse(call![1]!.body as string)).toEqual({ disabled: true });
});
it('updates the admin flag through its checkbox without role fields', async () => {
  const fetcher = vi.fn<typeof fetch>(async (_path, options) =>
    options?.method === 'PATCH' ? reply({ ...user, isAdmin: true }) : reply({ items: [user] }),
  );
  vi.stubGlobal('fetch', fetcher);
  mount();
  const checkbox = await screen.findByRole('checkbox', { name: `Admin access for ${user.email}` });
  expect(checkbox).not.toBeChecked();
  fireEvent.click(checkbox);
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true),
  );
  const call = fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')!;
  expect(call[0]).toBe(`/api/users/${user.id}`);
  expect(JSON.parse(call[1]!.body as string)).toEqual({ isAdmin: true });
});
it('has no agent creation and shows email and admin checkbox for every user', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => reply({ items: [user] })),
  );
  mount();
  expect(await screen.findByText(user.email)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'New agent' })).toBeNull();
  expect(
    screen.getByRole('checkbox', { name: `Admin access for ${user.email}` }),
  ).toBeInTheDocument();
});
it('edits name and teams from the Edit dialog', async () => {
  const team = {
    id: '00000000-0000-4000-8000-0000000000b1',
    name: 'Design',
    createdAt: user.createdAt,
    owner: null,
    members: [],
  };
  const fetchMock = vi.fn<typeof fetch>(async (path, options) => {
    if (options?.method === 'PATCH') return reply(user);
    if (String(path).endsWith('/admin/teams')) return reply({ items: [team] });
    return reply({ items: [user] });
  });
  vi.stubGlobal('fetch', fetchMock);
  mount();
  fireEvent.keyDown(await screen.findByRole('button', { name: /^Actions for/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: ' New Name ' } });
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Design' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, o]) => o?.method === 'PATCH')).toBe(true),
  );
  const call = fetchMock.mock.calls.find(([, o]) => o?.method === 'PATCH')!;
  expect(call[0]).toBe(`/api/users/${user.id}`);
  expect(JSON.parse(call[1]!.body as string)).toEqual({ name: 'New Name', teamIds: [team.id] });
});

/** A public shape of `user`, as a team membership entry. */
const member = {
  id: user.id,
  name: user.name,
  email: user.email,
  avatarUrl: user.avatarUrl,
};
const memberTeam = {
  id: '00000000-0000-4000-8000-0000000000b2',
  name: 'Design',
  createdAt: user.createdAt,
  owner: null,
  members: [member],
};
function patchCalls(fetcher: ReturnType<typeof vi.fn<typeof fetch>>) {
  return fetcher.mock.calls.filter(([, options]) => options?.method === 'PATCH');
}
it('does not offer the edit dialog until the team list has loaded', async () => {
  let deliverTeams = () => {};
  const teamsResponse = new Promise<Response>((resolve) => {
    deliverTeams = () => resolve(reply({ items: [memberTeam] }));
  });
  const fetchMock = vi.fn<typeof fetch>(async (path, options) => {
    if (options?.method === 'PATCH') return reply(user);
    if (String(path).endsWith('/admin/teams')) return teamsResponse;
    return reply({ items: [user] });
  });
  vi.stubGlobal('fetch', fetchMock);
  mount();
  // Users have arrived but the teams are pending: the table waits rather than showing an empty team list.
  await waitFor(() => expect(queryClient.getQueryState(['users'])?.status).toBe('success'));
  expect(queryClient.getQueryState(['admin-teams'])?.status).toBe('pending');
  expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
  deliverTeams();
  fireEvent.keyDown(await screen.findByRole('button', { name: /^Actions for/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  // The prefill equals the existing memberships, so a name-only save sends no team list at all.
  expect(await screen.findByRole('checkbox', { name: 'Design' })).toBeChecked();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New Name' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(patchCalls(fetchMock)).toHaveLength(1));
  const call = patchCalls(fetchMock)[0]!;
  expect(call[0]).toBe(`/api/users/${user.id}`);
  expect(JSON.parse(call[1]!.body as string)).toEqual({ name: 'New Name' });
});
it('blocks the edit dialog when the team list fails to load', async () => {
  const fetchMock = vi.fn<typeof fetch>(async (path, options) => {
    if (options?.method === 'PATCH') return reply(user);
    if (String(path).endsWith('/admin/teams'))
      return reply({ error: { code: 'INTERNAL_ERROR' } }, 500);
    return reply({ items: [user] });
  });
  vi.stubGlobal('fetch', fetchMock);
  mount();
  expect(await screen.findByRole('alert')).toHaveTextContent('The request failed. Try again.');
  fireEvent.keyDown(await screen.findByRole('button', { name: /^Actions for/ }), { key: 'Enter' });
  const edit = await screen.findByRole('menuitem', { name: 'Edit' });
  expect(edit).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(edit);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(patchCalls(fetchMock)).toHaveLength(0);
});

const agent: User = {
  ...user,
  id: '00000000-0000-4000-8000-000000000009',
  email: 'service-00000000-0000-4000-8000-000000000009@agents.invalid',
  name: 'Build agent',
  identityKind: 'service',
};
const issued = {
  id: '00000000-0000-4000-8000-000000000010',
  name: 'ci',
  prefix: 'abcdefgh',
  scope: 'write',
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt: '2026-04-01T00:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
};
const secret = `pmg_${'s'.repeat(43)}`;
function agentFetch() {
  return vi.fn<typeof fetch>(async (path, options) => {
    const url = String(path);
    if (url.endsWith('/tokens') && options?.method === 'POST')
      return reply({ ...issued, token: secret }, 201);
    if (url.endsWith('/tokens')) return reply({ items: [] });
    if (url === '/api/users' && options?.method === 'POST') return reply(agent, 201);
    if (url === '/api/admin/teams') return reply({ items: [] });
    return reply({ items: [user, agent] });
  });
}

it('creates an agent with only a name and opts in to identity markers', async () => {
  const fetchMock = agentFetch();
  vi.stubGlobal('fetch', fetchMock);
  mount();
  expect(await screen.findByText('Build agent')).toBeInTheDocument();
  for (const [, options] of fetchMock.mock.calls)
    expect(new Headers(options?.headers).get('X-Prismage-Identity-Kind')).toBe('1');
  fireEvent.click(screen.getByRole('button', { name: 'Create agent' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Deploy agent ' } });
  fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(true),
  );
  const call = fetchMock.mock.calls.find(([, options]) => options?.method === 'POST');
  expect(JSON.parse(call![1]!.body as string)).toEqual({ kind: 'service', name: 'Deploy agent' });
});

it('badges agents, blocks admin and issues a token shown only once', async () => {
  const fetchMock = agentFetch();
  vi.stubGlobal('fetch', fetchMock);
  mount();
  const row = (await screen.findByText('Build agent')).closest('tr')!;
  expect(row).toHaveTextContent('Agent');
  expect(screen.getByText('Member Name').closest('tr')).not.toHaveTextContent('Agent');
  expect(screen.getByRole('checkbox', { name: `Admin access for ${agent.email}` })).toBeDisabled();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Actions for Build agent' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Tokens' }));
  expect(await screen.findByRole('dialog', { name: 'Tokens for Build agent' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
  fireEvent.change(screen.getByLabelText('Name', { selector: '#token-name' }), {
    target: { value: 'ci' },
  });
  fireEvent.submit(screen.getByLabelText('Name', { selector: '#token-name' }).closest('form')!);
  expect(await screen.findByText(secret)).toBeInTheDocument();
  const post = fetchMock.mock.calls.find(
    ([path, options]) => String(path).endsWith('/tokens') && options?.method === 'POST',
  );
  expect(String(post![0])).toBe(`/api/users/${agent.id}/tokens`);
  expect(JSON.parse(post![1]!.body as string)).toEqual({
    name: 'ci',
    scope: 'read',
    expiresInDays: 90,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByText(secret)).not.toBeInTheDocument());
});

it('locks the technical email and hides admin and password fields for agents', async () => {
  vi.stubGlobal('fetch', agentFetch());
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Build agent' }));
  expect(await screen.findByLabelText('Email')).toBeDisabled();
  expect(screen.getByText('An agent keeps its generated technical email.')).toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: 'Admin' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Set new password')).not.toBeInTheDocument();
});
