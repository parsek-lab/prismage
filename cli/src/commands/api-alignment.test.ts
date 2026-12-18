import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLI_VERSION } from 'shared';
import { type IO } from '../context';
import { help, run } from '../run';

const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const token = `pmg_${'a'.repeat(43)}`;
const password = 'private-password-canary';
const raw = '{"items":[],"futureField":"preserved"}';
// Asset responses are versioned by the opt-in contract header, so they are parsed strictly.
const asset = {
  id,
  kind: 'file',
  status: 'ready',
  name: 'report.pdf',
  blobPathname: `assets/${id}/report.pdf`,
  url: null,
  contentType: 'application/pdf',
  sizeBytes: 4,
  uploader: { id, name: 'Writer', email: 'writer@example.com', avatarUrl: null },
  createdAt: '2026-01-01T00:00:00.000Z',
  canDelete: true,
  canRename: true,
};
const link = {
  id: other,
  projectId: id,
  projectName: 'Project',
  asset,
  createdBy: id,
  createdAt: '2026-01-01T00:00:00.000Z',
  tags: [],
  teamOverride: false,
  teams: [],
  canUnlink: true,
  canRemove: false,
  taskOwned: false,
  task: null,
  canDetach: false,
  canMove: true,
};
const linkResponse = JSON.stringify(link);
const assetsResponse = JSON.stringify({ items: [link] });
/** Every asset response the CLI parses, keyed by the route that returns it. */
const assetResponses: Record<string, string> = {
  [`/tasks/${id}/assets`]: assetsResponse,
  [`/projects/${id}/assets`]: assetsResponse,
  [`/project-assets/${id}`]: linkResponse,
  [`/project-assets/${id}/use-as-cover`]: linkResponse,
};
let directory: string;
let out: string[];
let err: string[];
let io: IO;
let calls: { path: string; method: string; body?: unknown; headers: Record<string, string> }[];
let status: number;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'prismage-cli-alignment-'));
  out = [];
  err = [];
  calls = [];
  status = 200;
  io = {
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    isTTY: false,
    stdin: vi.fn(async () => password),
    secret: vi.fn(async () => password),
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
    const path = String(url).replace('https://example.test/api', '').split('?')[0]!;
    return new Response(
      status === 204
        ? null
        : status === 200
          ? (assetResponses[`${init?.method ?? 'GET'} ${path}`] ?? assetResponses[path] ?? raw)
          : JSON.stringify({
              error: {
                code:
                  status === 403
                    ? 'INSUFFICIENT_SCOPE'
                    : status === 401
                      ? 'UNAUTHENTICATED'
                      : status === 404
                        ? 'NOT_FOUND'
                        : 'TASK_ARCHIVED',
                message: password,
              },
            }),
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
const query = () =>
  Object.fromEntries(new URL(`https://example.test${calls.at(-1)!.path}`).searchParams);

describe('API alignment command routing and raw JSON compatibility', () => {
  it.each<[string[], string, string, unknown?]>([
    [['health'], '/health', 'GET'],
    [['tasks', 'notes', id], `/tasks/${id}/notes`, 'GET'],
    [['tasks', 'assets', id], `/tasks/${id}/assets`, 'GET'],
    [['tasks', 'subscribers', id], `/tasks/${id}/subscribers`, 'GET'],
    [['tasks', 'assignees', id], `/projects/${id}/tasks/assignees`, 'GET'],
    [['tasks', 'filter-options'], '/tasks/filter-options', 'GET'],
    [['tasks', 'parent-options'], '/tasks/parent-options', 'GET'],
    [['tasks', 'rank', id, '--before', other], `/tasks/${id}/rank`, 'PUT', { beforeId: other }],
    [['tasks', 'rank', id, '--last'], `/tasks/${id}/rank`, 'PUT', { beforeId: null }],
    [['notes', 'filter-options', id], `/projects/${id}/notes/filter-options`, 'GET'],
    [['properties', 'filter-options', id], `/projects/${id}/properties/filter-options`, 'GET'],
    [['assets', 'filter-options', id], `/projects/${id}/assets/filter-options`, 'GET'],
    [['assets', 'use-as-cover', id], `/project-assets/${id}/use-as-cover`, 'POST'],
    [['notifications', 'read', id], `/notifications/${id}/read`, 'POST'],
    [['notifications', 'read-all'], '/notifications/read-all', 'POST'],
    [['users', 'list'], '/admin/users', 'GET'],
    [['users', 'directory'], '/users', 'GET'],
    [['users', 'mentionable'], '/users/mentionable', 'GET'],
    [
      ['users', 'invite', '--email', 'USER@EXAMPLE.COM'],
      '/users',
      'POST',
      { email: 'user@example.com', isAdmin: false },
    ],
    [
      ['users', 'invite', '--email', 'user@example.com', '--admin', 'true'],
      '/users',
      'POST',
      { email: 'user@example.com', isAdmin: true },
    ],
    [
      ['users', 'create-service', '--name', ' Build agent '],
      '/users',
      'POST',
      { kind: 'service', name: 'Build agent' },
    ],
    [
      [
        'users',
        'update',
        id,
        '--email',
        'NEW@EXAMPLE.COM',
        '--name',
        ' New ',
        '--admin',
        'false',
        '--disabled',
        'true',
        '--team',
        other,
        '--yes',
      ],
      `/users/${id}`,
      'PATCH',
      { email: 'new@example.com', name: 'New', isAdmin: false, disabled: true, teamIds: [other] },
    ],
    [
      ['users', 'update', id, '--clear-name', '--clear-teams', '--yes'],
      `/users/${id}`,
      'PATCH',
      { name: null, teamIds: [] },
    ],
    [
      ['profile', 'update', '--name', ' New ', '--locale', 'it', '--theme', 'dark'],
      '/users/me',
      'PATCH',
      { name: 'New', locale: 'it', theme: 'dark' },
    ],
    [['profile', 'update', '--clear-name'], '/users/me', 'PATCH', { name: null }],
    [['properties', 'update', id, '--clear-tags'], `/properties/${id}`, 'PATCH', { tags: [] }],
    [['assets', 'tags', id, '--clear-tags'], `/project-assets/${id}`, 'PATCH', { tags: [] }],
    [
      ['projects', 'update', id, '--clear-description'],
      `/projects/${id}`,
      'PATCH',
      { description: null },
    ],
    [
      ['tasks', 'update', id, '--clear-description'],
      `/tasks/${id}`,
      'PATCH',
      { description: null },
    ],
    ...(['tasks', 'notes', 'properties', 'assets'] as const).map(
      (resource): [string[], string, string, unknown] => [
        [resource, resource === 'assets' ? 'tags' : 'update', id, '--clear-teams'],
        `/${resource === 'assets' ? 'project-assets' : resource}/${id}`,
        'PATCH',
        { teams: [] },
      ],
    ),
  ])('%j -> %s %s', async (argv, path, method, body) => {
    expect(await command(argv)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ path, method });
    expect(calls[0]!.body).toEqual(body);
    expect(calls[0]!.headers.Authorization).toBe(
      argv[0] === 'health' ? undefined : `Bearer ${token}`,
    );
    expect(out).toEqual([assetResponses[path] ?? raw]);
    expect(err).toEqual([]);
    expect(calls[0]!.headers['X-Prismage-Asset-Contract']).toBe('1');
  });

  it('preserves empty output for rank HTTP 204', async () => {
    status = 204;
    expect(await command(['tasks', 'rank', id, '--last'])).toBe(0);
    expect(out).toEqual([]);
  });
});

describe('server-side list and facet filters', () => {
  it('encodes project task filters and normalizes statuses/tags with shared contracts', async () => {
    expect(
      await command([
        'tasks',
        'list',
        '--project',
        id,
        '--q',
        ' literal & value ',
        '--statuses',
        ' todo,doing,todo ',
        '--assignee',
        'unassigned',
        '--tag',
        ' AGENT ',
        '--tag',
        'api',
        '--include-children',
        '--task-project',
        other,
      ]),
    ).toBe(0);
    expect(calls[0]!.path.split('?')[0]).toBe(`/projects/${id}/tasks`);
    expect(query()).toEqual({
      q: 'literal & value',
      statuses: 'todo,doing',
      assignee: 'all',
      assigneeId: 'unassigned',
      tags: 'agent,api',
      includeChildren: 'true',
      taskProjectId: other,
    });
  });
  it('accepts blocked in --status and normalizes a deduplicated --statuses list', async () => {
    expect(await command(['tasks', 'list', '--status', 'blocked'])).toBe(0);
    // The shared list schema keeps its existing assignee default; only the status value is new.
    expect(query()).toEqual({ assignee: 'all', status: 'blocked' });
    // The shared schema trims and de-duplicates the CSV before encoding.
    expect(await command(['tasks', 'list', '--statuses', ' todo, blocked,todo '])).toBe(0);
    expect(query()).toEqual({ assignee: 'all', statuses: 'todo,blocked' });
    // Six tokens, five distinct statuses: accepted, in first-seen order, no new token cap.
    expect(
      await command(['tasks', 'list', '--statuses', 'todo,doing,blocked,done,archived,todo']),
    ).toBe(0);
    expect(query()).toEqual({ assignee: 'all', statuses: 'todo,doing,blocked,done,archived' });
  });
  it('filters global tasks by assignee, status, tags and text', async () => {
    expect(
      await command([
        'tasks',
        'list',
        '--assignee',
        other,
        '--status',
        'doing',
        '--tag',
        'agent',
        '--q',
        'Work',
      ]),
    ).toBe(0);
    expect(query()).toEqual({
      assignee: 'all',
      assigneeId: other,
      status: 'doing',
      tags: 'agent',
      q: 'Work',
    });
  });
  it('does not silently drop --due-soon with --project', async () => {
    expect(await command(['tasks', 'list', '--project', id, '--mine', '--due-soon'])).toBe(0);
    expect(calls[0]!.path.split('?')[0]).toBe('/tasks');
    expect(query()).toEqual({ projectId: id, assignee: 'me', dueSoon: 'true' });
  });
  it.each<[string[], Record<string, string>]>([
    [
      ['projects', 'list', '--has-open-tasks', '--has-todo-tasks', '--has-my-todo-tasks'],
      { hasOpenTasks: 'true', hasTodoTasks: 'true', hasMyTodoTasks: 'true' },
    ],
    [['teams', 'list', '--mine'], { mine: 'true' }],
    [['tasks', 'list', '--hide-done'], { assignee: 'all', hideDone: 'true' }],
    [
      ['tasks', 'filter-options', '--project', id, '--include-children'],
      { projectId: id, includeChildren: 'true' },
    ],
    [['tasks', 'parent-options', '--task', id], { taskId: id }],
    [['tasks', 'parent-options', '--project', other], { projectId: other }],
    [
      ['tasks', 'parent-options', '--task', id, '--project', other],
      { taskId: id, projectId: other },
    ],
    [
      [
        'notes',
        'list',
        id,
        '--author',
        other,
        '--q',
        ' notes ',
        '--include-children',
        '--hide-task-items',
      ],
      { author: other, q: 'notes', includeChildren: 'true', hideTaskItems: 'true' },
    ],
    [
      [
        'properties',
        'list',
        id,
        '--key',
        ' KEY ',
        '--tag',
        ' PROD ',
        '--q',
        ' url ',
        '--include-children',
      ],
      { key: 'key', tag: 'prod', q: 'url', includeChildren: 'true' },
    ],
    [
      ['properties', 'tags', '--q', ' Prod ', '--project', id, '--include-children'],
      { q: 'Prod', projectId: id, includeChildren: 'true' },
    ],
    [
      [
        'assets',
        'project',
        id,
        '--tag',
        ' PROD ',
        '--q',
        ' pdf ',
        '--kind',
        'file',
        '--include-children',
        '--hide-task-items',
      ],
      { tag: 'prod', q: 'pdf', kind: 'file', includeChildren: 'true', hideTaskItems: 'true' },
    ],
    ...(['notes', 'assets'] as const).map((resource): [string[], Record<string, string>] => [
      [resource, 'filter-options', id, '--include-children', '--hide-task-items'],
      { includeChildren: 'true', hideTaskItems: 'true' },
    ]),
    [['properties', 'filter-options', id, '--include-children'], { includeChildren: 'true' }],
  ])('encodes %j', async (argv, expected) => {
    expect(await command(argv)).toBe(0);
    expect(query()).toEqual(expected);
  });
});

describe('validation, confirmation, credential and error safety', () => {
  it.each([
    ['tasks', 'list', '--statuses', 'todo', '--status', 'todo'],
    ['tasks', 'list', '--statuses', 'todo', '--hide-done'],
    ['tasks', 'list', '--statuses', 'todo', '--include-archived'],
    ['tasks', 'list', '--statuses', ''],
    ['tasks', 'list', '--statuses', 'unknown'],
    ['tasks', 'list', '--mine', '--assignee', id],
    ['tasks', 'list', '--archived', '--status', 'doing'],
    ['tasks', 'list', '--include-children'],
    ['tasks', 'list', '--task-project', id],
    ['tasks', 'list', '--project', id, '--due-soon', '--include-children'],
    ['tasks', 'list', '--assignee', 'none'],
    ['tasks', 'list', '--tag', 'a,b'],
    ['tasks', 'list', '--q', ' '],
    ['tasks', 'filter-options', '--project', 'bad'],
    ['tasks', 'parent-options', '--task', 'bad'],
    ['tasks', 'parent-options', '--project', 'bad'],
    ['tasks', 'parent-options', '--task', id, '--project', 'bad'],
    ['tasks', 'parent-options', '--task', id, '--include-children'],
    ['tasks', 'parent-options', 'extra'],
    ['tasks', 'rank', id],
    ['tasks', 'rank', id, '--before', other, '--last'],
    ['tasks', 'rank', id, '--before', 'bad'],
    ['tasks', 'notes', 'bad'],
    ['tasks', 'assets', id, 'extra'],
    ['tasks', 'subscribers', id, '--yes'],
    ['notes', 'list', id, '--author', 'bad'],
    ['notes', 'filter-options', id, '--q', 'unsupported'],
    ['assets', 'project', id, '--kind', 'script'],
    ['assets', 'filter-options', id, '--tag', 'unsupported'],
    ['assets', 'use-as-cover', id, '--yes'],
    ['properties', 'tags', '--project', 'bad'],
    ['properties', 'keys', '--project', id],
    ['properties', 'filter-options', id, '--q', 'unsupported'],
    ['notifications', 'read', 'bad'],
    ['notifications', 'read-all', id],
    ['users', 'list', id],
    ['users', 'directory', '--admin', 'true'],
    ['users', 'invite', '--email', 'not-email'],
    ['users', 'invite', '--email', 'user@example.com', '--admin', 'yes'],
    ['users', 'create-service'],
    ['users', 'create-service', '--name', ' '],
    ['users', 'create-service', '--name', 'Agent', '--admin', 'false'],
    ['users', 'create-service', '--name', 'Agent', '--email', 'a@b.test'],
    ['users', 'create-service', id, '--name', 'Agent'],
    ['users', 'update', id, '--admin', 'yes', '--set-password', '--yes'],
    ['users', 'update', id, '--team', id, '--clear-teams', '--yes'],
    ['users', 'update', id, '--team', 'bad', '--yes'],
    ['users', 'update', id, '--name', 'Name', '--clear-name', '--yes'],
    ['users', 'update', id, '--yes'],
    ['profile', 'update', '--theme', 'invalid'],
    ['profile', 'update', '--locale', 'xx'],
    ['profile', 'update', '--name', 'Name', '--clear-name'],
    ['profile', 'update'],
    ['properties', 'update', id, '--tag', 'a', '--clear-tags'],
    ['assets', 'tags', id, '--tag', 'a', '--clear-tags'],
    ['tasks', 'update', id, '--clear-teams', '--inherit-teams'],
    ['notes', 'update', id, '--clear-teams', '--teams', id],
    ['projects', 'update', id, '--description', 'text', '--clear-description'],
    ['tasks', 'update', id, '--description', 'text', '--clear-description'],
    ['users', 'update', id, '--password', password],
    ['health', '--yes'],
  ])('rejects %j without a resource request', async (...argv) => {
    expect(await command(argv)).toBe(2);
    expect(calls).toEqual([]);
    expect(io.secret).not.toHaveBeenCalled();
    expect(io.stdin).not.toHaveBeenCalled();
    expect(out.join('') + err.join('')).not.toContain(password);
  });

  it('requires confirmation before changing an account or reading its password', async () => {
    expect(await command(['users', 'update', id, '--set-password'])).toBe(2);
    expect(calls).toEqual([]);
    expect(io.stdin).not.toHaveBeenCalled();
    io.isTTY = true;
    io.confirm = vi.fn(async () => false);
    expect(await command(['users', 'update', id, '--set-password'])).toBe(2);
    expect(calls).toEqual([]);
    expect(io.secret).not.toHaveBeenCalled();
  });
  it.each([false, true])('reads passwords only from stdin/hidden prompt (TTY=%s)', async (tty) => {
    io.isTTY = tty;
    expect(await command(['users', 'update', id, '--set-password', '--yes', '--verbose'])).toBe(0);
    expect(calls[0]!.body).toEqual({ password });
    expect(tty ? io.secret : io.stdin).toHaveBeenCalledOnce();
    expect(tty ? io.stdin : io.secret).not.toHaveBeenCalled();
    expect(out.join('') + err.join('')).not.toContain(password);
    expect(out.join('') + err.join('')).not.toContain(token);
  });
  it('rejects short password input without echoing it or sending a request', async () => {
    io.stdin = vi.fn(async () => 'short');
    expect(await command(['users', 'update', id, '--set-password', '--yes'])).toBe(2);
    expect(calls).toEqual([]);
    expect(err.join('')).not.toContain('short');
  });
  it.each([401, 403, 404, 409])(
    'preserves HTTP %s error/exit code without leaking messages or retrying scope',
    async (httpStatus) => {
      status = httpStatus;
      expect(await command(['notifications', 'read', id, '--verbose'])).toBe(
        { 401: 3, 403: 4, 404: 5, 409: 6 }[httpStatus],
      );
      expect(calls).toHaveLength(1);
      expect(out).toEqual([]);
      const envelope = JSON.parse(err.at(-1)!);
      expect(envelope.error.code).toBe(
        httpStatus === 403
          ? 'INSUFFICIENT_SCOPE'
          : httpStatus === 401
            ? 'UNAUTHENTICATED'
            : httpStatus === 404
              ? 'NOT_FOUND'
              : 'TASK_ARCHIVED',
      );
      expect(err.join('')).not.toContain(password);
      expect(err.join('')).not.toContain(token);
    },
  );
  it('does not offer cookie-only credential management or device approval', () => {
    expect(help).not.toContain('tokens create');
    expect(help).not.toContain('device approve');
    expect(help).toContain('Never pass passwords as arguments.');
  });
});

it('opts in to identity markers on every request and documents agent creation', async () => {
  await command(['users', 'list']);
  await command(['tasks', 'notes', id]);
  for (const call of calls) expect(call.headers['X-Prismage-Identity-Kind']).toBe('1');
  expect(help).toContain('users create-service --name <name>');
  expect(help).toContain('issue its tokens in the web app');
});
