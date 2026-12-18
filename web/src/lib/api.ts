import { QueryClient } from '@tanstack/react-query';
import {
  apiErrorSchema,
  ASSET_CONTRACT_HEADER,
  IDENTITY_KIND_HEADER,
  type ApiErrorDetails,
} from 'shared';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
});
export class ApiClientError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    /** The parsed error body without `code`, e.g. `assigneeAccess` on `ASSIGNEE_READ_ONLY`. */
    readonly details: ApiErrorDetails = {},
  ) {
    super(code);
  }
}
/** Keeps the observed `me` entry, so `useMe` sees the sign-out without a remount. */
export function clearSession() {
  queryClient.setQueryData(['me'], null);
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'me' });
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers = new Headers(options.headers);
  // Opts in to the identity markers that render the Agent badge; strict older bundles omit it.
  headers.set(IDENTITY_KIND_HEADER, '1');
  // Opts in to the asset ownership contract (capabilities and specific refusal codes).
  headers.set(ASSET_CONTRACT_HEADER, '1');
  if (!['GET', 'HEAD'].includes(method)) headers.set('X-Requested-With', 'prismage');
  // A binary body (e.g. an avatar image) states its own type.
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(`/api${path}`, {
    ...options,
    method,
    headers,
    credentials: 'same-origin',
  });
  if (!response.ok) {
    if (response.status === 401) clearSession();
    const parsed = apiErrorSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new ApiClientError('INTERNAL_ERROR', response.status);
    const { code, ...details } = parsed.data.error;
    throw new ApiClientError(code, response.status, details);
  }
  return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>);
}
