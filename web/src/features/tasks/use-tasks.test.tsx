import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Task } from 'shared';
import { api } from '@/lib/api';
import { useRefreshAssets } from '@/features/assets/use-assets';
import { useProjects } from '@/features/projects/use-projects';
import {
  useCreateTask,
  useDeleteTask,
  useMoveTask,
  useProjectTasks,
  useTaskFilterOptions,
  useTaskParentOptions,
  useUpdateTask,
} from './use-tasks';
vi.mock('@/lib/api', () => ({ api: vi.fn() }));
const projectId = '00000000-0000-4000-8000-000000000001';
const person = {
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Reader',
  email: 'reader@example.com',
  avatarUrl: null,
};
const task: Task = {
  id: '00000000-0000-4000-8000-000000000003',
  projectId,
  projectName: 'Project',
  title: 'Task',
  description: null,
  status: 'todo',
  assignee: person,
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
let cache: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: cache }, children);
beforeEach(() => {
  cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  vi.mocked(api).mockResolvedValue({ items: [] });
});
afterEach(() => {
  cleanup();
  cache.clear();
  vi.resetAllMocks();
});

it('serializes all global filters and normalizes whitespace in cache keys', async () => {
  const { result, rerender } = renderHook(
    ({ q }) =>
      useProjectTasks(undefined, 'all', false, {
        q,
        statuses: ['archived', 'todo'],
        assigneeId: 'unassigned',
        projectId,
      }),
    { wrapper, initialProps: { q: '  literal%  ' } },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const path = vi.mocked(api).mock.calls[0]![0] as string;
  const query = new URL(path, 'http://test').searchParams;
  expect(Object.fromEntries(query)).toEqual({
    assignee: 'all',
    q: 'literal%',
    statuses: 'todo,archived',
    assigneeId: 'unassigned',
    projectId,
  });
  rerender({ q: 'literal%' });
  expect(cache.getQueryCache().findAll({ queryKey: ['tasks', 'project'] })).toHaveLength(1);
});

it('always sends the canonical statuses list, To do + Doing + Blocked by default', async () => {
  const hidden = renderHook(() => useProjectTasks(undefined, 'all'), { wrapper });
  await waitFor(() => expect(hidden.result.current.isSuccess).toBe(true));
  expect(api).toHaveBeenCalledWith('/tasks?assignee=all&statuses=todo%2Cdoing%2Cblocked');
  vi.mocked(api).mockClear();
  const shown = renderHook(
    () => useProjectTasks(undefined, 'all', false, { statuses: ['done', 'doing'] }),
    { wrapper },
  );
  await waitFor(() => expect(shown.result.current.isSuccess).toBe(true));
  expect(api).toHaveBeenCalledWith('/tasks?assignee=all&statuses=doing%2Cdone');
  expect(
    vi
      .mocked(api)
      .mock.calls.map(([path]) => String(path))
      .join(),
  ).not.toContain('hideDone');
});

it('shares one cache entry between equivalent status lists', () => {
  renderHook(
    () => [
      useProjectTasks(undefined, 'all', false, {}),
      useProjectTasks(undefined, 'all', false, { statuses: ['doing', 'todo', 'blocked'] }),
      useProjectTasks(undefined, 'all', false, { statuses: ['todo', 'doing', 'blocked', 'todo'] }),
    ],
    { wrapper },
  );
  expect(cache.getQueryCache().findAll({ queryKey: ['tasks', 'project'] })).toHaveLength(1);
});

it('sends project scope and taskProjectId without replacing the root', async () => {
  const child = '00000000-0000-4000-8000-000000000004';
  const { result } = renderHook(
    () => useProjectTasks(projectId, 'me', true, { taskProjectId: child, q: '  ' }),
    { wrapper },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(api).toHaveBeenCalledWith(
    `/projects/${projectId}/tasks?assignee=me&includeChildren=true&statuses=todo%2Cdoing%2Cblocked&taskProjectId=${child}`,
  );
});

it('keeps complete filter-options under the task invalidation family', async () => {
  vi.mocked(api).mockResolvedValue({
    projects: [{ id: projectId, name: 'Root' }],
    assignees: [person],
  });
  const { result } = renderHook(() => useTaskFilterOptions({ projectId, includeChildren: true }), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(api).toHaveBeenCalledWith(
    `/tasks/filter-options?projectId=${projectId}&includeChildren=true`,
  );
  expect(cache.getQueryCache().findAll({ queryKey: ['tasks', 'filter-options'] })).toHaveLength(1);
});

it('keys parent options by task and project scope and never reuses another scope', async () => {
  const otherProject = '00000000-0000-4000-8000-000000000009';
  vi.mocked(api).mockImplementation(async (path) => {
    const scope = new URL(path, 'http://test').searchParams.get('projectId');
    return {
      items: [
        {
          id: scope === otherProject ? task.id : '00000000-0000-4000-8000-00000000000a',
          title: scope === otherProject ? 'Other project candidate' : 'Own project candidate',
          projectName: scope === otherProject ? 'Other' : 'Project',
        },
      ],
    };
  });
  const { result, rerender } = renderHook(
    ({ scope }) => useTaskParentOptions(task.id, true, scope),
    { wrapper, initialProps: { scope: projectId } },
  );
  await waitFor(() => expect(result.current.data?.items[0]?.title).toBe('Own project candidate'));
  expect(api).toHaveBeenCalledWith(
    `/tasks/parent-options?taskId=${task.id}&projectId=${projectId}`,
  );
  rerender({ scope: otherProject });
  // The previous project's rows are not offered while the scoped request is in flight.
  expect(result.current.data).toBeUndefined();
  await waitFor(() => expect(result.current.data?.items[0]?.title).toBe('Other project candidate'));
  expect(api).toHaveBeenLastCalledWith(
    `/tasks/parent-options?taskId=${task.id}&projectId=${otherProject}`,
  );
  expect(cache.getQueryCache().findAll({ queryKey: ['tasks', 'parent-options'] })).toHaveLength(2);
});
it('keeps parent options lazy and sends only the scopes that are known', async () => {
  const disabled = renderHook(() => useTaskParentOptions(task.id, false, projectId), { wrapper });
  expect(disabled.result.current.fetchStatus).toBe('idle');
  expect(api).not.toHaveBeenCalled();
  const unscoped = renderHook(() => useTaskParentOptions(), { wrapper });
  await waitFor(() => expect(unscoped.result.current.isSuccess).toBe(true));
  expect(api).toHaveBeenCalledWith('/tasks/parent-options');
});
it('optimistically reorders only the exact filtered list key', async () => {
  const second = { ...task, id: '00000000-0000-4000-8000-000000000005' };
  const done = { ...task, id: '00000000-0000-4000-8000-000000000006', status: 'done' as const };
  let finish!: (value: unknown) => void;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (options?.method === 'PUT')
      return new Promise((resolve) => {
        finish = resolve;
      });
    return {
      items: String(path).endsWith('statuses=todo%2Cdoing%2Cblocked')
        ? [task, second]
        : [task, done, second],
    };
  });
  const { result } = renderHook(
    () => ({
      filtered: useProjectTasks(projectId, 'all', false),
      unfiltered: useProjectTasks(projectId, 'all', false, { statuses: ['todo', 'doing', 'done'] }),
      move: useMoveTask(projectId, 'all', false),
    }),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.filtered.isSuccess && result.current.unfiltered.isSuccess).toBe(true),
  );
  act(() => result.current.move.mutate({ id: second.id, beforeId: task.id }));
  await waitFor(() =>
    expect(result.current.filtered.data?.items.map((item) => item.id)).toEqual([
      second.id,
      task.id,
    ]),
  );
  expect(result.current.unfiltered.data?.items.map((item) => item.id)).toEqual([
    task.id,
    done.id,
    second.id,
  ]);
  await act(async () => {
    finish(undefined);
  });
});

it('optimistically moves a task last within its own due date, not last of the list', async () => {
  const dated = (n: number, dueDate: string) => ({
    ...task,
    id: `00000000-0000-4000-8000-00000000001${n}`,
    dueDate,
  });
  const [a, b, c] = [dated(1, '2030-01-01'), dated(2, '2030-01-01'), dated(3, '2030-01-02')];
  vi.mocked(api).mockImplementation(async (_path, options) =>
    options?.method === 'PUT' ? new Promise(() => {}) : { items: [a, b, c, task] },
  );
  const { result } = renderHook(
    () => ({ list: useProjectTasks(projectId, 'all', false), move: useMoveTask(projectId, 'all') }),
    { wrapper },
  );
  await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
  act(() => result.current.move.mutate({ id: a.id, beforeId: null }));
  await waitFor(() =>
    expect(result.current.list.data?.items.map((item) => item.id)).toEqual([
      b.id,
      a.id,
      c.id,
      task.id,
    ]),
  );
  // Alone in its day, it stays where it is (checked once the PUT, sent after the update, is out).
  act(() => result.current.move.mutate({ id: c.id, beforeId: null }));
  await waitFor(() => expect(api).toHaveBeenCalledWith(`/tasks/${c.id}/rank`, expect.anything()));
  expect(result.current.list.data?.items.map((item) => item.id)).toEqual([
    b.id,
    a.id,
    c.id,
    task.id,
  ]);
});

it.each(['create', 'update', 'delete'] as const)(
  '%s refreshes dashboard, detail counts, filter-options and suggestions',
  async (kind) => {
    vi.mocked(api).mockResolvedValue(task);
    const invalidate = vi.spyOn(cache, 'invalidateQueries');
    const { result } = renderHook(
      () => ({
        create: useCreateTask(projectId),
        update: useUpdateTask(projectId),
        delete: useDeleteTask(),
      }),
      { wrapper },
    );
    await act(async () => {
      if (kind === 'create') await result.current.create.mutateAsync({ title: 'Task' });
      if (kind === 'update')
        await result.current.update.mutateAsync({ id: task.id, status: 'done' });
      if (kind === 'delete') await result.current.delete.mutateAsync(task.id);
    });
    const families = invalidate.mock.calls.map(([options]) => options?.queryKey?.[0]);
    for (const family of ['tasks', 'projects', 'project', 'suggestions'])
      expect(families).toContain(family);
  },
);

it('deletes by id without a body and sends a validated lifecycle choice as the body', async () => {
  vi.mocked(api).mockResolvedValue(undefined);
  const { result } = renderHook(useDeleteTask, { wrapper });
  const fingerprint = `v1:${'a'.repeat(64)}`;
  await act(async () => {
    await result.current.mutateAsync(task.id);
    await result.current.mutateAsync({ id: task.id, choice: { assets: 'leave', fingerprint } });
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    [`/tasks/${task.id}`, { method: 'DELETE' }],
    [
      `/tasks/${task.id}`,
      { method: 'DELETE', body: JSON.stringify({ assets: 'leave', fingerprint }) },
    ],
  ]);
  vi.mocked(api).mockClear();
  await act(async () => {
    await expect(
      result.current.mutateAsync({
        id: task.id,
        choice: { assets: 'delete', fingerprint: 'stale' },
      }),
    ).rejects.toThrow();
  });
  expect(api).not.toHaveBeenCalled();
});

it('asset refresh invalidates the shared tag vocabulary', () => {
  const invalidate = vi.spyOn(cache, 'invalidateQueries');
  const { result } = renderHook(useRefreshAssets, { wrapper });
  act(() => result.current());
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['suggestions'] });
});

it('serializes dashboard eligibility without imposing an active status', async () => {
  const { result } = renderHook(() => useProjects({ hasOpenTasks: true }), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(api).toHaveBeenCalledWith('/projects?hasOpenTasks=true');
});
