import { expect, it, vi } from 'vitest';
import { CliError } from '../config';
import { Client, parse, type IO } from '../context';
import { audit, search } from './search';

const profile = { url: 'https://example.test', token: `pmg_${'a'.repeat(43)}` };
const actorId = '00000000-0000-4000-8000-0000000000aa';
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

async function call(fn: typeof search, argv: string[]) {
  const fetcher = vi.fn<typeof fetch>(async () => new Response('{"items":[]}', { status: 200 }));
  const client = new Client(profile, parse(argv), io, fetcher);
  await fn(client, client.args);
  return String(fetcher.mock.calls[0]?.[0]).replace(`${profile.url}/api`, '');
}

it('searches with an encoded query and rejects short or missing text', async () => {
  expect(await call(search, ['search', 'a&b c'])).toBe('/search?q=a%26b+c');
  await expect(call(search, ['search', 'a'])).rejects.toBeInstanceOf(CliError);
  await expect(call(search, ['search'])).rejects.toBeInstanceOf(CliError);
  await expect(call(search, ['search', 'ab', '--from', 'x'])).rejects.toBeInstanceOf(CliError);
});

it('audits with optional filters and validates them locally', async () => {
  expect(await call(audit, ['audit'])).toBe('/audit?');
  expect(
    await call(audit, [
      'audit',
      '--actor',
      actorId,
      '--action',
      'project.create',
      '--from',
      '2026-01-01T00:00:00Z',
    ]),
  ).toBe(`/audit?actorId=${actorId}&action=project.create&from=2026-01-01T00%3A00%3A00Z`);
  await expect(call(audit, ['audit', '--action', 'nope'])).rejects.toBeInstanceOf(CliError);
  await expect(call(audit, ['audit', '--actor', 'x'])).rejects.toBeInstanceOf(CliError);
});
