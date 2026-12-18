import { useQuery } from '@tanstack/react-query';
import { notificationSchema } from 'shared';
import { api } from '@/lib/api';

/**
 * One notification by ID, independent of the latest-50 page and of read state.
 * The route is authorized server-side; loading it never marks it read.
 * A cached copy is never trusted for long: a detail that needs the API is revalidated, so a
 * revoked event cannot keep showing its copied actor, project or title.
 */
export function useNotification(id: string | null, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['notifications', 'item', id],
    enabled: id !== null && (options.enabled ?? true),
    staleTime: 0,
    queryFn: async () => notificationSchema.parse(await api(`/notifications/${id}`)),
  });
}
