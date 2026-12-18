import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UPLOAD_SETTINGS, type ProjectAsset, type Task } from 'shared';
vi.mock('@vercel/blob/client', () => ({ put: vi.fn(async () => ({})) }));
import { put } from '@vercel/blob/client';
import { Client, parse, type IO } from '../context';
import { tasks } from './tasks';
import { notes } from './notes';

const id = '00000000-0000-4000-8000-000000000001';
const projectId = '00000000-0000-4000-8000-000000000002';
const linkId = '00000000-0000-4000-8000-000000000003';
const assetId = '00000000-0000-4000-8000-000000000004';
const person = { id, name: 'Writer', email: 'writer@example.com', avatarUrl: null };
const task: Task = {
  id,
  projectId,
  projectName: 'Project',
  title: 'Release',
  description: null,
  status: 'todo',
  assignee: null,
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 1, ownIgnored: false },
  tags: [],
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite: true,
  teamOverride: false,
  teams: [],
  createdBy: person,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const link: ProjectAsset = {
  id: linkId,
  projectId,
  projectName: 'Project',
  createdBy: id,
  createdAt: task.createdAt,
  tags: [],
  canUnlink: false,
  canRemove: true,
  taskOwned: true,
  task: { id, title: task.title },
  teamOverride: false,
  teams: [],
  asset: {
    id: assetId,
    kind: 'file',
    status: 'ready',
    name: 'report.pdf',
    blobPathname: `assets/${assetId}/report.pdf`,
    url: null,
    contentType: 'application/pdf',
    sizeBytes: 4,
    uploader: person,
    createdAt: task.createdAt,
    canDelete: true,
  },
};
const io: IO = {
  out: vi.fn(),
  err: vi.fn(),
  stdin: async () => '',
  secret: async () => '',
  confirm: async () => true,
  choose: async () => 'cancel' as const,
  isTTY: false,
  sleep: async () => {},
  openBrowser: async () => {},
};
const response = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
const fetcher = vi.fn<typeof fetch>(async (url) => {
  const path = String(url);
  if (path.endsWith(`/tasks/${id}/subtasks`)) return response({ items: [task] });
  if (path.endsWith(`/tasks/${id}`)) return response(task);
  if (path.endsWith('/auth/me'))
    return response({
      id,
      name: person.name,
      email: person.email,
      avatarUrl: null,
      isAdmin: false,
      locale: 'en',
      theme: 'system',
    });
  if (path.endsWith('/settings/upload')) return response(DEFAULT_UPLOAD_SETTINGS);
  if (path.endsWith('/pathname')) return response({ pathname: link.asset.blobPathname });
  if (path.endsWith('/upload-token')) return response({ clientToken: 'scoped-token' });
  if (path.endsWith('/complete')) return response(link);
  // `tasks attach <url>` parses the strict project-asset response like every asset consumer.
  if (path.endsWith('/assets')) return response(link);
  return response({});
});
async function run(argv: string[]) {
  const client = new Client(
    { url: 'https://example.test', token: `pmg_${'a'.repeat(43)}` },
    parse(argv),
    io,
    fetcher,
  );
  return (argv[0] === 'tasks' ? tasks : notes)(client, client.args);
}
afterEach(() => {
  vi.clearAllMocks();
});

describe('task attachment commands', () => {
  it('adds a link owned by the task', async () => {
    await run(['tasks', 'attach', id, 'https://example.com/docs', '--name', 'Docs']);
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://example.test/api/projects/${projectId}/assets`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          kind: 'link',
          name: 'Docs',
          url: 'https://example.com/docs',
          taskId: id,
        }),
      }),
    );
  });
  it('requires exactly one valid attachment source before any request', async () => {
    for (const argv of [
      ['tasks', 'attach', id],
      ['tasks', 'attach', id, 'https://example.com/docs', '--file', 'report.pdf'],
      ['tasks', 'attach', id, 'not-a-url', '--name', 'Docs'],
      ['tasks', 'attach', id, 'https://example.com/docs'],
      ['tasks', 'attach', id, '--file', 'report.pdf', '--name', 'unused'],
      ['tasks', 'attach', id, '--link', linkId],
      ['tasks', 'detach', id, linkId],
    ])
      await expect(run(argv)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('explains the retired project-asset attachment flag without sending requests', async () => {
    await expect(run(['tasks', 'attach', id, '--link', linkId])).rejects.toThrow(
      'tasks attach --link is no longer supported',
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([
    ['pdf', 'application/pdf', 4, false],
    ['jpg', 'image/jpeg', 4, false],
    ['md', 'text/markdown', 4, false],
    ['mp4', 'video/mp4', 40 * 1024 * 1024, true],
  ] as const)(
    'uploads %s with task ownership and the expected MIME/multipart policy',
    async (extension, contentType, bytes, multipart) => {
      const directory = await mkdtemp(join(tmpdir(), 'prismage-task14-cli-'));
      try {
        const path = join(directory, `report.${extension}`);
        await writeFile(path, 'file');
        await truncate(path, bytes);
        const result = await run(['tasks', 'attach', id, '--file', path]);
        expect(result).toMatchObject({ taskOwned: true, task: { id } });
        expect(
          fetcher.mock.calls.map(([url]) => String(url).replace('https://example.test/api', '')),
        ).toEqual([
          `/tasks/${id}`,
          '/settings/upload',
          `/projects/${projectId}/assets/pathname`,
          '/assets/upload-token',
          `/assets/${assetId}/complete`,
        ]);
        expect(put).toHaveBeenCalledOnce();
        expect(put).toHaveBeenCalledWith(
          link.asset.blobPathname,
          expect.objectContaining({ size: bytes, type: contentType }),
          expect.objectContaining({ contentType, multipart, access: 'private' }),
        );
        const tokenRequest = JSON.parse(String(fetcher.mock.calls[3]?.[1]?.body));
        expect(tokenRequest.payload.multipart).toBe(multipart);
        expect(JSON.parse(tokenRequest.payload.clientPayload)).toEqual({
          projectId,
          name: `report.${extension}`,
          taskId: id,
        });
        expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
          projectId,
          taskId: id,
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});

describe('task subscriptions and list', () => {
  it('subscribes self through whoami and supports an explicit user', async () => {
    await run(['tasks', 'subscribe', id]);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      'https://example.test/api/auth/me',
      `https://example.test/api/tasks/${id}/subscribers/${id}`,
    ]);
    expect(fetcher.mock.calls.at(-1)?.[1]?.method).toBe('PUT');
    fetcher.mockClear();
    await run(['tasks', 'unsubscribe', id, '--user', linkId]);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://example.test/api/tasks/${id}/subscribers/${linkId}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
  it('rejects multiple users, invalid ids and removed visibility flags before sending requests', async () => {
    for (const argv of [
      ['tasks', 'subscribe', id, '--user', 'bad'],
      ['tasks', 'subscribe', id, '--user', linkId, '--user', projectId],
      ['tasks', 'create', projectId, '--title', 'Private', '--visibility', 'private'],
      ['tasks', 'update', id, '--visibility', 'team'],
    ])
      await expect(run(argv)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('lists all by default and applies --mine globally and within a project', async () => {
    await run(['tasks', 'list']);
    expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe(
      'https://example.test/api/tasks?assignee=all',
    );
    await run(['tasks', 'list', '--mine']);
    expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe(
      'https://example.test/api/tasks?assignee=me',
    );
    await run(['tasks', 'list', '--project', projectId, '--mine']);
    expect(String(fetcher.mock.calls.at(-1)?.[0])).toBe(
      `https://example.test/api/projects/${projectId}/tasks?assignee=me`,
    );
  });
});

describe('task notes and editing', () => {
  it('discovers the parent project for notes create --task', async () => {
    await run(['notes', 'create', '--task', id, '--body', 'Discussion']);
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      `https://example.test/api/tasks/${id}`,
      expect.objectContaining({ method: 'GET' }),
    );
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://example.test/api/projects/${projectId}/notes`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ body: 'Discussion', taskId: id }),
      }),
    );
  });
  it('supports an explicit project and rejects invalid task/body inputs before lookup', async () => {
    await run(['notes', 'create', projectId, '--task', id, '--body', 'Discussion']);
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockClear();
    await expect(
      run(['notes', 'create', '--task', 'invalid', '--body', 'Discussion']),
    ).rejects.toThrow();
    await expect(run(['notes', 'create', '--task', id])).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('shows and updates all task fields with the existing null clearing syntax', async () => {
    await run(['tasks', 'show', id]);
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://example.test/api/tasks/${id}`,
      expect.objectContaining({ method: 'GET' }),
    );
    await run([
      'tasks',
      'update',
      id,
      '--title',
      'Edited',
      '--description',
      '## Markdown',
      '--status',
      'doing',
      '--assignee',
      'none',
      '--due',
      '2026-12-01',
    ]);
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
      title: 'Edited',
      description: '## Markdown',
      status: 'doing',
      assigneeId: null,
      dueDate: '2026-12-01',
    });
  });
});

describe('blocked status', () => {
  it('sends the blocked status on create and update', async () => {
    await run(['tasks', 'create', projectId, '--title', 'Blocked work', '--status', 'blocked']);
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
      title: 'Blocked work',
      status: 'blocked',
    });
    await run(['tasks', 'update', id, '--status', 'blocked']);
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
      status: 'blocked',
    });
  });
  it('accepts a blocked task in the strict task schema for attach and notes create', async () => {
    const blocked = { ...task, status: 'blocked' as const };
    fetcher.mockImplementationOnce(async () => response(blocked));
    await run(['tasks', 'attach', id, 'https://example.com/docs', '--name', 'Docs']);
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://example.test/api/projects/${projectId}/assets`,
      expect.objectContaining({ method: 'POST' }),
    );
    fetcher.mockImplementationOnce(async () => response(blocked));
    await run(['notes', 'create', '--task', id, '--body', 'Blocked note']);
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://example.test/api/projects/${projectId}/notes`,
      expect.objectContaining({ method: 'POST' }),
    );
  });
});

describe('task duration and schedule', () => {
  it('converts --duration hours to minutes, clears with none and rejects bad values', async () => {
    await run(['tasks', 'update', id, '--duration', '1.5']);
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
      durationMinutes: 90,
    });
    await run(['tasks', 'create', projectId, '--title', 'T', '--duration', 'none']);
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
      title: 'T',
      durationMinutes: null,
    });
    fetcher.mockClear();
    await expect(run(['tasks', 'update', id, '--duration', 'abc'])).rejects.toThrow();
    await expect(run(['tasks', 'update', id, '--duration', '0'])).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('reads the schedule of a task', async () => {
    await run(['tasks', 'schedule', id]);
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://example.test/api/tasks/${id}/schedule`,
      expect.objectContaining({ method: 'GET' }),
    );
  });
});

describe('task parents and subtasks', () => {
  it('sends parentId on create and clears it with --parent none', async () => {
    await run(['tasks', 'create', projectId, '--title', 'Review', '--parent', id]);
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://example.test/api/projects/${projectId}/tasks`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ title: 'Review', parentId: id }),
      }),
    );
    await run(['tasks', 'update', id, '--parent', 'none']);
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://example.test/api/tasks/${id}`,
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ parentId: null }) }),
    );
  });
  it('rejects an invalid parent before any request', async () => {
    await expect(run(['tasks', 'update', id, '--parent', 'not-a-uuid'])).rejects.toThrow();
    await expect(
      run(['tasks', 'create', projectId, '--title', 'X', '--parent', 'nope']),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('requires --status done for --complete-subtasks and sends the flag otherwise', async () => {
    await expect(run(['tasks', 'update', id, '--complete-subtasks'])).rejects.toThrow();
    await expect(
      run(['tasks', 'update', id, '--status', 'doing', '--complete-subtasks']),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    await run(['tasks', 'update', id, '--status', 'done', '--complete-subtasks']);
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
      status: 'done',
      completeSubtasks: true,
    });
  });
  it('requires --status archived for --archive-subtasks and sends the flag otherwise', async () => {
    await expect(run(['tasks', 'update', id, '--archive-subtasks'])).rejects.toThrow();
    await expect(
      run(['tasks', 'update', id, '--status', 'done', '--archive-subtasks']),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    await run(['tasks', 'update', id, '--status', 'archived', '--archive-subtasks']);
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
      status: 'archived',
      archiveSubtasks: true,
    });
  });
  it('sends the archived status on create and restores with the status flag', async () => {
    await run(['tasks', 'create', projectId, '--title', 'Ship', '--status', 'archived']);
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
      title: 'Ship',
      status: 'archived',
    });
    await run(['tasks', 'update', id, '--status', 'todo']);
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({ status: 'todo' });
  });
  it('explains the archived error codes with the 409 exit code', async () => {
    for (const [code, hint] of [
      ['TASK_ARCHIVED', '--status todo'],
      ['PARENT_ARCHIVED', 'parent task is archived'],
      ['SUBTASKS_ARCHIVE_REQUIRED', '--archive-subtasks'],
    ] as const) {
      fetcher.mockImplementationOnce(
        async () => new Response(JSON.stringify({ error: { code } }), { status: 409 }),
      );
      const caught = await run(['tasks', 'update', id, '--status', 'archived']).catch(
        (error: unknown) => error,
      );
      expect(caught).toMatchObject({ exitCode: 6 });
      expect(String(caught)).toContain(hint);
    }
  });
  it('rejects the parent flags on unrelated actions before any request', async () => {
    for (const argv of [
      ['tasks', 'show', id, '--parent', linkId],
      ['tasks', 'move', id, '--project', projectId, '--parent', linkId],
      ['tasks', 'delete', id, '--complete-subtasks'],
      ['tasks', 'subtasks', id, '--parent', linkId],
    ])
      await expect(run(argv)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('lists the direct subtasks of a task', async () => {
    await run(['tasks', 'subtasks', id]);
    expect(fetcher).toHaveBeenLastCalledWith(
      `https://example.test/api/tasks/${id}/subtasks`,
      expect.objectContaining({ method: 'GET' }),
    );
  });
  it('reports SUBTASKS_OPEN with the fixed message and the 409 exit code', async () => {
    fetcher.mockImplementationOnce(
      async () =>
        new Response(JSON.stringify({ error: { code: 'SUBTASKS_OPEN' } }), { status: 409 }),
    );
    const error = await run(['tasks', 'update', id, '--status', 'done']).catch((e: unknown) => e);
    expect(error).toMatchObject({ exitCode: 6 });
    expect(String(error)).toContain('--complete-subtasks');
  });
  it('parses the parent field in attach and notes DTOs', async () => {
    const linked = { ...task, parent: { id: projectId, title: 'Parent', projectName: 'Other' } };
    fetcher.mockImplementationOnce(async () => response(linked));
    await run(['tasks', 'attach', id, 'https://example.com/docs', '--name', 'Docs']);
    fetcher.mockImplementationOnce(async () => response(linked));
    await run(['notes', 'create', '--task', id, '--body', 'Discussion']);
  });
});
