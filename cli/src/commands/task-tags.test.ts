import { describe, expect, it, vi } from 'vitest';
import { Client, parse, type IO } from '../context';
import { tasks } from './tasks';
import { help } from '../run';

const id = '00000000-0000-4000-8000-000000000001';
const io = {} as IO;
function command(argv: string[]) {
  const client = new Client({ url: 'https://example.test', token: 'test' }, parse(argv), io);
  const request = vi.spyOn(client, 'request').mockResolvedValue({});
  return { execute: () => tasks(client, client.args), request };
}

describe('task tag flags', () => {
  it.each(['create', 'update'])(
    'sets normalized tags on %s in a single request',
    async (action) => {
      const { execute, request } = command([
        'tasks',
        action,
        id,
        ...(action === 'create' ? ['--title', 'Tagged task'] : []),
        '--tag',
        ' Agent ',
        '--tag',
        'frontend',
        '--tag',
        'AGENT',
      ]);
      await execute();
      expect(request).toHaveBeenCalledExactlyOnceWith(
        action === 'create' ? `/projects/${id}/tasks` : `/tasks/${id}`,
        action === 'create' ? 'POST' : 'PATCH',
        { ...(action === 'create' ? { title: 'Tagged task' } : {}), tags: ['agent', 'frontend'] },
      );
    },
  );
  it.each(['create', 'update'])('omits tags when no tag flags are given on %s', async (action) => {
    const { execute, request } = command(['tasks', action, id, '--title', 'Keep tags']);
    await execute();
    expect(request.mock.calls[0]?.[2]).not.toHaveProperty('tags');
  });
  it('explicitly clears tags without reading or changing other fields', async () => {
    const { execute, request } = command(['tasks', 'update', id, '--clear-tags']);
    await execute();
    expect(request).toHaveBeenCalledExactlyOnceWith(`/tasks/${id}`, 'PATCH', { tags: [] });
  });
  it.each([
    ['update', '--clear-tags', '--tag', 'agent'],
    ['create', '--title', 'Task', '--clear-tags'],
    ['show', '--tag', 'agent'],
    ['list', '--clear-tags'],
    ['update', '--tag', '  '],
    ['update', '--tag', 'x'.repeat(101)],
    ['update', ...Array.from({ length: 21 }, (_, i) => ['--tag', `tag-${i}`]).flat()],
  ])('rejects invalid or unsupported flags before sending requests: %j', async (...args) => {
    const [action, ...flags] = args;
    const { execute, request } = command([
      'tasks',
      action!,
      ...(action === 'list' ? [] : [id]),
      ...flags,
    ]);
    await expect(execute()).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it('rejects a missing --tag value', () => {
    expect(() => parse(['tasks', 'update', id, '--tag'])).toThrow();
  });
  it('keeps clearing restricted to tasks', () => {
    expect(help).toContain('[--tag <tag>...|--clear-tags]');
    expect(help).toContain('repeat it for every tag to keep');
  });
  it('propagates permission and archived-task failures without retries', async () => {
    const { execute, request } = command(['tasks', 'update', id, '--tag', 'agent']);
    request.mockRejectedValueOnce(new Error('TASK_ARCHIVED'));
    await expect(execute()).rejects.toThrow('TASK_ARCHIVED');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
