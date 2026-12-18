import { describe, expect, it, vi } from 'vitest';
import { CliError } from '../config';
import { Client, parse, type IO } from '../context';
import { notes } from './notes';
import { properties } from './properties';
import { tasks } from './tasks';

const projectId = '00000000-0000-4000-8000-0000000000aa';
const noteId = '00000000-0000-4000-8000-0000000000b1';
const taskId = '00000000-0000-4000-8000-0000000000b2';
const profile = { url: 'https://example.test', token: `pmg_${'a'.repeat(43)}` };

function io(): IO {
  return {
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
}

function client(argv: string[]) {
  const fetcher = vi.fn<typeof fetch>(async (url) =>
    String(url).includes('-preview')
      ? new Response(JSON.stringify({ fingerprint: `v1:${'a'.repeat(64)}`, assets: [] }), {
          status: 200,
        })
      : new Response(JSON.stringify({ items: [] }), { status: 200 }),
  );
  return { fetcher, client: new Client(profile, parse(argv), io(), fetcher) };
}

async function run(command: string, argv: string[]) {
  const harness = client(argv);
  const fn = command === 'notes' ? notes : tasks;
  await fn(harness.client, harness.client.args);
  // Lifecycle commands preview first, so the mutation is the last request.
  const call = harness.fetcher.mock.calls.at(-1);
  if (!call) throw new Error('No API request was made');
  const [url, init] = call;
  return {
    path: String(url).replace(profile.url, ''),
    method: init?.method,
    body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
  };
}

describe('notes commands', () => {
  it('lists, creates, updates and deletes notes', async () => {
    expect(await run('notes', ['notes', 'list', projectId])).toEqual({
      path: `/api/projects/${projectId}/notes`,
      method: 'GET',
      body: undefined,
    });
    expect(await run('notes', ['notes', 'create', projectId, '--body', 'Hello'])).toEqual({
      path: `/api/projects/${projectId}/notes`,
      method: 'POST',
      body: { body: 'Hello' },
    });
    expect(await run('notes', ['notes', 'update', noteId, '--body', 'Edited'])).toMatchObject({
      path: `/api/notes/${noteId}`,
      method: 'PATCH',
      body: { body: 'Edited' },
    });
    expect(await run('notes', ['notes', 'delete', noteId, '--yes'])).toMatchObject({
      path: `/api/notes/${noteId}`,
      method: 'DELETE',
    });
  });

  it('sets and clears an item team override', async () => {
    expect(
      await run('notes', ['notes', 'update', noteId, '--teams', `${projectId}:read`]),
    ).toMatchObject({ body: { teams: [{ teamId: projectId, level: 'read' }] } });
    expect(await run('notes', ['notes', 'update', noteId, '--inherit-teams'])).toMatchObject({
      body: { teams: null },
    });
    await expect(
      run('notes', ['notes', 'update', noteId, '--teams', projectId, '--inherit-teams']),
    ).rejects.toBeInstanceOf(CliError);
  });

  it('rejects the removed visibility flag and an empty update', async () => {
    await expect(
      run('notes', ['notes', 'create', projectId, '--body', 'x', '--visibility', 'private']),
    ).rejects.toBeInstanceOf(CliError);
    await expect(run('notes', ['notes', 'update', noteId])).rejects.toBeInstanceOf(CliError);
  });
});

describe('tasks commands', () => {
  it('lists my tasks, filters due soon and accepts a project filter', async () => {
    expect(await run('tasks', ['tasks', 'list'])).toMatchObject({
      path: '/api/tasks?assignee=all',
      method: 'GET',
    });
    expect(await run('tasks', ['tasks', 'list', '--due-soon'])).toMatchObject({
      path: '/api/tasks?assignee=all&dueSoon=true',
    });
    expect(await run('tasks', ['tasks', 'list', '--project', projectId])).toMatchObject({
      path: `/api/projects/${projectId}/tasks`,
    });
  });

  it('lists archived tasks only, includes them or rejects invalid combinations', async () => {
    expect(await run('tasks', ['tasks', 'list', '--archived'])).toMatchObject({
      path: '/api/tasks?assignee=all&status=archived',
    });
    expect(await run('tasks', ['tasks', 'list', '--mine', '--include-archived'])).toMatchObject({
      path: '/api/tasks?assignee=me&includeArchived=true',
    });
    expect(
      await run('tasks', ['tasks', 'list', '--project', projectId, '--include-archived']),
    ).toMatchObject({ path: `/api/projects/${projectId}/tasks?includeArchived=true` });
    expect(
      await run('tasks', ['tasks', 'list', '--project', projectId, '--mine', '--archived']),
    ).toMatchObject({ path: `/api/projects/${projectId}/tasks?assignee=me&status=archived` });
    for (const argv of [
      ['tasks', 'list', '--archived', '--include-archived'],
      ['tasks', 'list', '--due-soon', '--archived'],
      ['tasks', 'list', '--due-soon', '--include-archived'],
    ])
      await expect(run('tasks', argv)).rejects.toBeInstanceOf(CliError);
  });

  it('creates and updates tasks, mapping none to null', async () => {
    expect(
      await run('tasks', [
        'tasks',
        'create',
        projectId,
        '--title',
        'Ship',
        '--status',
        'doing',
        '--due',
        '2026-02-01',
      ]),
    ).toEqual({
      path: `/api/projects/${projectId}/tasks`,
      method: 'POST',
      body: { title: 'Ship', status: 'doing', dueDate: '2026-02-01' },
    });
    expect(
      await run('tasks', ['tasks', 'update', taskId, '--assignee', 'none', '--due', 'none']),
    ).toMatchObject({
      path: `/api/tasks/${taskId}`,
      method: 'PATCH',
      body: { assigneeId: null, dueDate: null },
    });
  });
});

describe('move commands', () => {
  it.each([
    ['notes', noteId],
    ['tasks', taskId],
  ])('%s move posts the destination project', async (name, id) => {
    await expect(run(name, [name, 'move', id, '--project', projectId])).resolves.toEqual({
      path: `/api/${name}/${id}/move`,
      method: 'POST',
      body: { projectId },
    });
  });
  it('requires a destination', async () => {
    await expect(run('notes', ['notes', 'move', noteId])).rejects.toThrow();
  });
  const moveProperty = (extra: string[], response: Response) => {
    const fetcher = vi.fn<typeof fetch>(async () => response);
    const api = new Client(
      profile,
      parse(['properties', 'move', noteId, '--project', projectId, ...extra]),
      io(),
      fetcher,
    );
    return { fetcher, result: properties(api, api.args) };
  };
  it('says how to confirm a repeated property key', async () => {
    const { result } = moveProperty(
      [],
      new Response(JSON.stringify({ error: { code: 'CONFLICT' } }), { status: 409 }),
    );
    await expect(result).rejects.toThrow('--allow-duplicate-key');
  });
  it('sends the flag that repeats a property key', async () => {
    const { fetcher, result } = moveProperty(
      ['--allow-duplicate-key'],
      new Response('{}', { status: 200 }),
    );
    await result;
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      projectId,
      allowDuplicateKey: true,
    });
  });
});
