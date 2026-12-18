import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { notificationsSchema, unreadCountSchema } from 'shared';
import { api } from '@/lib/api';

export function useNotifications(filters: { unread?: boolean } = {}) {
  return useQuery({
    // Unfiltered key stays ['notifications'] (bell); both lists share the invalidation prefix.
    queryKey: filters.unread ? ['notifications', 'unread'] : ['notifications'],
    queryFn: async () =>
      notificationsSchema.parse(
        await api(filters.unread ? '/notifications?unread=true' : '/notifications'),
      ),
    refetchInterval: 60_000,
  });
}

export function useMarkNotificationRead() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      unreadCountSchema.parse(await api(`/notifications/${id}/read`, { method: 'POST' })),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['notifications'] });
      void cache.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}

/** Removes one own notification; the target task, note or project is never touched. */
export function useDeleteNotification() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      unreadCountSchema.parse(await api(`/notifications/${id}`, { method: 'DELETE' })),
    onSuccess: (_data, id) => {
      cache.removeQueries({ queryKey: ['notifications', 'item', id] });
      void cache.invalidateQueries({ queryKey: ['notifications'] });
    },
  });
}

export function useMarkAllNotificationsRead() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      unreadCountSchema.parse(await api('/notifications/read-all', { method: 'POST' })),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['notifications'] });
      void cache.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
}
