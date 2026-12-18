import { TASK_STATUSES, type TaskFilterOptions, type TaskStatus } from 'shared';
import type { TaskFilters as ApiTaskFilters } from './use-tasks';

/**
 * Task list filters. `statuses` is the checked status list, `undefined` at the default
 * (`DEFAULT_TASK_STATUSES`). A legacy `?status=` or `?hideDone=` in the URL is ignored.
 */
export type TaskFilters = ApiTaskFilters & { assignee: 'me' | 'all' };

export const DEFAULT_TASK_STATUSES: TaskStatus[] = ['todo', 'doing', 'blocked'];

const isStatus = (value: string): value is TaskStatus =>
  (TASK_STATUSES as readonly string[]).includes(value);

/** Known statuses, deduplicated, in `TASK_STATUSES` order. */
const sortStatuses = (values: Iterable<string>) => {
  const wanted = new Set(values);
  return TASK_STATUSES.filter((status) => wanted.has(status));
};
const isDefaultStatuses = (list: TaskStatus[]) =>
  list.length === DEFAULT_TASK_STATUSES.length &&
  list.every((status, index) => status === DEFAULT_TASK_STATUSES[index]);

/** The checked statuses, never empty: the default when none is set. */
export const resolveStatuses = (statuses?: TaskStatus[]) =>
  statuses?.length ? sortStatuses(statuses) : DEFAULT_TASK_STATUSES;

/** Canonical `statuses` URL value: `null` at the default. */
export const statusesParam = (statuses?: TaskStatus[]) => {
  const list = resolveStatuses(statuses);
  return isDefaultStatuses(list) ? null : list.join(',');
};

/** Tolerant like `readTags`: unknown values are dropped, an empty result is "not set". */
const readListedStatuses = (value: string | null) =>
  sortStatuses((value?.split(',') ?? []).map((part) => part.trim()).filter(isStatus));

function readStatuses(params: URLSearchParams): TaskStatus[] | undefined {
  let list = readListedStatuses(params.get('statuses'));
  // Legacy link: the old Show done switch.
  if (!list.length && params.get('showDone') === 'true') list = ['todo', 'doing', 'done'];
  return list.length && !isDefaultStatuses(list) ? list : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (value: string | null) => (value && UUID.test(value) ? value : undefined);
const FILTER_PARAMS = [
  'q',
  'statuses',
  // Legacy parameters: dropped from the URL; only `showDone=true` is still read.
  'status',
  'hideDone',
  'showDone',
  'project',
  'taskProject',
  'assignee',
  'assigneeId',
  'tags',
];

const MAX_TAGS = 20;

/** Tag filter: comma-separated, normalized like the API does, tolerant of junk. */
const readTags = (value: string | null) =>
  value
    ? [
        ...new Set(
          value
            .split(',')
            .map((tag) => tag.trim().toLowerCase())
            .filter(Boolean),
        ),
      ].slice(0, MAX_TAGS)
    : [];

/** Normalize URL input without treating any filter as an authorization boundary. */
export function readTaskFilters(
  params: URLSearchParams,
  projectId?: string,
  includeChildren = false,
): TaskFilters {
  const assignee = params.get('assignee') === 'all' ? 'all' : 'me';
  const assigneeId = params.get('assigneeId');
  return {
    assignee,
    assigneeId:
      assignee === 'all'
        ? assigneeId === 'unassigned'
          ? assigneeId
          : uuid(assigneeId)
        : undefined,
    q: params.get('q')?.trim().slice(0, 100) || undefined,
    statuses: readStatuses(params),
    projectId: projectId ? undefined : uuid(params.get('project')),
    taskProjectId: projectId && includeChildren ? uuid(params.get('taskProject')) : undefined,
    tags: readTags(params.get('tags')),
  };
}

/** Keep unrelated navigation state, including an independently opened task. */
export function changeTaskFilters(params: URLSearchParams, patch: Record<string, string | null>) {
  const next = new URLSearchParams(params);
  // Migrate a legacy `showDone=true` link before the legacy parameters are dropped.
  if (!readListedStatuses(params.get('statuses')).length && params.get('showDone') === 'true')
    next.set('statuses', 'todo,doing,done');
  for (const [key, value] of Object.entries(patch)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  for (const key of ['status', 'hideDone', 'showDone']) next.delete(key);
  return next;
}

export function clearTaskFilters(params: URLSearchParams) {
  const next = new URLSearchParams(params);
  for (const key of FILTER_PARAMS) next.delete(key);
  next.set('assignee', 'all');
  return next;
}

export function hasTaskFilters(filters: TaskFilters) {
  return Object.entries(filters).some(([key, value]) =>
    key === 'assignee'
      ? value !== 'all'
      : key === 'tags'
        ? Array.isArray(value) && value.length > 0
        : value !== undefined,
  );
}

export type PanelChip = {
  kind: 'project' | 'assignee' | 'tag';
  /** A name, a tag, or `…` while the name is still loading. */
  value: string;
  /** Assignee chips that are not a name. */
  special?: 'me' | 'unassigned';
};

/** One chip per Filters panel value: Project, Assignee, then tags in URL order. */
export function panelChips(filters: TaskFilters, options?: TaskFilterOptions): PanelChip[] {
  const chips: PanelChip[] = [];
  const projectId = filters.taskProjectId ?? filters.projectId;
  if (projectId)
    chips.push({
      kind: 'project',
      value: options?.projects.find((project) => project.id === projectId)?.name ?? '…',
    });
  if (filters.assigneeId === 'unassigned')
    chips.push({ kind: 'assignee', value: '', special: 'unassigned' });
  else if (filters.assigneeId) {
    const user = options?.assignees.find((person) => person.id === filters.assigneeId);
    chips.push({ kind: 'assignee', value: user ? (user.name ?? user.email) : '…' });
  } else if (filters.assignee === 'me') chips.push({ kind: 'assignee', value: '', special: 'me' });
  for (const tag of filters.tags ?? []) chips.push({ kind: 'tag', value: tag });
  return chips;
}

/** Canonical `tags` URL value: comma-separated, deduplicated, in insertion order. */
export function toggleTagValue(selected: string[], tag: string, add: boolean) {
  const next = selected.filter((value) => value !== tag);
  if (add) next.push(tag);
  return next.length ? next.join(',') : null;
}
