import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { AdminProjectsPage } from './admin-projects-page';
import { reply } from '@/test/http';

const id = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';
const teamId = '00000000-0000-4000-8000-000000000003';
const privateTeamId = '00000000-0000-4000-8000-000000000004';
const date = '2026-01-01T00:00:00.000Z';
const me = {
  id: userId,
  email: 'admin@example.com',
  name: 'Admin User',
  avatarUrl: null,
  isAdmin: true,
  locale: 'en',
  theme: 'system',
};
const project = {
  id,
  name: 'Orphan',
  description: null,
  status: 'active',
  teams: [],
  createdAt: date,
  updatedAt: date,
};
function mount(
  options: {
    empty?: boolean;
    failRead?: boolean;
    failWrite?: boolean;
    foreignPrivate?: boolean;
  } = {},
) {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  cache.setQueryData(['me'], me);
  const foreignTeam = {
    id: privateTeamId,
    name: '__private__',
    ownerName: 'Ada Lovelace',
    level: 'read',
  };
  const listed = options.foreignPrivate
    ? {
        ...project,
        teams: [{ id: teamId, name: 'Recovery', ownerName: null, level: 'write' }, foreignTeam],
      }
    : project;
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (url === '/api/admin/projects')
      return options.failRead
        ? reply({ error: { code: 'FORBIDDEN' } }, 403)
        : reply({ items: options.empty ? [] : [listed] });
    if (url === '/api/teams') return reply({ items: [{ id: teamId, name: 'Recovery' }] });
    if (init?.method === 'PUT')
      return options.failWrite
        ? reply({ error: { code: 'VALIDATION_ERROR' } }, 400)
        : reply({ items: [{ id: teamId, name: 'Recovery', level: 'write' }] });
    if (url === '/api/auth/me') return reply(me);
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetcher);
  render(
    <QueryClientProvider client={cache}>
      <AdminProjectsPage />
    </QueryClientProvider>,
  );
  return fetcher;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('lists orphan metadata/access without linking to its items and restores access', async () => {
  const fetcher = mount();
  expect(await screen.findByText('Orphan')).toBeInTheDocument();
  expect(screen.getByText('No teams')).toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Edit access' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Recovery' }));
  expect(screen.getByRole('combobox', { name: 'Access for Recovery' })).toHaveTextContent(
    'Can edit',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(true),
  );
  const [url, init] = fetcher.mock.calls.find(([, init]) => init?.method === 'PUT')!;
  expect(url).toBe(`/api/admin/projects/${id}/teams`);
  expect(JSON.parse(init!.body as string)).toEqual({ teams: [{ teamId, level: 'write' }] });
  expect(new Headers(init?.headers).get('X-Requested-With')).toBe('prismage');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});
it('keeps failed recovery edits open and shows the server error', async () => {
  mount({ failWrite: true });
  fireEvent.click(await screen.findByRole('button', { name: 'Edit access' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Recovery' }));
  const save = await screen.findByRole('button', { name: 'Save' });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  expect(await screen.findByRole('alert')).toHaveTextContent('Check the entered fields.');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});
it('names the owner of an already granted private team in the inventory and the editor', async () => {
  mount({ foreignPrivate: true });
  expect(await screen.findByText('Ada Lovelace team (private) · Read only')).toBeInTheDocument();
  expect(screen.queryByText(/__private__/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit access' }));
  const checkbox = await screen.findByRole('checkbox', { name: 'Ada Lovelace team (private)' });
  expect(checkbox).toBeChecked();
  // The already granted foreign team keeps its write-only level and is not added elsewhere.
  expect(
    screen.getByRole('combobox', { name: 'Access for Ada Lovelace team (private)' }),
  ).toBeDisabled();
});
it('shows an empty inventory', async () => {
  mount({ empty: true });
  expect(await screen.findByText('No projects yet')).toBeInTheDocument();
});
it('shows a failed inventory inside the page template', async () => {
  mount({ failRead: true });
  expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission');
  expect(screen.getByRole('heading', { name: 'Projects' })).toBeInTheDocument();
});
