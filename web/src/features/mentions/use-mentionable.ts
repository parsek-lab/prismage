import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { publicUserSchema } from 'shared';
import { api } from '@/lib/api';

/** Users the caller shares a team with; the server enforces the restriction. */
export function useMentionable() {
  return useQuery({
    queryKey: ['users', 'mentionable'],
    queryFn: async () =>
      z.strictObject({ items: z.array(publicUserSchema) }).parse(await api('/users/mentionable')),
  });
}
