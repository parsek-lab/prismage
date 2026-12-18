import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSET_CONTRACT_ERROR_CODES, CLI_VERSION } from 'shared';
import { CliError } from '../config';
import { Client, parse, type IO } from '../context';
import { displayName, restoreDisplayName } from '../lifecycle-display';
import { run } from '../run';
import { assets } from './assets';
import { projects } from './projects';
import { tasks } from './tasks';

const token = `pmg_${'a'.repeat(43)}`;
const profile = { url: 'https://example.test', token };
const fingerprint = `v1:${'a'.repeat(64)}`;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const projectId = uuid(1);
const destination = uuid(2);
const taskId = uuid(3);
const assetId = uuid(4);
const linkId = uuid(5);

const taskDto = () => ({
  id: taskId,
  projectId,
  projectName: 'Project',
  title: 'Task',
  description: null,
  status: 'todo',
  assignee: null,
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 0, ownIgnored: false },
  tags: [],
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite: true,
  teamOverride: false,
  teams: [],
  createdBy: assetDto.uploader,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});
const file = { id: assetId, kind: 'file' as const, name: 'report.pdf' };
const assetDto = {
  id: assetId,
  kind: 'file' as const,
  status: 'ready' as const,
  name: 'report.pdf',
  blobPathname: `assets/${assetId}/report.pdf`,
  url: null,
  contentType: 'application/pdf',
  sizeBytes: 4,
  uploader: { id: uuid(9), name: 'Writer', email: 'writer@example.com', avatarUrl: null },
  createdAt: '2026-01-01T00:00:00.000Z',
  canDelete: true,
  canRename: true,
};
const linkDto = {
  id: linkId,
  projectId,
  projectName: 'Project',
  asset: assetDto,
  createdBy: uuid(9),
  createdAt: '2026-01-01T00:00:00.000Z',
  tags: [],
  teamOverride: false,
  teams: [],
  canUnlink: true,
  canRemove: false,
  taskOwned: true,
  task: { id: taskId, title: 'Task' },
  canDetach: true,
  canMove: false,
};

type Call = { path: string; method: string; body?: unknown; headers: Record<string, string> };
let calls: Call[];
let out: string[];
let err: string[];
let io: IO;
let confirmSpy: ReturnType<typeof vi.fn<(message: string) => Promise<boolean>>>;
let errSpy: ReturnType<typeof vi.fn<(text: string) => void>>;
let routes: Map<string, () => Response>;

const json = (data: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(data), { status });
const errorResponse = (code: string, status = 409) => json({ error: { code } }, status);
const route = (key: string, handler: () => Response) => routes.set(key, handler);
const emptyTaskPreview = () => ({ fingerprint, assets: [] });
const emptyProjectPreview = () => ({ fingerprint, freeAssets: [], taskLinkedAssets: [] });

function client(argv: string[]) {
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const path = String(url).replace(profile.url, '').split('?')[0]!;
    const method = init?.method ?? 'GET';
    calls.push({
      path,
      method,
      ...(init?.body === undefined ? {} : { body: JSON.parse(String(init.body)) }),
      headers: init?.headers as Record<string, string>,
    });
    const handler = routes.get(`${method} ${path}`);
    return handler ? handler() : json({});
  });
  return new Client(profile, parse(argv), io, fetcher);
}

async function command(group: 'tasks' | 'projects' | 'assets', argv: string[]) {
  const c = client(argv);
  if (group === 'tasks') return tasks(c, c.args);
  if (group === 'projects') return projects(c, c.args);
  return assets(c, c.args);
}

beforeEach(() => {
  calls = [];
  out = [];
  err = [];
  routes = new Map();
  confirmSpy = vi.fn(async () => true);
  errSpy = vi.fn((text: string) => {
    err.push(text);
  });
  io = {
    out: (text) => out.push(text),
    err: errSpy,
    stdin: async () => '',
    secret: async () => '',
    confirm: confirmSpy,
    choose: async () => 'cancel' as const,
    isTTY: true,
    sleep: async () => {},
    openBrowser: async () => {},
  };
});
afterEach(() => {
  vi.clearAllMocks();
});

describe('opt-in asset contract transport', () => {
  it('sends the contract header on asset, task and project requests', async () => {
    route(`GET /api/assets/${assetId}`, () => json({ ...assetDto, linkedProjectIds: [] }));
    route(`GET /api/tasks/${taskId}/deletion-preview`, () => json(emptyTaskPreview()));
    route(`GET /api/projects/${projectId}/deletion-preview`, () => json(emptyProjectPreview()));
    io.isTTY = false;
    await command('assets', ['assets', 'show', assetId]);
    await command('tasks', ['tasks', 'delete', taskId, '--yes']);
    await command('projects', ['projects', 'delete', projectId, '--yes']);
    // One show, then a preview and a confirmation for each lifecycle command.
    expect(calls.map((call) => call.method)).toEqual(['GET', 'GET', 'DELETE', 'GET', 'DELETE']);
    for (const call of calls) expect(call.headers['X-Prismage-Asset-Contract']).toBe('1');
  });

  it('treats absent capabilities from an older server as false and rejects unknown fields', async () => {
    // An installed CLI must keep working against a server that predates the contract fields.
    const v1Asset: Record<string, unknown> = { ...assetDto };
    delete v1Asset.canRename;
    const v1Link: Record<string, unknown> = { ...linkDto };
    delete v1Link.canDetach;
    delete v1Link.canMove;
    route(`GET /api/projects/${projectId}/assets`, () => json({ items: [v1Link] }));
    await expect(command('assets', ['assets', 'project', projectId])).resolves.toMatchObject({
      items: [{ asset: { id: assetId } }],
    });
    route(`GET /api/assets/${assetId}`, () => json({ ...v1Asset, linkedProjectIds: [] }));
    await expect(command('assets', ['assets', 'show', assetId])).resolves.toMatchObject({
      id: assetId,
    });
    // The V2 contract is versioned: an unknown field is a contract violation, not stripped.
    route(`GET /api/assets/${assetId}`, () => json({ ...assetDto, futureField: true }));
    await expect(command('assets', ['assets', 'show', assetId])).rejects.toBeInstanceOf(Error);
  });

  it('maps every asset contract refusal to a clear localised message', async () => {
    const expected = [
      'ASSET_TASK_LINKED',
      'ASSET_PROJECT_CONFLICT',
      'ASSET_ASSOCIATION_CONFLICT',
      'ASSET_UNLINK_RETIRED',
      'ASSETS_CONFIRMATION_REQUIRED',
      'LIFECYCLE_STALE',
    ];
    expect([...ASSET_CONTRACT_ERROR_CODES]).toEqual(expected);
    for (const code of expected) {
      route(`DELETE /api/project-assets/${linkId}`, () => errorResponse(code));
      const failure = await command('assets', ['assets', 'detach', linkId]).catch(
        (error: CliError) => error,
      );
      expect(failure).toBeInstanceOf(CliError);
      expect((failure as CliError).message).toMatch(new RegExp(`^${code}: \\w`));
      expect((failure as CliError).exitCode).toBe(6);
      // The server message is never echoed.
      expect((failure as CliError).message).not.toContain('secret');
    }
  });
});

describe('tasks delete lifecycle', () => {
  it('keeps the existing confirmation and body-less delete for an empty inventory', async () => {
    route(`GET /api/tasks/${taskId}/deletion-preview`, () => json(emptyTaskPreview()));
    route(`DELETE /api/tasks/${taskId}`, () => json(null, 204));
    await command('tasks', ['tasks', 'delete', taskId]);
    expect(confirmSpy).toHaveBeenCalledOnce();
    expect(calls.at(-1)).toMatchObject({ path: `/api/tasks/${taskId}`, method: 'DELETE' });
    expect(calls.at(-1)?.body).toBeUndefined();
  });

  it('fails on a non-TTY without --yes after previewing and never deletes', async () => {
    io.isTTY = false;
    route(`GET /api/tasks/${taskId}/deletion-preview`, () => json(emptyTaskPreview()));
    route(`DELETE /api/tasks/${taskId}`, () => json(null, 204));
    await expect(command('tasks', ['tasks', 'delete', taskId])).rejects.toThrow(
      'Confirmation requires a terminal',
    );
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it('refuses to choose a destructive branch and lists every full asset name', async () => {
    const many = Array.from({ length: 250 }, (_, index) => ({
      id: uuid(1000 + index),
      name: `Quarterly report ${index} ${'x'.repeat(120)}.pdf`,
      kind: 'file' as const,
    }));
    route(`GET /api/tasks/${taskId}/deletion-preview`, () => json({ fingerprint, assets: many }));
    const failure = await command('tasks', ['tasks', 'delete', taskId]).catch(
      (error: CliError) => error,
    );
    expect(failure).toBeInstanceOf(CliError);
    for (const asset of many) expect((failure as CliError).message).toContain(asset.name);
    expect((failure as CliError).message).toContain('--assets delete');
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it.each([
    ['delete', 'Delete this task, its notes and these assets'],
    ['leave', 'Delete this task and leave these assets'],
  ] as const)('sends the confirmed %s choice with the fingerprint', async (choice, message) => {
    route(`GET /api/tasks/${taskId}/deletion-preview`, () => json({ fingerprint, assets: [file] }));
    route(`DELETE /api/tasks/${taskId}`, () => json(null, 204));
    await command('tasks', ['tasks', 'delete', taskId, '--assets', choice]);
    expect(calls.at(-1)?.body).toEqual({ assets: choice, fingerprint });
    expect(String(errSpy.mock.calls.at(-1)?.[0])).toContain(file.name);
    expect(String(confirmSpy.mock.calls.at(-1)?.[0])).toContain(message);
  });

  it('sends the choice without a prompt with --yes and aborts on cancellation', async () => {
    route(`GET /api/tasks/${taskId}/deletion-preview`, () => json({ fingerprint, assets: [file] }));
    route(`DELETE /api/tasks/${taskId}`, () => json(null, 204));
    confirmSpy.mockResolvedValueOnce(false);
    await expect(
      command('tasks', ['tasks', 'delete', taskId, '--assets', 'leave']),
    ).rejects.toThrow('Cancelled');
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await command('tasks', ['tasks', 'delete', taskId, '--assets', 'leave', '--yes']);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(calls.at(-1)?.body).toEqual({ assets: 'leave', fingerprint });
  });

  it('rejects an invalid local choice without any request', async () => {
    await expect(command('tasks', ['tasks', 'delete', taskId, '--assets', 'keep'])).rejects.toThrow(
      'Expected --assets delete|leave.',
    );
    expect(calls).toEqual([]);
  });

  it('reports a read-scope token refusal and sends no second request', async () => {
    route(`GET /api/tasks/${taskId}/deletion-preview`, () => json({ fingerprint, assets: [file] }));
    route(`DELETE /api/tasks/${taskId}`, () => errorResponse('INSUFFICIENT_SCOPE', 403));
    const failure = await command('tasks', [
      'tasks',
      'delete',
      taskId,
      '--assets',
      'delete',
      '--yes',
    ]).catch((error: CliError) => error);
    expect((failure as CliError).message).toBe('INSUFFICIENT_SCOPE: A write token is required.');
    expect((failure as CliError).exitCode).toBe(4);
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(1);
  });

  it('does not follow up with a mutation when the preview is refused', async () => {
    for (const [code, status] of [
      ['NOT_FOUND', 404],
      ['FORBIDDEN', 403],
      ['ASSET_ASSOCIATION_CONFLICT', 409],
    ] as const) {
      calls = [];
      route(`GET /api/tasks/${taskId}/deletion-preview`, () => errorResponse(code, status));
      route(`DELETE /api/tasks/${taskId}`, () => json(null, 204));
      await expect(
        command('tasks', ['tasks', 'delete', taskId, '--assets', 'delete']),
      ).rejects.toBeInstanceOf(CliError);
      expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    }
  });
});

describe('tasks move lifecycle', () => {
  it('moves an asset-free task without a fingerprint or prompt', async () => {
    route(`GET /api/tasks/${taskId}/move-preview`, () => json(emptyTaskPreview()));
    route(`POST /api/tasks/${taskId}/move`, () => json({ id: taskId }));
    await command('tasks', ['tasks', 'move', taskId, '--project', destination]);
    expect(calls.map((call) => call.method)).toEqual(['GET', 'POST']);
    expect(calls.at(-1)?.body).toEqual({ projectId: destination });
    expect(io.confirm).not.toHaveBeenCalled();
  });

  it('lists every asset, warns about inherited permissions and confirms before moving', async () => {
    io.isTTY = false;
    route(`GET /api/tasks/${taskId}/move-preview`, () =>
      json({ fingerprint, assets: [file, { ...file, id: uuid(6), name: 'other.png' }] }),
    );
    route(`POST /api/tasks/${taskId}/move`, () => json({ id: taskId }));
    await expect(
      command('tasks', ['tasks', 'move', taskId, '--project', destination]),
    ).rejects.toThrow('Confirmation requires a terminal');
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    const printed = errSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(printed).toContain(destination);
    expect(printed).toContain('inherit its permissions');
    expect(printed).toContain(file.name);
    expect(printed).toContain('other.png');
    io.isTTY = true;
    await command('tasks', ['tasks', 'move', taskId, '--project', destination]);
    expect(calls.at(-1)?.body).toEqual({ projectId: destination, fingerprint });
  });

  it('sends the fingerprint with --yes and aborts on cancellation', async () => {
    route(`GET /api/tasks/${taskId}/move-preview`, () => json({ fingerprint, assets: [file] }));
    route(`POST /api/tasks/${taskId}/move`, () => json({ id: taskId }));
    confirmSpy.mockResolvedValueOnce(false);
    await expect(
      command('tasks', ['tasks', 'move', taskId, '--project', destination]),
    ).rejects.toThrow('Cancelled');
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await command('tasks', ['tasks', 'move', taskId, '--project', destination, '--yes']);
    expect(calls.at(-1)?.body).toEqual({ projectId: destination, fingerprint });
  });

  it('rejects an invalid destination and hidden previews without moving', async () => {
    await expect(command('tasks', ['tasks', 'move', taskId, '--project', 'bad'])).rejects.toThrow();
    expect(calls).toEqual([]);
    route(`GET /api/tasks/${taskId}/move-preview`, () => errorResponse('FORBIDDEN', 403));
    await expect(
      command('tasks', ['tasks', 'move', taskId, '--project', destination, '--yes']),
    ).rejects.toThrow('FORBIDDEN');
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });
});

describe('projects delete lifecycle', () => {
  const free = [file, { ...file, id: uuid(7), name: 'notes.md' }];
  const taskLinked = [{ ...file, id: uuid(8), name: 'attached.png' }];

  it('keeps the existing confirmation and body-less delete for an empty inventory', async () => {
    route(`GET /api/projects/${projectId}/deletion-preview`, () => json(emptyProjectPreview()));
    route(`DELETE /api/projects/${projectId}`, () => json(null, 204));
    await command('projects', ['projects', 'delete', projectId, '--yes']);
    expect(calls.at(-1)?.method).toBe('DELETE');
    expect(calls.at(-1)?.body).toBeUndefined();
  });

  it('lists both groups and every name instead of choosing a branch', async () => {
    route(`GET /api/projects/${projectId}/deletion-preview`, () =>
      json({ fingerprint, freeAssets: free, taskLinkedAssets: taskLinked }),
    );
    const failure = await command('projects', ['projects', 'delete', projectId]).catch(
      (error: CliError) => error,
    );
    const message = (failure as CliError).message;
    for (const asset of [...free, ...taskLinked]) expect(message).toContain(asset.name);
    expect(message).toContain('Free assets');
    expect(message).toContain('Task-linked assets');
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it('lists every uncapped free and task-linked name in the usage error', async () => {
    const many = Array.from({ length: 250 }, (_, index) => ({
      id: uuid(2000 + index),
      name: `Free asset ${index} ${'y'.repeat(100)}.bin`,
      kind: 'link' as const,
    }));
    route(`GET /api/projects/${projectId}/deletion-preview`, () =>
      json({ fingerprint, freeAssets: many, taskLinkedAssets: taskLinked }),
    );
    const failure = await command('projects', ['projects', 'delete', projectId]).catch(
      (error: CliError) => error,
    );
    for (const asset of [...many, ...taskLinked])
      expect((failure as CliError).message).toContain(asset.name);
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it('rejects inconsistent flags before any request', async () => {
    const cases = [
      ['--assets', 'move'],
      ['--assets', 'delete', '--project', destination],
      ['--assets', 'reassign'],
      ['--assets', 'reassign', '--project', 'bad'],
      ['--assets', 'reassign', '--project', projectId],
      ['--transfer', assetId],
      [
        '--assets',
        'reassign',
        '--project',
        destination,
        '--transfer',
        assetId,
        '--transfer',
        assetId,
      ],
    ];
    for (const flags of cases) {
      await expect(
        command('projects', ['projects', 'delete', projectId, ...flags]),
      ).rejects.toThrow();
      expect(calls).toEqual([]);
    }
  });

  it('deletes all assets only with the explicit choice and fingerprint', async () => {
    route(`GET /api/projects/${projectId}/deletion-preview`, () =>
      json({ fingerprint, freeAssets: free, taskLinkedAssets: taskLinked }),
    );
    route(`DELETE /api/projects/${projectId}`, () => json(null, 204));
    await command('projects', ['projects', 'delete', projectId, '--assets', 'delete']);
    expect(calls.at(-1)?.body).toEqual({ assets: 'delete', fingerprint });
    const printed = errSpy.mock.calls.map((call) => String(call[0])).join('\n');
    for (const asset of [...free, ...taskLinked]) expect(printed).toContain(asset.name);
    expect(confirmSpy).toHaveBeenCalledOnce();
  });

  it('reassigns the free assets by default and warns about unselected task-linked assets', async () => {
    route(`GET /api/projects/${projectId}/deletion-preview`, () =>
      json({ fingerprint, freeAssets: free, taskLinkedAssets: taskLinked }),
    );
    route(`DELETE /api/projects/${projectId}`, () => json(null, 204));
    await command('projects', [
      'projects',
      'delete',
      projectId,
      '--assets',
      'reassign',
      '--project',
      destination,
    ]);
    expect(calls.at(-1)?.body).toEqual({
      assets: 'reassign',
      fingerprint,
      projectId: destination,
      transferAssetIds: free.map((asset) => asset.id),
    });
    const printed = errSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(printed).toContain(`Destination project: ${destination}`);
    expect(printed).toContain('Transferring 2 asset(s); deleting 1 asset(s)');
    expect(printed).toContain('unselected are deleted');
    expect(printed).toContain('[transfer]');
    expect(printed).toContain('[delete]');
  });

  it('replaces the default selection with the exact --transfer ids', async () => {
    route(`GET /api/projects/${projectId}/deletion-preview`, () =>
      json({ fingerprint, freeAssets: free, taskLinkedAssets: taskLinked }),
    );
    route(`DELETE /api/projects/${projectId}`, () => json(null, 204));
    await command('projects', [
      'projects',
      'delete',
      projectId,
      '--assets',
      'reassign',
      '--project',
      destination,
      '--transfer',
      taskLinked[0]!.id,
    ]);
    expect(calls.at(-1)?.body).toEqual({
      assets: 'reassign',
      fingerprint,
      projectId: destination,
      transferAssetIds: [taskLinked[0]!.id],
    });
  });

  it('refuses transfers outside the previewed inventory without any mutation', async () => {
    route(`GET /api/projects/${projectId}/deletion-preview`, () =>
      json({ fingerprint, freeAssets: free, taskLinkedAssets: taskLinked }),
    );
    route(`DELETE /api/projects/${projectId}`, () => json(null, 204));
    await expect(
      command('projects', [
        'projects',
        'delete',
        projectId,
        '--assets',
        'reassign',
        '--project',
        destination,
        '--transfer',
        uuid(999),
      ]),
    ).rejects.toThrow('is not in the assets of this project');
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it.each([
    ['with --yes, non-TTY', ['--yes'], false],
    ['without --yes, non-TTY', [], false],
    ['without --yes, TTY', [], true],
  ] as const)(
    'rejects an explicit transfer outside an empty inventory %s before any mutation',
    async (_label, extra, tty) => {
      io.isTTY = tty;
      route(`GET /api/projects/${projectId}/deletion-preview`, () => json(emptyProjectPreview()));
      route(`DELETE /api/projects/${projectId}`, () => json(null, 204));
      const failure = await command('projects', [
        'projects',
        'delete',
        projectId,
        '--assets',
        'reassign',
        '--project',
        destination,
        '--transfer',
        uuid(999),
        ...extra,
      ]).catch((error: CliError) => error);
      expect(failure).toBeInstanceOf(CliError);
      expect((failure as CliError).message).toBe(
        `Asset ${uuid(999)} is not in the assets of this project.`,
      );
      expect((failure as CliError).exitCode).toBe(2);
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(calls.map((call) => call.method)).toEqual(['GET']);
      expect(calls[0]?.path).toBe(`/api/projects/${projectId}/deletion-preview`);
    },
  );

  it('reports USAGE_ERROR in --json and never deletes for a foreign transfer on an empty inventory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'prismage-asset-lifecycle-json-'));
    const outLines: string[] = [];
    const errLines: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url).replace(profile.url, '').split('?')[0]!;
      calls.push({
        path,
        method: init?.method ?? 'GET',
        ...(init?.body === undefined ? {} : { body: JSON.parse(String(init.body)) }),
        headers: init?.headers as Record<string, string>,
      });
      if (path === '/api/cli/version') return json({ version: CLI_VERSION });
      return json(emptyProjectPreview());
    });
    try {
      const code = await run(
        [
          'projects',
          'delete',
          projectId,
          '--assets',
          'reassign',
          '--project',
          destination,
          '--transfer',
          uuid(999),
          '--yes',
          '--json',
        ],
        {
          out: (text) => outLines.push(text),
          err: (text) => errLines.push(text),
          stdin: async () => '',
          secret: async () => '',
          confirm: confirmSpy,
          choose: async () => 'cancel' as const,
          isTTY: false,
          sleep: async () => {},
          openBrowser: async () => {},
        },
        {
          path: join(directory, 'absent.json'),
          env: { PRISMAGE_URL: profile.url, PRISMAGE_TOKEN: token },
          fetcher,
        },
      );
      expect(code).toBe(2);
      expect(outLines).toEqual([]);
      expect(JSON.parse(errLines.at(-1)!)).toEqual({
        error: {
          code: 'USAGE_ERROR',
          message: `Asset ${uuid(999)} is not in the assets of this project.`,
        },
      });
      expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
      expect(confirmSpy).not.toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps the safe empty-inventory flow when no explicit transfer is given', async () => {
    route(`GET /api/projects/${projectId}/deletion-preview`, () => json(emptyProjectPreview()));
    route(`DELETE /api/projects/${projectId}`, () => json(null, 204));
    await command('projects', [
      'projects',
      'delete',
      projectId,
      '--assets',
      'reassign',
      '--project',
      destination,
      '--yes',
    ]);
    expect(calls.map((call) => call.method)).toEqual(['GET', 'DELETE']);
    expect(calls.at(-1)?.body).toBeUndefined();
  });

  it('never retries after a stale confirmation and keeps JSON output pure', async () => {
    route(`GET /api/projects/${projectId}/deletion-preview`, () =>
      json({ fingerprint, freeAssets: free, taskLinkedAssets: taskLinked }),
    );
    route(`DELETE /api/projects/${projectId}`, () => errorResponse('LIFECYCLE_STALE'));
    await expect(
      command('projects', ['projects', 'delete', projectId, '--assets', 'delete', '--json']),
    ).rejects.toThrow('LIFECYCLE_STALE');
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(1);
    expect(out).toEqual([]);
  });
});

describe('correction2 safety and parity', () => {
  const evil = 'visible\u001b[2J\u001b[H\rspoof\n- harmless [transfer]';

  /** Runs the real dispatcher with the shared mock routes and a private synthetic profile. */
  async function runCli(argv: string[], isTTY = false) {
    const directory = await mkdtemp(join(tmpdir(), 'prismage-correction2-'));
    const outLines: string[] = [];
    const errLines: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url).replace(profile.url, '').split('?')[0]!;
      calls.push({
        path,
        method: init?.method ?? 'GET',
        ...(init?.body === undefined ? {} : { body: JSON.parse(String(init.body)) }),
        headers: init?.headers as Record<string, string>,
      });
      if (path === '/api/cli/version') return json({ version: CLI_VERSION });
      const handler = routes.get(`${init?.method ?? 'GET'} ${path}`);
      return handler ? handler() : json({});
    });
    try {
      const code = await run(
        argv,
        {
          out: (text) => outLines.push(text),
          err: (text) => errLines.push(text),
          stdin: async () => '',
          secret: async () => '',
          confirm: confirmSpy,
          choose: async () => 'cancel' as const,
          isTTY,
          sleep: async () => {},
          openBrowser: async () => {},
        },
        {
          path: join(directory, 'absent.json'),
          env: { PRISMAGE_URL: profile.url, PRISMAGE_TOKEN: token },
          fetcher,
        },
      );
      return { code, out: outLines, err: errLines };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  const business = () => calls.filter((call) => call.path !== '/api/cli/version');
  const mutations = () =>
    business().filter((call) => call.method !== 'GET' && call.method !== 'HEAD');
  // The assertion is precisely that no control character reaches the output.
  // eslint-disable-next-line no-control-regex
  const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

  it.each([
    ['tasks', 'delete'],
    ['tasks', 'move'],
    ['projects', 'delete'],
  ] as const)(
    'renders a hostile asset name safely before the %s %s confirmation',
    async (group, action) => {
      confirmSpy.mockResolvedValue(false);
      const preview =
        group === 'tasks'
          ? { fingerprint, assets: [{ ...file, name: evil }] }
          : { fingerprint, freeAssets: [{ ...file, name: evil }], taskLinkedAssets: [] };
      const suffix = action === 'move' ? 'move-preview' : 'deletion-preview';
      route(`GET /api/${group}/${group === 'tasks' ? taskId : projectId}/${suffix}`, () =>
        json(preview),
      );
      if (group === 'tasks' && action === 'move')
        route(`POST /api/tasks/${taskId}/move`, () => json({ id: taskId }));
      if (group === 'tasks' && action === 'delete')
        route(`DELETE /api/tasks/${taskId}`, () => json(null, 204));
      if (group === 'projects') route(`DELETE /api/projects/${projectId}`, () => json(null, 204));
      const argv =
        group === 'tasks'
          ? action === 'delete'
            ? ['tasks', 'delete', taskId, '--assets', 'leave']
            : ['tasks', 'move', taskId, '--project', destination]
          : ['projects', 'delete', projectId, '--assets', 'reassign', '--project', destination];
      const result = await runCli(argv, true);
      expect(result.code).not.toBe(0);
      expect(mutations()).toEqual([]);
      const printed = [
        result.err.join('\n'),
        ...confirmSpy.mock.calls.map((call) => String(call[0])),
      ].join('\n');
      expect(printed).not.toMatch(controls);
      expect(printed).not.toContain('\u001b');
      expect(printed).toContain(displayName(evil));
      expect(printed).toContain(assetId);
      // The name's own line break cannot start a forged entry line.
      expect(printed).not.toMatch(/^\s*- harmless/m);
    },
  );

  it('rejects a hostile inventory name in JSON usage errors without terminal escapes', async () => {
    const many = Array.from({ length: 275 }, (_, index) => ({
      id: uuid(3000 + index),
      name: `${index}-Résumé <&> " ' \\ ${'x'.repeat(180)}.pdf`,
      kind: 'file' as const,
    }));
    many[0] = { ...many[0]!, name: evil };
    many[1] = { ...many[1]!, name: 'c1 \u0085 \u009b control' };
    route(`GET /api/projects/${projectId}/deletion-preview`, () =>
      json({ fingerprint, freeAssets: many.slice(0, 140), taskLinkedAssets: many.slice(140) }),
    );
    const result = await runCli(['projects', 'delete', projectId, '--json']);
    expect(result.code).toBe(2);
    expect(result.out).toEqual([]);
    expect(mutations()).toEqual([]);
    const envelope = JSON.parse(result.err.join('\n')).error;
    expect(envelope.code).toBe('USAGE_ERROR');
    expect(envelope.message).not.toMatch(controls);
    for (const asset of many) expect(envelope.message).toContain(displayName(asset.name));
    expect(envelope.message).toContain('Free assets (140)');
    expect(envelope.message).toContain('Task-linked assets (135)');
  });

  it('keeps the codec lossless for quotes, backslashes, Unicode and controls', () => {
    for (const name of [
      'plain report.pdf',
      'Résumé αβγ 中文 🚀.pdf',
      'quote " and apostrophe \'',
      'backslash \\ and \\u001b text',
      '\u001b[2J\u0007 bell',
      'c1 \u009b \u0085',
      'tab\there\nvcr\rlf',
    ])
      expect(restoreDisplayName(displayName(name))).toBe(name);
    expect(displayName('quote "x"')).toBe('quote "x"');
    expect(displayName('back\\slash')).toBe('back\\\\slash');
    expect(displayName('\u000a')).toBe('\\u000a');
  });

  it('adds the destination permission warning to project reassignment in every mode', async () => {
    const preview = {
      fingerprint,
      freeAssets: [file],
      taskLinkedAssets: [{ ...file, id: uuid(7), name: 'Linked' }],
    };
    route(`GET /api/projects/${projectId}/deletion-preview`, () => json(preview));
    route(`DELETE /api/projects/${projectId}`, () => json(null, 204));
    confirmSpy.mockResolvedValue(false);
    const interactive = await runCli(
      ['projects', 'delete', projectId, '--assets', 'reassign', '--project', destination],
      true,
    );
    const before = [
      interactive.err.join('\n'),
      ...confirmSpy.mock.calls.map((call) => String(call[0])),
    ].join('\n');
    expect(before).toMatch(/inherit/i);
    expect(before).toMatch(/permission/i);
    expect(before).toMatch(/override/i);
    expect(mutations()).toEqual([]);
    const forced = await runCli([
      'projects',
      'delete',
      projectId,
      '--assets',
      'reassign',
      '--project',
      destination,
      '--yes',
    ]);
    expect(forced.code).toBe(0);
    expect(forced.err.join('\n')).toMatch(/inherit[^\n]*permission/i);
    expect(forced.err.join('\n')).toMatch(/override/i);
    expect(forced.err.join('\n')).toContain(`Destination project: ${destination}`);
    expect(forced.err.join('\n')).toContain('unselected are deleted');
    expect(mutations().at(-1)?.body).toMatchObject({
      assets: 'reassign',
      projectId: destination,
    });
  });

  it.each(['nested', 'root'] as const)(
    'rejects an unknown %s field in the URL attach response',
    async (where) => {
      route(`GET /api/tasks/${taskId}`, () => json(taskDto()));
      route(`POST /api/projects/${projectId}/assets`, () => {
        const response: Record<string, unknown> = structuredClone(linkDto);
        if (where === 'nested')
          (response.asset as Record<string, unknown>).unexpected = 'SECRET_VALUE';
        else response.unexpected = 'SECRET_VALUE';
        return json(response);
      });
      const result = await runCli([
        'tasks',
        'attach',
        taskId,
        'https://example.test/doc',
        '--name',
        'Docs',
        '--json',
      ]);
      expect(result.code).toBe(1);
      expect(result.out).toEqual([]);
      expect(result.err.join('\n')).toContain('INVALID_RESPONSE');
      expect(result.err.join('\n')).not.toContain('SECRET_VALUE');
      expect(mutations()).toHaveLength(1);
    },
  );
});
