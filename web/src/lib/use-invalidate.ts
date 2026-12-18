import { useQueryClient, type QueryKey } from '@tanstack/react-query';

/** Invalidates every query under each key prefix, without waiting for the refetches. */
export function useInvalidate() {
  const cache = useQueryClient();
  return (...keys: QueryKey[]) => {
    for (const queryKey of keys) void cache.invalidateQueries({ queryKey });
  };
}
