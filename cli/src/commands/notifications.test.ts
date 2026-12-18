import { expect, it, vi } from 'vitest';
import { CliError } from '../config';
import { Client, parse, type IO } from '../context';
import { notifications } from './notifications';

const profile = { url: 'https://example.test', token: `pmg_${'a'.repeat(43)}` };
const io: IO = {
  out: vi.fn(),
  err: vi.fn(),
  stdin: async () => '',
  secret: async () => '',
  confirm: vi.fn(async () => true),
  choose: async () => 'cancel' as const,
  isTTY: false,
  sleep: vi.fn(async () => {}),
  openBrowser: vi.fn(async () => {}),
};

async function call(argv: string[]) {
  const fetcher = vi.fn<typeof fetch>(
    async () => new Response('{"items":[],"unreadCount":0}', { status: 200 }),
  );
  const client = new Client(profile, parse(argv), io, fetcher);
  await notifications(client, client.args);
  return String(fetcher.mock.calls[0]?.[0]).replace(`${profile.url}/api`, '');
}

it('lists all notifications, or only unread ones with --unread', async () => {
  expect(await call(['notifications', 'list'])).toBe('/notifications');
  expect(await call(['notifications', 'list', '--unread'])).toBe('/notifications?unread=true');
});

it.each(['list', 'show'])(
  'preserves task_note_added JSON and real note IDs for %s',
  async (action) => {
    const id = '00000000-0000-4000-8000-000000000001';
    const event = {
      id,
      type: 'task_note_added',
      resourceType: 'note',
      resourceId: '00000000-0000-4000-8000-000000000002',
      payload: null,
      futureField: 'retained',
    };
    const response = action === 'list' ? { items: [event], unreadCount: 1 } : event;
    const args = parse(['notifications', action, ...(action === 'show' ? [id] : []), '--json']);
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(response)));
    const client = new Client(profile, args, io, fetcher);
    expect(await notifications(client, args)).toEqual(response);
    expect(fetcher.mock.calls).toHaveLength(1);
    expect(fetcher.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET');
  },
);

it('deletes one own notification after the explicit destructive confirmation', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const fetcher = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify({ unreadCount: 0 }), { status: 200 }),
  );
  const client = new Client(profile, parse(['notifications', 'delete', id, '--yes']), io, fetcher);
  expect(await notifications(client, client.args)).toEqual({ unreadCount: 0 });
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(`${profile.url}/api/notifications/${id}`);
  expect(fetcher.mock.calls[0]?.[1]?.method).toBe('DELETE');
});

it('cancels the notification delete when the confirmation is declined', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const fetcher = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
  const declining = { ...io, isTTY: true, confirm: vi.fn(async () => false) };
  const client = new Client(profile, parse(['notifications', 'delete', id]), declining, fetcher);
  await expect(notifications(client, client.args)).rejects.toBeInstanceOf(CliError);
  expect(declining.confirm).toHaveBeenCalledWith(
    'Delete this notification? The task, note or project it refers to is not affected.',
  );
  expect(fetcher).not.toHaveBeenCalled();
});

it('rejects unknown actions, extra arguments and foreign flags', async () => {
  await expect(call(['notifications'])).rejects.toBeInstanceOf(CliError);
  await expect(call(['notifications', 'list', 'x'])).rejects.toBeInstanceOf(CliError);
  await expect(call(['notifications', 'list', '--mine'])).rejects.toBeInstanceOf(CliError);
  // Destructive deletes need --yes when there is no terminal to confirm at.
  await expect(
    call(['notifications', 'delete', '00000000-0000-4000-8000-000000000001']),
  ).rejects.toBeInstanceOf(CliError);
});

it('prunes only notifications read more than the given days ago, defaulting to 7', async () => {
  expect(await call(['notifications', 'prune', '--yes'])).toBe(
    '/notifications/stale-read?olderThanDays=7',
  );
  expect(await call(['notifications', 'prune', '--read-older-than', '30', '--yes'])).toBe(
    '/notifications/stale-read?olderThanDays=30',
  );
  for (const days of ['0', '366', '1.5', 'abc'])
    await expect(
      call(['notifications', 'prune', '--read-older-than', days, '--yes']),
    ).rejects.toBeInstanceOf(CliError);
  // Without --yes a non-interactive run cannot confirm, so nothing is sent.
  await expect(call(['notifications', 'prune'])).rejects.toThrow('pass --yes');
});
