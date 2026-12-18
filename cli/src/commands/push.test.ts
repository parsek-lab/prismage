import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLI_VERSION, PUSH_TYPES } from 'shared';
import { type IO } from '../context';
import { help, run } from '../run';

const id = '00000000-0000-4000-8000-000000000001';
const token = `pmg_${'a'.repeat(43)}`;
const canary = 'provider-endpoint-canary';
const raw = '{"pushEnabled":false,"types":{},"revision":3,"futureField":"preserved"}';
let directory: string;
let out: string[];
let err: string[];
let calls: { path: string; method: string; body?: unknown; headers: Record<string, string> }[];
let status: number;
let io: IO;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'prismage-cli-push-'));
  out = [];
  err = [];
  calls = [];
  status = 200;
  io = {
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    isTTY: false,
    stdin: vi.fn(async () => ''),
    secret: vi.fn(async () => ''),
    confirm: vi.fn(async () => true),
    choose: async () => 'cancel' as const,
    sleep: vi.fn(async () => {}),
    openBrowser: vi.fn(async () => {}),
  };
  fetcher = vi.fn(async (url, init) => {
    if (String(url).endsWith('/cli/version'))
      return new Response(JSON.stringify({ version: CLI_VERSION }));
    calls.push({
      path: String(url).replace('https://example.test/api', ''),
      method: init?.method ?? 'GET',
      ...(init?.body === undefined ? {} : { body: JSON.parse(String(init.body)) }),
      headers: init?.headers as Record<string, string>,
    });
    const codes: Record<number, string> = {
      400: 'VALIDATION_ERROR',
      401: 'UNAUTHENTICATED',
      403: 'INSUFFICIENT_SCOPE',
      404: 'NOT_FOUND',
      409: 'CONFLICT',
      503: 'PUSH_UNAVAILABLE',
    };
    return new Response(
      status === 200 ? raw : JSON.stringify({ error: { code: codes[status], message: canary } }),
      { status },
    );
  });
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const command = (argv: string[]) =>
  run([...argv, '--json'], io, {
    path: join(directory, 'absent.json'),
    env: { PRISMAGE_URL: 'https://example.test', PRISMAGE_TOKEN: token },
    fetcher,
  });

describe('push preferences and notification show', () => {
  it('shows preferences with a bearer GET and preserves the raw JSON', async () => {
    expect(await command(['push', 'preferences', 'show'])).toBe(0);
    expect(calls).toEqual([
      {
        path: '/push/preferences',
        method: 'GET',
        headers: {
          'X-Prismage-Identity-Kind': '1',
          'X-Prismage-Asset-Contract': '1',
          Authorization: `Bearer ${token}`,
        },
      },
    ]);
    expect(out).toEqual([raw]);
  });

  it('shows one notification by ID through the resolver route', async () => {
    expect(await command(['notifications', 'show', id])).toBe(0);
    expect(calls[0]).toMatchObject({ path: `/notifications/${id}`, method: 'GET' });
    expect(out).toEqual([raw]);
    expect(await command(['notifications', 'show', 'not-a-uuid'])).toBe(2);
    expect(calls).toHaveLength(1);
  });

  it.each<[string[], unknown]>([
    [['--revision', '3', '--enabled', 'true'], { revision: 3, pushEnabled: true }],
    [['--revision', '0', '--enabled', 'false'], { revision: 0, pushEnabled: false }],
    [
      ['--revision', '3', '--type', 'task_note_added=true'],
      { revision: 3, types: { task_note_added: true } },
    ],
    [
      ['--revision', '2147483647', '--type', 'task_status_changed=true'],
      { revision: 2147483647, types: { task_status_changed: true } },
    ],
    [
      [
        '--revision',
        '5',
        '--enabled',
        'true',
        '--type',
        'task_assigned=false',
        '--type',
        'note_mentioned=true',
      ],
      {
        revision: 5,
        pushEnabled: true,
        types: { task_assigned: false, note_mentioned: true },
      },
    ],
  ])('updates preferences with the exact PATCH body %#', async (flags, body) => {
    expect(await command(['push', 'preferences', 'update', ...flags])).toBe(0);
    expect(calls).toEqual([
      {
        path: '/push/preferences',
        method: 'PATCH',
        body,
        headers: {
          'X-Prismage-Identity-Kind': '1',
          'X-Prismage-Asset-Contract': '1',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      },
    ]);
    expect(out).toEqual([raw]);
  });

  it('accepts every shared push type', async () => {
    for (const type of PUSH_TYPES)
      expect(
        await command([
          'push',
          'preferences',
          'update',
          '--revision',
          '1',
          '--type',
          `${type}=true`,
        ]),
      ).toBe(0);
    expect(calls).toHaveLength(PUSH_TYPES.length);
  });

  it.each<[string, string[]]>([
    ['missing revision', ['--enabled', 'true']],
    ['non-numeric revision', ['--revision', 'x', '--enabled', 'true']],
    ['negative revision', ['--revision', '-1', '--enabled', 'true']],
    ['fractional revision', ['--revision', '1.5', '--enabled', 'true']],
    ['revision above the contract maximum', ['--revision', '2147483648', '--enabled', 'true']],
    ['empty update', ['--revision', '1']],
    ['bad boolean', ['--revision', '1', '--enabled', 'yes']],
    ['unknown type', ['--revision', '1', '--type', 'task_deleted=true']],
    ['prototype-like type', ['--revision', '1', '--type', '__proto__=true']],
    ['wildcard type', ['--revision', '1', '--type', '*=true']],
    ['missing type value', ['--revision', '1', '--type', 'task_assigned']],
    ['bad type value', ['--revision', '1', '--type', 'task_assigned=maybe']],
    ['extra type separator', ['--revision', '1', '--type', 'task_assigned=true=true']],
    [
      'duplicate type with the same value',
      ['--revision', '1', '--type', 'task_assigned=true', '--type', 'task_assigned=true'],
    ],
    [
      'duplicate type with conflicting values',
      ['--revision', '1', '--type', 'task_assigned=true', '--type', 'task_assigned=false'],
    ],
    ['foreign flag', ['--revision', '1', '--enabled', 'true', '--mine']],
  ])('rejects %s before any request', async (_name, flags) => {
    expect(await command(['push', 'preferences', 'update', ...flags])).toBe(2);
    expect(calls).toEqual([]);
    expect(out).toEqual([]);
  });

  it('rejects unknown actions, extra arguments and foreign flags', async () => {
    for (const argv of [
      ['push'],
      ['push', 'preferences'],
      ['push', 'preferences', 'show', 'x'],
      ['push', 'preferences', 'show', '--revision', '1'],
      ['push', 'devices'],
      ['push', 'subscriptions', 'show'],
      ['push', 'preferences', 'enable'],
    ])
      expect(await command(argv), argv.join(' ')).toBe(2);
    expect(calls).toEqual([]);
  });

  it.each([
    [401, 3, 'UNAUTHENTICATED'],
    [403, 4, 'INSUFFICIENT_SCOPE'],
    [404, 5, 'NOT_FOUND'],
    [409, 6, 'CONFLICT'],
    [400, 6, 'VALIDATION_ERROR'],
    [503, 1, 'PUSH_UNAVAILABLE'],
  ])(
    'maps HTTP %s to exit %s without echoing server messages or retrying scope',
    async (httpStatus, exit, code) => {
      status = httpStatus;
      expect(
        await command(['push', 'preferences', 'update', '--revision', '1', '--enabled', 'true']),
      ).toBe(exit);
      expect(calls).toHaveLength(1);
      expect(out).toEqual([]);
      expect(JSON.parse(err.at(-1)!)).toEqual({ error: { code } });
      expect(err.join('') + out.join('')).not.toContain(canary);
      expect(err.join('')).not.toContain(token);
    },
  );

  it('uses the same error mapping for notification show', async () => {
    status = 404;
    expect(await command(['notifications', 'show', id])).toBe(5);
    expect(JSON.parse(err.at(-1)!)).toEqual({ error: { code: 'NOT_FOUND' } });
  });

  it('documents the commands without offering browser credential management', () => {
    expect(help).toContain('push preferences show');
    expect(help).toContain('push preferences update --revision <n>');
    expect(help).toContain('notifications show <notification-id>');
    expect(help).not.toMatch(/push (subscriptions|devices|enroll|subscribe)/);
  });
});
