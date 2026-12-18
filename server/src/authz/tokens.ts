import type { TokenScope } from 'shared';
import { ApiError } from '../lib/errors';

export function requireTokenScope(scope: TokenScope, method: string, path: string): void {
  if (
    scope === 'read' &&
    !['GET', 'HEAD'].includes(method) &&
    !(method === 'POST' && path === '/api/cli/logout')
  )
    throw new ApiError(403, 'INSUFFICIENT_SCOPE');
}
