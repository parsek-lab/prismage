import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeConfig } from '../config';
import type { IO } from '../context';
import { run } from '../run';

const token = (c: string) => `pmg_${c.repeat(43)}`;
const counts = { unreadNotifications: 3, overdue: 1, dueSoon: 2, todo: 4, doing: 5 };
let directory: string;
let path: string;
let output: string[];
let calls: string[];
let io: IO;
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

// Two servers: work answers (with an additive field), home rejects its expired token.
const fetcher = vi.fn<typeof fetch>(async (url, init) => {
  const target = String(url);
  const auth = (init?.headers as Record<string, string>).Authorization;
  calls.push(`${init?.method ?? 'GET'} ${target} ${auth?.slice(-4)}`);
  if (target.startsWith('https://home.test'))
    return reply({ error: { code: 'UNAUTHENTICATED' } }, 401);
  if (target === 'https://work.test/api/summary') return reply({ ...counts, futureField: 1 });
  return reply({ error: { code: 'NOT_FOUND' } }, 404);
});

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'prismage-summary-test-'));
  path = join(directory, 'config.json');
  output = [];
  calls = [];
  fetcher.mockClear();
  io = {
    out: (s) => output.push(s),
    err: vi.fn(),
    stdin: async () => '',
    secret: async () => '',
    confirm: vi.fn(async () => true),
    choose: async () => 'cancel' as const,
    isTTY: false,
    sleep: vi.fn(async () => {}),
    openBrowser: vi.fn(async () => {}),
  };
  await writeConfig(
    {
      current: 'work',
      profiles: {
        work: { url: 'https://work.test', token: token('w') },
        home: { url: 'https://home.test', token: token('h') },
      },
    },
    path,
  );
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
const summary = (argv: string[], env: NodeJS.ProcessEnv = {}) =>
  run(['summary', ...argv], io, { path, env, fetcher });

it('returns the counts of every profile with one read-only call each', async () => {
  expect(await summary(['--all-profiles', '--json'])).toBe(0);
  expect(JSON.parse(output[0]!)).toEqual({
    profiles: [
      { ok: true, profile: 'work', url: 'https://work.test', counts },
      { ok: false, profile: 'home', url: 'https://home.test', error: { code: 'UNAUTHENTICATED' } },
    ],
  });
  expect(calls).toHaveLength(2);
  expect(calls.every((call) => call.startsWith('GET '))).toBe(true);
  // Each profile's token goes only to its own origin.
  for (const call of calls)
    expect(call.endsWith(call.includes('work.test') ? 'wwww' : 'hhhh')).toBe(true);
});

it('uses only the selected profile without --all-profiles and prints readable counts', async () => {
  expect(await summary([])).toBe(0);
  expect(calls).toEqual([`GET https://work.test/api/summary wwww`]);
  expect(output[0]).toContain('unread notifications: 3');
  expect(output[0]).toContain('tasks: overdue 1 · due soon 2 · todo 4 · doing 5');
});

it('fails when every profile fails', async () => {
  expect(await summary(['--profile', 'home', '--json'])).toBe(1);
  expect(JSON.parse(output[0]!).profiles[0].error).toEqual({ code: 'UNAUTHENTICATED' });
  fetcher.mockImplementationOnce(async () => reply({ overdue: 'x' }));
  output = [];
  expect(await summary(['--json'])).toBe(1);
  expect(JSON.parse(output[0]!).profiles[0].error).toEqual({ code: 'INVALID_RESPONSE' });
});

it('never sends a saved token to another origin, and refuses --all-profiles with overrides', async () => {
  expect(await summary(['--url', 'https://evil.test'])).toBe(3);
  for (const [argv, env] of [
    [['--all-profiles', '--profile', 'work'], {}],
    [['--all-profiles', '--url', 'https://work.test'], {}],
    [['--all-profiles'], { PRISMAGE_TOKEN: token('x') }],
    [['--all-profiles'], { PRISMAGE_URL: 'https://work.test' }],
    [['extra'], {}],
  ] as const)
    expect(await summary([...argv], env)).toBe(2);
  expect(fetcher).not.toHaveBeenCalled();
});
