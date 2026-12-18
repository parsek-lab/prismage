import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  propertiesSchema,
  propertySchema,
  suggestionsSchema,
  tagFilterOptionsSchema,
  type CreatePropertyInput,
  type Property,
  type UpdatePropertyInput,
} from 'shared';
import { api } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';

export type PropertyFilters = {
  key?: string;
  tag?: string;
  q?: string;
  includeChildren?: boolean;
};

export function propertyListPath(projectId: string, filters: PropertyFilters): string {
  const params = new URLSearchParams();
  if (filters.key) params.set('key', filters.key);
  if (filters.tag) params.set('tag', filters.tag);
  if (filters.q) params.set('q', filters.q);
  if (filters.includeChildren) params.set('includeChildren', 'true');
  const search = params.toString();
  return `/projects/${projectId}/properties${search ? `?${search}` : ''}`;
}

/** Project whose items bound the tag vocabulary; none means every readable project. */
export type TagScope = { projectId?: string | undefined; includeChildren?: boolean };

export function suggestionPath(kind: 'keys' | 'tags', q: string, scope: TagScope = {}): string {
  const search = new URLSearchParams();
  if (q.trim()) search.set('q', q.trim());
  // Only the tag vocabulary is project-scoped; keys stay global.
  if (kind === 'tags' && scope.projectId) {
    search.set('projectId', scope.projectId);
    if (scope.includeChildren) search.set('includeChildren', 'true');
  }
  const suffix = search.toString();
  return `/suggestions/${kind}${suffix ? `?${suffix}` : ''}`;
}

export function useProperties(projectId: string, filters: PropertyFilters = {}) {
  return useQuery({
    queryKey: ['properties', projectId, filters],
    // A search keeps the previous rows on screen until the next response lands.
    placeholderData: keepPreviousData,
    queryFn: async () => propertiesSchema.parse(await api(propertyListPath(projectId, filters))),
  });
}

export function usePropertyFilterOptions(projectId: string, includeChildren: boolean) {
  return useQuery({
    queryKey: ['properties', projectId, 'filter-options', includeChildren],
    queryFn: async () =>
      tagFilterOptionsSchema.parse(
        await api(
          `/projects/${projectId}/properties/filter-options${includeChildren ? '?includeChildren=true' : ''}`,
        ),
      ),
  });
}

function sameScope(a: readonly unknown[], b: readonly unknown[]) {
  return a[1] === b[1] && a[3] === b[3] && a[4] === b[4];
}

/** Suggestion lists are debounced, keep the previous items, and only run while their popover is open. */
export function useSuggestions(
  kind: 'keys' | 'tags',
  q: string,
  { enabled = true, ...scope }: { enabled?: boolean } & TagScope = {},
) {
  const debounced = useDebouncedValue(q);
  const queryKey = [
    'suggestions',
    kind,
    debounced,
    scope.projectId ?? null,
    !!scope.includeChildren,
  ] as const;
  return useQuery({
    queryKey,
    enabled,
    // Only a new search term keeps the old items; another project's tags are never shown.
    placeholderData: (previous, previousQuery) =>
      previousQuery && sameScope(previousQuery.queryKey, queryKey) ? previous : undefined,
    queryFn: async () => suggestionsSchema.parse(await api(suggestionPath(kind, debounced, scope))),
  });
}

function invalidate(cache: ReturnType<typeof useQueryClient>, projectId: string) {
  void cache.invalidateQueries({ queryKey: ['properties', projectId] });
  void cache.invalidateQueries({ queryKey: ['suggestions'] });
}

export function useCreateProperty(projectId: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreatePropertyInput) =>
      propertySchema.parse(
        await api(propertyListPath(projectId, {}), {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      ),
    onSuccess: () => invalidate(cache, projectId),
  });
}

export function useUpdateProperty(projectId: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, input }: { id: string; input: UpdatePropertyInput }) =>
      propertySchema.parse(
        await api(`/properties/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
      ),
    onSuccess: () => invalidate(cache, projectId),
  });
}

export function useDeleteProperty(projectId: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (property: Property) =>
      api<void>(`/properties/${property.id}`, { method: 'DELETE' }),
    onSuccess: () => invalidate(cache, projectId),
  });
}
