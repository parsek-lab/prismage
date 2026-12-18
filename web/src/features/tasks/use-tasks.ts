import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  taskAssigneesSchema,
  taskDeleteSchema,
  taskFilterOptionsSchema,
  taskParentOptionsSchema,
  projectAssetsV2Schema,
  taskSchema,
  taskScheduleSchema,
  taskSubscribersSchema,
  tasksSchema,
  type CreateTaskInput,
  type TaskDelete,
  type Tasks,
  type TaskStatus,
  type UpdateTaskInput,
} from 'shared';
import { api } from '@/lib/api';
import { useInvalidate } from '@/lib/use-invalidate';
import { resolveStatuses } from './task-filter-state';

export type TaskFilters = {
  q?: string;
  /** Checked statuses; the default (To do + Doing + Blocked) when empty or undefined. */
  statuses?: TaskStatus[];
  assigneeId?: string;
  // Global project selector; project tabs use taskProjectId within their root/child scope.
  projectId?: string;
  taskProjectId?: string;
  /** Match any of these tags. */
  tags?: string[];
};
export type TaskFilterScope = { projectId?: string; includeChildren?: boolean };

function normalizedFilters(filters: TaskFilters) {
  return {
    q: filters.q?.trim() || undefined,
    statuses: resolveStatuses(filters.statuses),
    assigneeId: filters.assigneeId,
    projectId: filters.projectId,
    taskProjectId: filters.taskProjectId,
    tags: filters.tags?.length ? [...filters.tags].sort() : undefined,
  };
}

const projectTasksKey = (
  projectId: string | undefined,
  assignee: 'me' | 'all',
  includeChildren = false,
  filters: TaskFilters = {},
) =>
  ['tasks', 'project', projectId, assignee, includeChildren, normalizedFilters(filters)] as const;

export function useProjectTasks(
  projectId: string | undefined,
  assignee: 'me' | 'all',
  includeChildren = false,
  filters: TaskFilters = {},
) {
  const normalized = normalizedFilters(filters);
  const search = new URLSearchParams({ assignee });
  if (projectId && includeChildren) search.set('includeChildren', 'true');
  if (normalized.q) search.set('q', normalized.q);
  search.set('statuses', normalized.statuses.join(','));
  if (normalized.assigneeId) search.set('assigneeId', normalized.assigneeId);
  if (normalized.tags?.length) search.set('tags', normalized.tags.join(','));
  const selectedProject = projectId ? normalized.taskProjectId : normalized.projectId;
  if (selectedProject) search.set(projectId ? 'taskProjectId' : 'projectId', selectedProject);
  return useQuery({
    queryKey: projectTasksKey(projectId, assignee, includeChildren, filters),
    // A search keeps the previous rows on screen until the next response lands.
    placeholderData: keepPreviousData,
    queryFn: async () =>
      tasksSchema.parse(
        await api(`${projectId ? `/projects/${projectId}/tasks` : '/tasks'}?${search}`),
      ),
  });
}

/** Complete readable-scope choices, independent of list filters and its 200-row cap. */
export function useTaskFilterOptions(scope: TaskFilterScope = {}) {
  const normalized = {
    projectId: scope.projectId,
    includeChildren: scope.includeChildren === true,
  };
  const search = new URLSearchParams();
  if (normalized.projectId) search.set('projectId', normalized.projectId);
  if (normalized.projectId && normalized.includeChildren) search.set('includeChildren', 'true');
  return useQuery({
    queryKey: ['tasks', 'filter-options', normalized],
    queryFn: async () =>
      taskFilterOptionsSchema.parse(
        await api(`/tasks/filter-options${search.size ? `?${search}` : ''}`),
      ),
  });
}

/** Personal order within a due date (or among undated tasks): shows the move at once in the visible list, then syncs every view. */
export function useMoveTask(
  projectId: string | undefined,
  assignee: 'me' | 'all',
  includeChildren = false,
  filters: TaskFilters = {},
) {
  const cache = useQueryClient();
  const key = projectTasksKey(projectId, assignee, includeChildren, filters);
  return useMutation({
    mutationFn: ({ id, beforeId }: { id: string; beforeId: string | null }) =>
      api(`/tasks/${id}/rank`, { method: 'PUT', body: JSON.stringify({ beforeId }) }),
    onMutate: async ({ id, beforeId }) => {
      await cache.cancelQueries({ queryKey: ['tasks'] });
      const previous = cache.getQueryData<Tasks>(key);
      cache.setQueryData<Tasks>(key, (data) => {
        const moved = data?.items.find((task) => task.id === id);
        if (!data || !moved) return data;
        const rest = data.items.filter((task) => task.id !== id);
        // Last of its due date (the server orders by due date first), not last of the whole list.
        const lastOfDay = rest.findLastIndex((task) => task.dueDate === moved.dueDate);
        const at = beforeId
          ? rest.findIndex((task) => task.id === beforeId)
          : lastOfDay < 0
            ? data.items.indexOf(moved)
            : lastOfDay + 1;
        rest.splice(at < 0 ? rest.length : at, 0, moved);
        return { items: rest };
      });
      return { previous };
    },
    onError: (_error, _input, context) => cache.setQueryData(key, context?.previous),
    onSettled: () => void cache.invalidateQueries({ queryKey: ['tasks'] }),
  });
}

export function useMyTasks(filter: { dueSoon?: boolean } = {}) {
  return useQuery({
    queryKey: ['tasks', 'mine', { dueSoon: filter.dueSoon === true }],
    queryFn: async () =>
      tasksSchema.parse(await api(`/tasks?assignee=me${filter.dueSoon ? '&dueSoon=true' : ''}`)),
  });
}

/** Only active users with explicit project access appear in the picker. */
export function useAssigneeDirectory(projectId: string, enabled = true) {
  return useQuery({
    queryKey: ['task-assignees', projectId],
    enabled,
    queryFn: async () =>
      taskAssigneesSchema.parse(await api(`/projects/${projectId}/tasks/assignees`)),
  });
}

export function useTask(id: string | null) {
  return useQuery({
    queryKey: ['tasks', 'detail', id],
    enabled: !!id,
    queryFn: async () => taskSchema.parse(await api(`/tasks/${id}`)),
  });
}

export function useTaskSubtasks(id: string) {
  return useQuery({
    queryKey: ['tasks', 'subtasks', id],
    queryFn: async () => tasksSchema.parse(await api(`/tasks/${id}/subtasks`)),
  });
}

/** Every readable task except `taskId` and its descendants; loaded only when `enabled`. */
/**
 * Readable candidate parents, optionally narrowed to `projectId`; the task and its descendants are
 * excluded. Loaded only when `enabled`. Both scopes key the cache, so switching never reuses them.
 */
export function useTaskParentOptions(taskId?: string, enabled = true, projectId?: string | null) {
  return useQuery({
    queryKey: ['tasks', 'parent-options', taskId ?? null, projectId ?? null],
    enabled,
    queryFn: async () => {
      const search = new URLSearchParams();
      if (taskId) search.set('taskId', taskId);
      if (projectId) search.set('projectId', projectId);
      return taskParentOptionsSchema.parse(
        await api(`/tasks/parent-options${search.size ? `?${search}` : ''}`),
      );
    },
  });
}

export function useTaskSubscribers(id: string) {
  return useQuery({
    queryKey: ['task-subscribers', id],
    queryFn: async () => taskSubscribersSchema.parse(await api(`/tasks/${id}/subscribers`)),
  });
}

export function useTaskSubscription(id: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, subscribe }: { userId: string; subscribe: boolean }) =>
      api(`/tasks/${id}/subscribers/${userId}`, { method: subscribe ? 'PUT' : 'DELETE' }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['task-subscribers', id] });
    },
  });
}

export function useTaskAssets(id: string) {
  return useQuery({
    queryKey: ['task-assets', id],
    queryFn: async () => projectAssetsV2Schema.parse(await api(`/tasks/${id}/assets`)),
  });
}

export function useCreateTask(projectId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (input: CreateTaskInput) =>
      taskSchema.parse(
        await api(`/projects/${projectId}/tasks`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      ),
    onSuccess: () =>
      invalidate(
        ['tasks'],
        ['projects'],
        ['project', projectId],
        ['suggestions'],
        ['notifications'],
      ),
  });
}

export function useUpdateTask(projectId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, ...input }: UpdateTaskInput & { id: string }) =>
      taskSchema.parse(await api(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(input) })),
    onSuccess: () =>
      invalidate(
        ['tasks'],
        ['project', projectId],
        ['projects'],
        ['suggestions'],
        ['project-assets'],
        ['notes'],
        ['task-subscribers'],
        ['notifications'],
      ),
  });
}

/**
 * Deletes a task: an id alone sends no body (a task without assets); `choice` carries the
 * confirmed assets decision and the previewed fingerprint.
 */
export function useDeleteTask() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (input: string | { id: string; choice?: TaskDelete }) => {
      const { id, choice } = typeof input === 'string' ? { id: input, choice: undefined } : input;
      return api(`/tasks/${id}`, {
        method: 'DELETE',
        ...(choice && { body: JSON.stringify(taskDeleteSchema.parse(choice)) }),
      });
    },
    onSuccess: () =>
      invalidate(
        ['tasks'],
        ['projects'],
        ['project'],
        ['suggestions'],
        ['notifications'],
        ['notes'],
        ['project-assets'],
        ['assets'],
      ),
  });
}

/** Derived planning figures (effort, critical path, latest start); refetched with every task write. */
export function useTaskSchedule(id: string) {
  return useQuery({
    queryKey: ['tasks', 'schedule', id],
    queryFn: async () => taskScheduleSchema.parse(await api(`/tasks/${id}/schedule`)),
  });
}
