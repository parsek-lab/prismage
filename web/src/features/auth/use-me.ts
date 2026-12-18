import { useQuery } from '@tanstack/react-query';
import { meSchema, type Me } from 'shared';
import { api, ApiClientError } from '@/lib/api';

export function useMe() {
  return useQuery<Me | null>({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return meSchema.parse(await api('/auth/me'));
      } catch (error) {
        if (error instanceof ApiClientError && error.status === 401) return null;
        throw error;
      }
    },
  });
}
