import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import {
  noteFilterOptionsSchema,
  noteSchema,
  notesSchema,
  type CreateNoteInput,
  type UpdateNoteInput,
} from 'shared';
import { api } from '@/lib/api';
import { useInvalidate } from '@/lib/use-invalidate';

export type NoteFilters = { q?: string; author?: string; hideTaskItems?: boolean };

/** Filters apply to the project list only; the task list is unfiltered. */
export function useNotes(
  projectId: string,
  taskId?: string,
  includeChildren = false,
  filters: NoteFilters = {},
) {
  const applied = taskId ? {} : filters;
  return useQuery({
    queryKey: ['notes', projectId, taskId ?? null, includeChildren, applied],
    // A search keeps the previous rows on screen until the next response lands.
    placeholderData: keepPreviousData,
    queryFn: async () => {
      if (taskId) return notesSchema.parse(await api(`/tasks/${taskId}/notes`));
      const params = new URLSearchParams();
      if (includeChildren) params.set('includeChildren', 'true');
      if (applied.q) params.set('q', applied.q);
      if (applied.author) params.set('author', applied.author);
      if (applied.hideTaskItems) params.set('hideTaskItems', 'true');
      const search = params.toString();
      return notesSchema.parse(
        await api(`/projects/${projectId}/notes${search ? `?${search}` : ''}`),
      );
    },
  });
}

export function useNoteFilterOptions(
  projectId: string,
  includeChildren: boolean,
  hideTaskItems = false,
) {
  return useQuery({
    queryKey: ['notes', projectId, 'filter-options', includeChildren, hideTaskItems],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (includeChildren) params.set('includeChildren', 'true');
      if (hideTaskItems) params.set('hideTaskItems', 'true');
      const search = params.toString();
      return noteFilterOptionsSchema.parse(
        await api(`/projects/${projectId}/notes/filter-options${search ? `?${search}` : ''}`),
      );
    },
  });
}

export function useNote(projectId: string, id: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['notes', projectId, 'detail', id],
    queryFn: async () => noteSchema.parse(await api(`/notes/${id}`)),
  });
}

export function useCreateNote(projectId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (input: CreateNoteInput) =>
      noteSchema.parse(
        await api(`/projects/${projectId}/notes`, {
          method: 'POST',
          body: JSON.stringify(input),
        }),
      ),
    onSuccess: () => invalidate(['notes', projectId], ['notifications'], ['tasks']),
  });
}

export function useUpdateNote(projectId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, ...input }: UpdateNoteInput & { id: string }) =>
      noteSchema.parse(await api(`/notes/${id}`, { method: 'PATCH', body: JSON.stringify(input) })),
    onSuccess: () => invalidate(['notes', projectId], ['tasks']),
  });
}

export function useDeleteNote(projectId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (id: string) => api(`/notes/${id}`, { method: 'DELETE' }),
    onSuccess: () => invalidate(['notes', projectId], ['notifications'], ['tasks']),
  });
}
