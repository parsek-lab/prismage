import { mkdtemp, readFile, rm, stat, chmod, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configPath, readConfig, resolveProfile, validateUrl, writeConfig } from './config';
import { CLI_VERSION } from 'shared';
import { human, parse, type IO } from './context';
import { run } from './run';

const secret = `pmg_${'a'.repeat(43)}`;
const identity = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'cli@example.com',
  name: 'CLI',
  avatarUrl: null,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
};
let directory: string;
let path: string;
let output: string[];
let errors: string[];
let io: IO;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
function reply(data: unknown, status = 200) {
  return new Response(status === 204 ? null : JSON.stringify(data), { status });
}
async function command(argv: string[], env: NodeJS.ProcessEnv = {}) {
  return run(argv, io, { path, env, fetcher });
}
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'prismage-cli-test-'));
  path = join(directory, 'prismage', 'config.json');
  output = [];
  errors = [];
  io = {
    out: (s) => output.push(s),
    err: (s) => errors.push(s),
    stdin: async () => secret,
    secret: async () => secret,
    confirm: vi.fn(async () => true),
    choose: async () => 'cancel' as const,
    isTTY: false,
    sleep: vi.fn(async () => {}),
    openBrowser: vi.fn(async () => {}),
  };
  fetcher = vi.fn(async (url) =>
    String(url).endsWith('/cli/version') ? reply({ version: CLI_VERSION }) : reply(identity),
  );
  await writeConfig(
    {
      current: 'default',
      profiles: { default: { url: 'https://example.test', token: secret, email: identity.email } },
    },
    path,
  );
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('argument and config contract', () => {
  it('parses flags anywhere, repeated references and rejects invalid flags', async () => {
    expect(
      parse(['--json', 'projects', 'create', '--name', 'Hi', '--team', 'one', '--team', 'two'])
        .values.team,
    ).toEqual(['one', 'two']);
    expect(await command(['projects', 'list', '--unknown'])).toBe(2);
    expect(await command(['projects', 'list', '--name', 'wrong'])).toBe(2);
    expect(await command(['projects', 'show', 'not-a-uuid'])).toBe(2);
    expect(await command(['projects', 'create', '--name', 'ok', '--status', 'bad'])).toBe(2);
    expect(await command(['toString'])).toBe(2);
  });
  it('creates private config and refuses unsafe file permissions on POSIX', async () => {
    if (process.platform !== 'win32') {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(dirname(path))).mode & 0o777).toBe(0o700);
      await chmod(path, 0o644);
      await expect(readConfig(path)).rejects.toThrow('chmod 600');
    }
  });
  it('writes atomically with private permissions over an existing file', async () => {
    await writeConfig({ current: 'new', profiles: {} }, path);
    expect((await readConfig(path)).current).toBe('new');
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
  it('handles a missing config and reports malformed data without echoing it', async () => {
    expect(await readConfig(join(directory, 'absent'))).toEqual({
      current: 'default',
      profiles: {},
    });
    await writeFile(path, secret);
    expect(await command(['config', 'list'])).toBe(2);
    expect(errors.join('')).not.toContain(secret);
  });
  it('locates OS-specific config and applies environment overrides', () => {
    expect(configPath({ XDG_CONFIG_HOME: '/tmp/custom' }, 'linux')).toBe(
      '/tmp/custom/prismage/config.json',
    );
    expect(configPath({ APPDATA: '/tmp/appdata' }, 'win32')).toBe(
      '/tmp/appdata/prismage/config.json',
    );
    expect(
      resolveProfile(
        { current: 'default', profiles: { default: { url: 'https://file.test', token: secret } } },
        'default',
        'https://flag.test',
        { PRISMAGE_URL: 'https://env.test', PRISMAGE_TOKEN: 'override' },
      ),
    ).toMatchObject({ url: 'https://env.test', token: 'override' });
  });
  it.each([
    'https://example.test',
    'http://localhost:5174',
    'http://127.0.0.1:5174',
    'http://[::1]:5174',
  ])('accepts %s', (url) => {
    expect(validateUrl(url)).toBe(url);
  });
  it.each([
    'http://example.test',
    'http://localhost.evil.test',
    'ftp://localhost',
    'https://user:password@example.test',
    'https://example.test/path',
    'https://example.test?token=secret',
    'not a url',
  ])('rejects %s', (url) => {
    expect(() => validateUrl(url)).toThrow();
  });
  it('lists config without credentials; switches and creates profiles; changing URL drops credentials', async () => {
    expect(await command(['config', 'list', '--json'])).toBe(0);
    expect(output.join('')).not.toContain(secret);
    expect(await command(['--profile', 'dev', 'config', 'set-url', 'http://localhost:5174'])).toBe(
      0,
    );
    expect(await command(['config', 'use', 'dev'])).toBe(0);
    expect((await readConfig(path)).current).toBe('dev');
    expect(await command(['--profile', 'default', 'config', 'set-url', 'https://other.test'])).toBe(
      0,
    );
    expect((await readConfig(path)).profiles.default?.token).toBeUndefined();
  });
  it('does not send saved credentials to a URL override on another origin', async () => {
    expect(await command(['whoami', '--url', 'https://evil.test'])).toBe(3);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('API commands and output', () => {
  it('prints exactly the API JSON on stdout, diagnostics on stderr, and no token/header diagnostics', async () => {
    const body = '{ "items": [{"name":"A","id":"one"}] }';
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/version') ? reply({ version: CLI_VERSION }) : new Response(body),
    );
    expect(await command(['projects', 'list', '--json', '--verbose'])).toBe(0);
    expect(output).toEqual([body]);
    expect(errors).toContain('GET /projects 200');
    expect(errors.join('')).not.toContain(secret);
    const call = fetcher.mock.calls.at(-1)!;
    expect(new Headers(call[1]?.headers).get('Authorization')).toBe(`Bearer ${secret}`);
    expect(call[1]?.redirect).toBe('error');
  });
  it.each([
    [401, 3, 'UNAUTHENTICATED'],
    [403, 4, 'FORBIDDEN'],
    [404, 5, 'NOT_FOUND'],
    [409, 6, 'CONFLICT'],
    [400, 6, 'VALIDATION_ERROR'],
    [500, 1, 'INTERNAL_ERROR'],
  ] as const)(
    'maps HTTP %i to exit %i and sends the error envelope to stderr',
    async (status, exit, code) => {
      fetcher.mockImplementation(async (url) =>
        String(url).endsWith('/cli/version')
          ? reply({ version: CLI_VERSION })
          : reply({ error: { code } }, status),
      );
      expect(await command(['whoami', '--json'])).toBe(exit);
      expect(output).toEqual([]);
      expect(JSON.parse(errors.at(-1)!)).toEqual({ error: { code } });
    },
  );
  it('uses explicit environment credentials without logging them or server error messages', async () => {
    const override = `pmg_${'b'.repeat(43)}`;
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/version')
        ? reply({ version: CLI_VERSION })
        : reply({ error: { code: 'UNAUTHENTICATED', message: override } }, 401),
    );
    expect(
      await command(['whoami', '--json', '--verbose'], {
        PRISMAGE_URL: 'https://override.test',
        PRISMAGE_TOKEN: override,
      }),
    ).toBe(3);
    const call = fetcher.mock.calls.at(-1)!;
    expect(String(call[0])).toBe('https://override.test/api/auth/me');
    expect(new Headers(call[1]?.headers).get('Authorization')).toBe(`Bearer ${override}`);
    expect(errors.join('')).not.toContain(override);
    expect(output).toEqual([]);
  });
  it('runs commands from PRISMAGE_URL/PRISMAGE_TOKEN alone, with no config file', async () => {
    const agentToken = `pmg_${'c'.repeat(43)}`;
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/version') ? reply({ version: CLI_VERSION }) : reply({ items: [] }),
    );
    expect(
      await command(['tasks', 'list', '--mine', '--json'], {
        PRISMAGE_URL: 'https://agent.test',
        PRISMAGE_TOKEN: agentToken,
      }),
    ).toBe(0);
    const call = fetcher.mock.calls.at(-1)!;
    expect(String(call[0])).toBe('https://agent.test/api/tasks?assignee=me');
    expect(new Headers(call[1]?.headers).get('Authorization')).toBe(`Bearer ${agentToken}`);
    expect(output.join('') + errors.join('')).not.toContain(agentToken);
  });
  it('uses aligned color-free human output and strips terminal control characters', () => {
    expect(
      human({
        items: [
          { id: 'one', name: 'First' },
          { id: 'two', name: 'Second' },
        ],
      }),
    ).toContain('id   name');
    expect(human(String.fromCharCode(27) + '[31munsafe')).not.toContain(String.fromCharCode(27));
  });
  it('maps network failures and missing auth safely', async () => {
    fetcher.mockRejectedValue(new Error(secret));
    expect(await command(['whoami'])).toBe(1);
    expect(errors.join('')).not.toContain(secret);
    await writeConfig(
      { current: 'default', profiles: { default: { url: 'https://example.test' } } },
      path,
    );
    expect(await command(['whoami'])).toBe(3);
  });
  it('rejects --owner for create/update and omits it from help', async () => {
    expect(await command(['projects', 'create', '--name', 'Project', '--owner', identity.id])).toBe(
      2,
    );
    expect(await command(['projects', 'update', identity.id, '--owner', identity.id])).toBe(2);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await command(['--help'])).toBe(0);
    expect(output.join('\n')).not.toContain('--owner');
  });
  it('documents task parent flags and rejects them on unrelated commands', async () => {
    expect(await command(['--help'])).toBe(0);
    const help = output.join('\n');
    expect(help).toContain('--parent <task-id>|none');
    expect(help).toContain('--complete-subtasks');
    expect(help).toContain('tasks subtasks <task-id>');
    expect(help).toContain('moves its subtasks too');
    expect(await command(['tasks', 'show', identity.id, '--parent', identity.id])).toBe(2);
    expect(await command(['tasks', 'update', identity.id, '--complete-subtasks'])).toBe(2);
    expect(fetcher.mock.calls.every(([url]) => String(url).endsWith('/cli/version'))).toBe(true);
  });
  it('documents the archived task flags and reports the current CLI version', async () => {
    expect(await command(['--help'])).toBe(0);
    const help = output.join('\n');
    expect(help).toContain('--status todo|doing|blocked|done|archived');
    expect(help).toContain('[--archived] [--include-archived]');
    expect(help).toContain('--archive-subtasks');
    output = [];
    expect(await command(['--version'])).toBe(0);
    expect(output.join('').trim()).toBe(CLI_VERSION);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('rejects unknown or empty task statuses locally without sending a task request', async () => {
    const invalid = [
      ['tasks', 'list', '--status', 'paused'],
      ['tasks', 'list', '--statuses', 'todo,paused'],
      ['tasks', 'list', '--statuses', 'todo,'],
      ['tasks', 'create', identity.id, '--title', 'T', '--status', 'paused'],
      ['tasks', 'update', identity.id, '--status', 'paused'],
    ];
    for (const argv of invalid) {
      errors = [];
      fetcher.mockClear();
      expect(await command(argv), argv.join(' ')).toBe(2);
      expect(errors.join(''), argv.join(' ')).toContain('Invalid or missing arguments');
      // The compatibility check may run first; no task request is ever sent.
      expect(
        fetcher.mock.calls.filter(([url]) => String(url).includes('/tasks')),
        argv.join(' '),
      ).toHaveLength(0);
    }
  });
  it('rejects removed member flags, groups commands and shares', async () => {
    expect(await command(['projects', 'update', identity.id, '--team', identity.id])).toBe(2);
    expect(
      await command(['projects', 'create', '--name', 'Project', '--member', identity.id]),
    ).toBe(2);
    expect(await command(['groups', 'list'])).toBe(2);
    expect(await command(['shares', 'get', 'project', identity.id])).toBe(2);
    expect(fetcher.mock.calls.some(([, init]) => init?.method && init.method !== 'GET')).toBe(
      false,
    );
  });
  it('sets and clears a project cover', async () => {
    const id = identity.id;
    expect(await command(['projects', 'cover', id, '--link', id])).toBe(0);
    expect(fetcher.mock.calls.at(-1)![1]).toMatchObject({ method: 'PATCH' });
    expect(JSON.parse(fetcher.mock.calls.at(-1)![1]!.body as string)).toEqual({ coverLinkId: id });
    expect(await command(['projects', 'cover', id, '--clear'])).toBe(0);
    expect(JSON.parse(fetcher.mock.calls.at(-1)![1]!.body as string)).toEqual({
      coverLinkId: null,
    });
    expect(await command(['projects', 'cover', id])).toBe(2);
    expect(await command(['projects', 'cover', id, '--link', 'bad'])).toBe(2);
  });
  it('previews assets, requires --yes in non-TTY and asks before deletion in TTY', async () => {
    const id = identity.id;
    const preview = { fingerprint: `v1:${'a'.repeat(64)}`, freeAssets: [], taskLinkedAssets: [] };
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === 'DELETE') return reply(null, 204);
      if (String(url).endsWith('/deletion-preview')) return reply(preview);
      return reply({ version: CLI_VERSION });
    });
    // The preview runs first, so an asset-bearing project never reaches a body-less delete.
    expect(await command(['projects', 'delete', id])).toBe(2);
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    io.isTTY = true;
    expect(await command(['projects', 'delete', id])).toBe(0);
    expect(io.confirm).toHaveBeenCalled();
    io.isTTY = false;
    expect(await command(['projects', 'delete', id, '--yes'])).toBe(0);
  });
  it('posts projects, filters project lists and lists teams using shared validation', async () => {
    expect(await command(['projects', 'create', '--name', 'Project'])).toBe(0);
    expect(JSON.parse(fetcher.mock.calls.at(-1)![1]!.body as string)).toEqual({
      name: 'Project',
    });
    expect(await command(['projects', 'update', identity.id, '--status', 'active'])).toBe(0);
    expect(JSON.parse(fetcher.mock.calls.at(-1)![1]!.body as string)).toEqual({
      status: 'active',
    });
    expect(await command(['projects', 'list', '--status', 'active', '--q', 'Text'])).toBe(0);
    expect(String(fetcher.mock.calls.at(-1)![0])).toContain('/api/projects?status=active&q=Text');
    expect(await command(['teams', 'list'])).toBe(0);
    expect(String(fetcher.mock.calls.at(-1)![0])).toContain('/api/teams');
  });
  it('rejects the removed clients command and client flags', async () => {
    const before = fetcher.mock.calls.length;
    expect(await command(['clients', 'list'])).toBe(2);
    expect(errors.at(-1)).toBe('Unknown command. Run prismage --help.');
    expect(fetcher.mock.calls.length).toBe(before);
    expect(await command(['projects', 'list', '--client', identity.id])).toBe(2);
    expect(
      await command(['projects', 'create', '--name', 'Project', '--client', identity.id]),
    ).toBe(2);
    expect(await command(['projects', 'update', identity.id, '--client', identity.id])).toBe(2);
    expect(fetcher.mock.calls.length).toBe(before);
    expect(await command(['--help'])).toBe(0);
    expect(output.join('\n')).not.toContain('clients');
  });
  it.each([false, true])('reports response-schema errors safely (JSON: %s)', async (json) => {
    const taskId = identity.id;
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/version')
        ? reply({ version: CLI_VERSION })
        : reply({ projectName: 42, [secret]: secret }),
    );
    expect(
      await command([
        'tasks',
        'attach',
        taskId,
        '--file',
        'missing.jpg',
        '--verbose',
        ...(json ? ['--json'] : []),
      ]),
    ).toBe(1);
    expect(output).toEqual([]);
    const error = errors.at(-1)!;
    expect(error).toContain('INVALID_RESPONSE');
    expect(error).toContain('projectName');
    expect(error).toContain('invalid_type');
    expect(error).not.toContain(secret);
    expect(error).not.toContain('42');
    if (json) {
      const envelope = JSON.parse(error);
      expect(envelope.error.code).toBe('INVALID_RESPONSE');
      expect(envelope.error.issues).toEqual(
        expect.arrayContaining([{ code: 'invalid_type', path: 'projectName' }]),
      );
      expect(envelope.error.issues.length).toBeLessThanOrEqual(5);
    }
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });
  it('gives an actionable schema error without verbose diagnostics by default', async () => {
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/version') ? reply({ version: CLI_VERSION }) : reply({}),
    );
    expect(await command(['tasks', 'attach', identity.id, '--file', 'missing.jpg', '--json'])).toBe(
      1,
    );
    const error = JSON.parse(errors.at(-1)!).error;
    expect(error.code).toBe('INVALID_RESPONSE');
    expect(error.message).toContain('matching CLI');
    expect(error).not.toHaveProperty('issues');
    expect(output).toEqual([]);
  });
  it('warns on version mismatch without contaminating stdout', async () => {
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/version') ? reply({ version: '99.0.0' }) : reply(identity),
    );
    expect(await command(['whoami', '--json'])).toBe(0);
    expect(errors[0]).toContain('VERSION_MISMATCH');
    expect(output).toEqual([JSON.stringify(identity)]);
  });
  it.each(['bash', 'zsh', 'fish', 'powershell'])(
    'generates %s completion without config or network',
    async (shell) => {
      await rm(path);
      expect(await command(['completion', shell])).toBe(0);
      expect(output[0]).toContain('prismage');
      expect(output[0]).not.toContain('clients');
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
});

describe('login and logout', () => {
  it('reads a token from stdin, validates identity, saves 0600 and never prints it even with --json', async () => {
    await mkdir(dirname(path), { recursive: true });
    await rm(path);
    expect(
      await command(['login', '--url', 'https://example.test', '--with-token', '--json']),
    ).toBe(0);
    expect((await readConfig(path)).profiles.default?.token).toBe(secret);
    expect(await readFile(path, 'utf8')).toContain(secret);
    expect(output).toEqual([]);
    expect(errors.join('')).not.toContain(secret);
    expect(await command(['login', '--with-token', secret])).toBe(2);
    expect(errors.join('')).not.toContain(secret);
  });
  it('login --with-token on a terminal prompts without echo, validates and saves without printing', async () => {
    await rm(path);
    io.isTTY = true;
    io.secret = vi.fn(async () => secret);
    expect(await command(['login', '--url', 'https://example.test', '--with-token'])).toBe(0);
    expect(io.secret).toHaveBeenCalledWith('Token: ');
    expect(errors).toContain('Signed in as CLI.');
    expect((await readConfig(path)).profiles.default?.token).toBe(secret);
    expect(errors.join('')).not.toContain(secret);
    await rm(path);
    io.secret = async () => 'nope';
    expect(await command(['login', '--url', 'https://example.test', '--with-token'])).toBe(2);
    expect(errors.at(-1)).toBe('Invalid token.');
    await expect(readFile(path, 'utf8')).rejects.toThrow();
  });
  it('rejects the removed agent command', async () => {
    expect(await command(['agent', 'login'])).toBe(2);
    expect(errors.at(-1)).toBe('Unknown command. Run prismage --help.');
  });
  it('polls pending, adds five seconds on slow_down, opens a browser and stores the one-time result privately', async () => {
    let polls = 0;
    fetcher.mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/cli/version') return reply({ version: CLI_VERSION });
      if (path === '/api/cli/device')
        return reply({
          deviceCode: 'device-secret',
          userCode: 'BCDF-GHJK',
          verificationUri: 'https://example.test/cli/activate',
          verificationUriComplete: 'https://example.test/cli/activate?code=BCDF-GHJK',
          interval: 5,
          expiresIn: 600,
        });
      polls++;
      if (polls <= 2)
        return reply({ error: { code: polls === 1 ? 'authorization_pending' : 'slow_down' } }, 400);
      return reply({
        token: secret,
        expiresAt: '2027-01-01T00:00:00.000Z',
        scope: 'write',
        user: { email: identity.email, name: null },
      });
    });
    expect(await command(['login', '--scope', 'write', '--days', '30', '--json'])).toBe(0);
    expect(io.sleep).toHaveBeenNthCalledWith(1, 5000);
    expect(io.sleep).toHaveBeenNthCalledWith(2, 5000);
    expect(io.sleep).toHaveBeenNthCalledWith(3, 10000);
    expect(io.openBrowser).toHaveBeenCalledWith(
      'https://example.test/cli/activate?code=BCDF-GHJK&scope=write&days=30',
    );
    expect(output).toEqual([]);
    expect(errors.join('')).not.toContain(secret);
    expect(errors.join('')).not.toContain('device-secret');
    expect((await readConfig(path)).profiles.default?.token).toBe(secret);
  });
  it('does not open a browser with --no-browser and terminates on denial', async () => {
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/version')
        ? reply({ version: CLI_VERSION })
        : String(url).endsWith('/cli/device')
          ? reply({
              deviceCode: 'secret',
              userCode: 'BCDF-GHJK',
              verificationUri: 'https://example.test/cli/activate',
              verificationUriComplete: 'https://example.test/cli/activate?code=BCDF-GHJK',
              interval: 5,
              expiresIn: 600,
            })
          : reply({ error: { code: 'access_denied' } }, 400),
    );
    expect(await command(['login', '--no-browser'])).toBe(6);
    expect(io.openBrowser).not.toHaveBeenCalled();
  });
  it('calls bearer-only logout with no body and removes only the matching saved token after success', async () => {
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/logout') ? reply(null, 204) : reply({ version: CLI_VERSION }),
    );
    expect(await command(['logout'])).toBe(0);
    const init = fetcher.mock.calls.at(-1)![1]!;
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).get('Cookie')).toBeNull();
    expect((await readConfig(path)).profiles.default?.token).toBeUndefined();
  });
  it('keeps the local token when server revocation fails', async () => {
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/logout')
        ? reply({ error: { code: 'INTERNAL_ERROR' } }, 500)
        : reply({ version: CLI_VERSION }),
    );
    expect(await command(['logout'])).toBe(1);
    expect((await readConfig(path)).profiles.default?.token).toBe(secret);
  });
});

describe('forward-compatible responses', () => {
  const taskId = '00000000-0000-4000-8000-0000000000aa';
  const projectId = '00000000-0000-4000-8000-0000000000bb';
  const task = {
    id: taskId,
    projectId,
    projectName: 'Project',
    title: 'Task',
    description: null,
    status: 'todo',
    assignee: { ...identity, futureField: 'ignored' },
    dueDate: null,
    durationMinutes: null,
    tags: [],
    parent: null,
    noteCount: 0,
    assetCount: 0,
    canWrite: true,
    teamOverride: false,
    teams: [],
    createdBy: identity,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    futureField: 'ignored',
  };
  it('parses a task carrying fields this CLI version does not know', async () => {
    const linked = {
      id: taskId,
      projectId,
      projectName: 'Mock Project',
      asset: {
        id: taskId,
        kind: 'link',
        status: 'ready',
        name: 'Doc',
        blobPathname: null,
        url: 'https://example.com/docs',
        contentType: null,
        sizeBytes: null,
        uploader: {
          id: identity.id,
          name: identity.name,
          email: identity.email,
          avatarUrl: null,
        },
        createdAt: '2026-01-01T00:00:00.000Z',
        canDelete: true,
      },
      createdBy: identity.id,
      createdAt: '2026-01-01T00:00:00.000Z',
      tags: [],
      teamOverride: false,
      teams: [],
      canUnlink: true,
      canRemove: true,
      taskOwned: true,
      task: { id: taskId, title: 'Mock Task' },
    };
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/version')
        ? reply({ version: CLI_VERSION })
        : String(url).endsWith(`/tasks/${taskId}`)
          ? reply(task)
          : reply(linked),
    );
    expect(
      await command(['tasks', 'attach', taskId, 'https://example.com/docs', '--name', 'Doc']),
    ).toBe(0);
    expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe(
      `https://example.test/api/projects/${projectId}/assets`,
    );
  });
  it('parses the identity response carrying fields this CLI version does not know', async () => {
    fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/cli/version')
        ? reply({ version: CLI_VERSION })
        : String(url).endsWith('/auth/me')
          ? reply({ ...identity, futureField: 'ignored' })
          : reply(null, 204),
    );
    expect(await command(['tasks', 'subscribe', taskId])).toBe(0);
    expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe(
      `https://example.test/api/tasks/${taskId}/subscribers/${identity.id}`,
    );
  });
  it('accepts a device-code response with another interval and unknown fields', async () => {
    fetcher.mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/cli/version') return reply({ version: CLI_VERSION });
      if (path === '/api/cli/device')
        return reply({
          deviceCode: 'device-secret',
          userCode: 'BCDF-GHJK',
          verificationUri: 'https://example.test/cli/activate',
          verificationUriComplete: 'https://example.test/cli/activate?code=BCDF-GHJK',
          interval: 3,
          expiresIn: 900,
          futureField: 'ignored',
        });
      return reply({
        token: secret,
        expiresAt: '2027-01-01T00:00:00.000Z',
        scope: 'read',
        user: { email: identity.email, name: null, futureField: 'ignored' },
        futureField: 'ignored',
      });
    });
    expect(await command(['login', '--no-browser'])).toBe(0);
    expect(io.sleep).toHaveBeenCalledWith(3000);
    expect((await readConfig(path)).profiles.default?.token).toBe(secret);
  });
});

it('routes users and project administration to server-enforced admin endpoints', async () => {
  fetcher.mockImplementation(async (url) =>
    String(url).endsWith('/cli/version')
      ? reply({ version: CLI_VERSION })
      : reply({ items: [{ ...identity, isAdmin: true }] }),
  );
  expect(await command(['users', 'list'])).toBe(0);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe('https://example.test/api/admin/users');
  expect(output.at(-1)?.split('\n')[0]).toContain('admin');
  expect(output.at(-1)).not.toContain('role');
  expect(await command(['admin', 'projects', 'list'])).toBe(0);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe('https://example.test/api/admin/projects');
  expect(
    await command(['admin', 'projects', 'teams', 'set', identity.id, '--team', identity.id]),
  ).toBe(0);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe(
    `https://example.test/api/admin/projects/${identity.id}/teams`,
  );
  expect(JSON.parse(fetcher.mock.calls.at(-1)![1]!.body as string)).toEqual({
    teams: [{ teamId: identity.id, level: 'write' }],
  });
});
it('reports server denial of the admin-only user inventory', async () => {
  fetcher.mockImplementation(async (url) =>
    String(url).endsWith('/cli/version')
      ? reply({ version: CLI_VERSION })
      : reply({ error: { code: 'FORBIDDEN' } }, 403),
  );
  expect(await command(['users', 'list'])).not.toBe(0);
  expect(errors.join('')).toContain('You do not have permission for this action.');
});

describe('update', () => {
  it('installs the tarball of the current profile, or of --profile, without calling the server', async () => {
    const installPackage = vi.fn(async () => 0);
    io.installPackage = installPackage;
    await writeConfig(
      {
        current: 'default',
        profiles: { default: { url: 'https://example.test' }, home: { url: 'https://home.test' } },
      },
      path,
    );
    expect(await command(['update', '--json'])).toBe(0);
    expect(installPackage).toHaveBeenLastCalledWith('https://example.test/cli/prismage-cli.tgz');
    expect(JSON.parse(output[0]!)).toEqual({
      updated: true,
      tarball: 'https://example.test/cli/prismage-cli.tgz',
    });
    expect(await command(['update', '--profile', 'home'])).toBe(0);
    expect(installPackage).toHaveBeenLastCalledWith('https://home.test/cli/prismage-cli.tgz');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('fails when npm fails or cannot start', async () => {
    io.installPackage = vi.fn(async () => 243);
    expect(await command(['update'])).toBe(1);
    expect(errors[0]).toBe('npm install failed with exit code 243.');
    io.installPackage = vi.fn(async () => {
      throw new Error('ENOENT');
    });
    expect(await command(['update'])).toBe(1);
    expect(errors[1]).toContain('npm could not be started');
    expect(output).toEqual([]);
  });

  it('refuses shell metacharacters in the origin and extra arguments', async () => {
    const installPackage = vi.fn(async () => 0);
    io.installPackage = installPackage;
    await writeConfig(
      { current: 'default', profiles: { default: { url: 'https://a&b.test' } } },
      path,
    );
    expect(await command(['update'])).toBe(2);
    expect(errors[0]).toBe('Unsupported server URL for update.');
    expect(await command(['update', 'now'])).toBe(2);
    expect(installPackage).not.toHaveBeenCalled();
  });
});
