import {
  keepPreviousData,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  projectDetailSchema,
  projectsSchema,
  type ProjectDetail,
  type ProjectStatus,
  type UpdateProjectInput,
} from 'shared';
import { api } from '@/lib/api';

export type ProjectFilters = {
  hasOpenTasks?: boolean;
  hasTodoTasks?: boolean;
  hasMyTodoTasks?: boolean;
  status?: ProjectStatus;
  q?: string;
};

function projectListPath(filters: ProjectFilters): string {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.q?.trim()) params.set('q', filters.q.trim());
  if (filters.hasOpenTasks) params.set('hasOpenTasks', 'true');
  if (filters.hasTodoTasks) params.set('hasTodoTasks', 'true');
  if (filters.hasMyTodoTasks) params.set('hasMyTodoTasks', 'true');
  const search = params.toString();
  return search ? `/projects?${search}` : '/projects';
}

export function useProjects(filters: ProjectFilters) {
  return useQuery({
    queryKey: ['projects', filters],
    // A search keeps the previous rows on screen until the next response lands.
    placeholderData: keepPreviousData,
    queryFn: async () => projectsSchema.parse(await api(projectListPath(filters))),
  });
}

function projectQueryOptions(id: string) {
  return {
    queryKey: ['project', id],
    queryFn: async () => projectDetailSchema.parse(await api(`/projects/${id}`)),
  };
}

export function useProject(id: string) {
  return useQuery(projectQueryOptions(id));
}

/**
 * Several projects by ID through the same `['project', id]` queries as `useProject`, observed
 * by one component so they outlive the rows that display them.
 */
export function useProjectsById(ids: string[]) {
  return useQueries({ queries: ids.map(projectQueryOptions) });
}

export function useUpdateProject(id: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (input: UpdateProjectInput) =>
      projectDetailSchema.parse(
        await api(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
      ),
    onSuccess: (project: ProjectDetail) => {
      cache.setQueryData(['project', id], project);
      void cache.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}
