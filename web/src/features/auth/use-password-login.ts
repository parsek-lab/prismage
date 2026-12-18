import { useQuery } from '@tanstack/react-query';
import { authConfigSchema } from 'shared';

export function usePasswordLoginEnabled() {
  const config = useQuery({
    queryKey: ['auth-config'],
    queryFn: async () => {
      // Plain fetch: api() would clear the whole cache on a 401.
      const response = await fetch('/api/auth/config', { credentials: 'same-origin' });
      if (!response.ok) throw new Error('config');
      return authConfigSchema.parse(await response.json());
    },
  });
  return config.data?.passwordLogin === true;
}
