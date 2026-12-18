import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { TeamsPage } from './teams-page';
import { itemTeamsInput } from './use-teams';
import { reply, uid } from '@/test/http';

const date = '2026-01-01T00:00:00.000Z';
const person = {
  id: uid(1),
  name: 'Member',
  email: 'member@example.com',
  avatarUrl: null,
};
const user = {
  ...person,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
  googleSub: null,
  status: 'active',
  createdAt: date,
  updatedAt: date,
  lastLoginAt: null,
};
const team = { id: uid(2), name: 'Alpha', createdAt: date, owner: null, members: [person] };
const privateTeam = {
  id: uid(4),
  name: '__private__',
  ownerName: 'Member',
  createdAt: date,
  owner: person,
  members: [person],
};

const newUser = { ...user, id: uid(3), name: 'New' };
const newMember = { ...person, id: uid(3), name: 'New' };
const changedTeam = { ...team, members: [person, newMember] };

/** `changedElsewhere` makes the second read of the team list return a member added by someone else. */
function mount({ used = false, withPrivate = false, changedElsewhere = false } = {}) {
  let teamReads = 0;
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === 'DELETE')
      return used ? reply({ error: { code: 'CONFLICT' } }, 409) : reply(null, 204);
    if (init?.method !== 'GET') return reply({ ...team, members: [] });
    return reply({
      items:
        url === '/api/users'
          ? [user, newUser]
          : withPrivate
            ? [team, privateTeam]
            : changedElsewhere && teamReads++ > 0
              ? [changedTeam]
              : [team],
    });
  });
  vi.stubGlobal('fetch', fetcher);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TeamsPage />
    </QueryClientProvider>,
  );
  return fetcher;
}
const write = (fetcher: ReturnType<typeof mount>, method: string) =>
  fetcher.mock.calls.find(([, init]) => init?.method === method);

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
  vi.unstubAllGlobals();
});

it('lists teams and creates one', async () => {
  const fetcher = mount();
  expect(await screen.findByText('Alpha')).toBeInTheDocument();
  expect(screen.getByText('Member')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'New team' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Beta' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create team' }));
  await waitFor(() => expect(write(fetcher, 'POST')).toBeDefined());
  expect(write(fetcher, 'POST')![0]).toBe('/api/admin/teams');
  expect(JSON.parse(write(fetcher, 'POST')![1]!.body as string)).toEqual({ name: 'Beta' });
});
it('replaces the member list', async () => {
  const fetcher = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit members' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'New' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(write(fetcher, 'PUT')).toBeDefined());
  expect(write(fetcher, 'PUT')![0]).toBe(`/api/admin/teams/${team.id}/members`);
  expect(JSON.parse(write(fetcher, 'PUT')![1]!.body as string)).toEqual({
    userIds: [person.id, uid(3)],
  });
});
it('refuses a save when the members changed elsewhere and shows the current list', async () => {
  const fetcher = mount({ changedElsewhere: true });
  fireEvent.click(await screen.findByRole('button', { name: 'Edit members' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'New' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/Another admin changed the members/)).toBeInTheDocument();
  expect(write(fetcher, 'PUT')).toBeUndefined();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'New' })).toBeChecked();
  // The refreshed list is the new starting point, so saving again goes through.
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(write(fetcher, 'PUT')).toBeDefined());
  expect(JSON.parse(write(fetcher, 'PUT')![1]!.body as string)).toEqual({
    userIds: [person.id, newMember.id],
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
it('keeps the delete dialog open when the team is used by a project', async () => {
  mount({ used: true });
  await screen.findByText('Alpha');
  fireEvent.keyDown(screen.getByRole('button', { name: /Actions/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete team' }));
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
});
it('sends null when the selection equals the project teams and levels', () => {
  const options = [
    { id: 'a', name: 'A', level: 'write' as const },
    { id: 'b', name: 'B', level: 'read' as const },
  ];
  const all = options.map(({ id, level }) => ({ teamId: id, level }));
  expect(itemTeamsInput(options, all)).toBeNull();
  expect(itemTeamsInput(options, [])).toEqual([]);
  expect(itemTeamsInput(options, all.slice(0, 1))).toEqual(all.slice(0, 1));
  const raised = [all[0]!, { teamId: 'b', level: 'write' as const }];
  expect(itemTeamsInput(options, raised)).toEqual(raised);
});
it('shows the owner of a private team and offers no edit actions for it', async () => {
  mount({ withPrivate: true });
  const row = (await screen.findByText('Member team (private)')).closest('tr')!;
  expect(within(row).getByText('Private')).toBeInTheDocument();
  expect(within(row).getAllByText('Member').length).toBeGreaterThan(0);
  expect(screen.queryByText(/__private__/)).toBeNull();
  expect(within(row).queryByRole('button', { name: 'Edit members' })).toBeNull();
  fireEvent.keyDown(within(row).getByRole('button', { name: /Actions/ }), { key: 'Enter' });
  await screen.findByRole('menuitem', { name: 'Copy ID' });
  expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull();
});
