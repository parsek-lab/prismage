import { beforeEach, expect, it, vi } from 'vitest';
import { Client, human, parse, type IO } from '../context';
import { projects } from './projects';
import { admin } from './admin';
const id = '00000000-0000-4000-8000-000000000001';
const otherId = '00000000-0000-4000-8000-000000000002';
const adminId = '00000000-0000-4000-8000-000000000003';
const io = { confirm: vi.fn(async () => true), isTTY: false } as unknown as IO;
const fetcher = vi.fn<typeof fetch>();
async function command(argv: string[], administrative = false) {
  const args = parse([administrative ? 'admin' : 'projects', ...argv]);
  const client = new Client(
    { url: 'https://example.test', token: 'test-token' },
    args,
    io,
    fetcher,
  );
  return administrative ? admin(client, args) : projects(client, args);
}
const lastBody = () => JSON.parse(fetcher.mock.calls.at(-1)?.[1]?.body as string) as unknown;
beforeEach(() => {
  fetcher.mockReset();
  fetcher.mockImplementation(async () => new Response('{}'));
});
it('creates with repeated teams and defaults omitted levels to write', async () => {
  await command(['create', '--name', 'Project', '--team', id, '--team', `${otherId}:read`]);
  expect(lastBody()).toEqual({
    name: 'Project',
    teams: [
      { teamId: id, level: 'write' },
      { teamId: otherId, level: 'read' },
    ],
  });
});
it('omits teams when no flags are supplied', async () => {
  await command(['create', '--name', 'Project']);
  expect(lastBody()).toEqual({ name: 'Project' });
});
it('lists and replaces teams using the dedicated endpoint', async () => {
  await command(['teams', id]);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe(
    `https://example.test/api/projects/${id}/teams`,
  );
  await command(['teams', 'set', id, '--team', `${otherId}:read`, '--team', id]);
  expect(fetcher.mock.calls.at(-1)?.[1]?.method).toBe('PUT');
  expect(lastBody()).toEqual({
    teams: [
      { teamId: otherId, level: 'read' },
      { teamId: id, level: 'write' },
    ],
  });
});
it('admin lists metadata and restores project access', async () => {
  await command(['projects', 'list'], true);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe('https://example.test/api/admin/projects');
  await command(
    ['projects', 'teams', 'set', id, '--team', otherId, '--team', `${adminId}:read`],
    true,
  );
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe(
    `https://example.test/api/admin/projects/${id}/teams`,
  );
  expect(fetcher.mock.calls.at(-1)?.[1]?.method).toBe('PUT');
  expect(lastBody()).toEqual({
    teams: [
      { teamId: otherId, level: 'write' },
      { teamId: adminId, level: 'read' },
    ],
  });
});
it('keeps ownerName and the stored private name in the team JSON responses', async () => {
  const items = [
    { id, name: 'Alpha', ownerName: null },
    { id: otherId, name: '__private__', ownerName: 'Ada Lovelace' },
  ];
  fetcher.mockImplementation(async () => new Response(JSON.stringify({ items })));
  // Read-only projection: the display name is additive and the stored name is untouched.
  expect(await command(['teams', id])).toEqual({ items });
  expect(await command(['teams', 'list'], true)).toEqual({ items });
  expect(await command(['projects', 'list'], true)).toEqual({ items });
});
it('admin manages teams and their members', async () => {
  const url = () => String(fetcher.mock.calls.at(-1)?.[0]);
  const method = () => fetcher.mock.calls.at(-1)?.[1]?.method;
  await command(['teams', 'list'], true);
  expect(url()).toBe('https://example.test/api/admin/teams');
  await command(['teams', 'create', '--name', 'Alpha'], true);
  expect(method()).toBe('POST');
  expect(lastBody()).toEqual({ name: 'Alpha' });
  await command(['teams', 'rename', id, '--name', 'Beta'], true);
  expect([url(), method()]).toEqual([`https://example.test/api/admin/teams/${id}`, 'PATCH']);
  expect(lastBody()).toEqual({ name: 'Beta' });
  await command(['teams', 'members', 'set', id, '--user', otherId, '--user', adminId], true);
  expect([url(), method()]).toEqual([`https://example.test/api/admin/teams/${id}/members`, 'PUT']);
  expect(lastBody()).toEqual({ userIds: [otherId, adminId] });
  await command(['teams', 'delete', id, '--yes'], true);
  expect([url(), method()]).toEqual([`https://example.test/api/admin/teams/${id}`, 'DELETE']);
});
it('prints an admin column without role output', () => {
  const output = human({
    items: [
      { id, name: 'Admin', isAdmin: true },
      { id: otherId, name: 'User', isAdmin: false },
    ],
  });
  expect(output.split('\n')[0]).toContain('admin');
  expect(output).toContain('true');
  expect(output).toContain('false');
  expect(output).not.toContain('role');
});
it.each([
  ['create', '--name', 'X', '--team', 'bad'],
  ['create', '--name', 'X', '--team', `${id}:manage`],
  ['create', '--name', 'X', '--team', `${id}:`],
  ['create', '--name', 'X', '--team', id, '--team', id],
  ['teams', 'set', id],
  ['teams', 'bad'],
  ['update', id, '--team', id],
  ['create', '--name', 'X', '--role', 'member'],
  ['create', '--name', 'X', '--member', id],
  ['create', '--name', 'X', '--all-users'],
  ['members', id],
])('rejects invalid team arguments: %j', async (...argv) => {
  await expect(command(argv)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
it.each([
  ['projects', 'teams', 'set', id],
  ['projects', 'teams', 'set', 'bad', '--team', id],
  ['projects', 'teams', 'set', id, '--team', `${otherId}:manage`],
  ['projects', 'members', 'set', id, '--member', id],
  ['projects', 'list', '--team', id],
  ['teams', 'create'],
  ['teams', 'members', 'set', 'bad'],
])('rejects invalid admin arguments: %j', async (...argv) => {
  await expect(command(argv, true)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
it('sets and clears the parent project', async () => {
  await command(['parent', id, '--project', otherId]);
  expect(lastBody()).toEqual({ parentId: otherId });
  await command(['parent', id, '--clear']);
  expect(lastBody()).toEqual({ parentId: null });
  await expect(command(['parent', id])).rejects.toThrow('Pass exactly one');
});
