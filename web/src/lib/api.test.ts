import { afterEach, expect, it, vi } from 'vitest';
import { ASSET_CONTRACT_HEADER, IDENTITY_KIND_HEADER } from 'shared';
import { api, ApiClientError, queryClient } from './api';

afterEach(() => vi.unstubAllGlobals());
const fail = (body: unknown, status = 409) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
const caught = async () => {
  try {
    await api('/tasks/x', { method: 'PATCH', body: '{}' });
  } catch (error) {
    return error as ApiClientError;
  }
  throw new Error('api() resolved');
};
const ok = (body: unknown = { items: [] }) => {
  const fetcher = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
    async () => new Response(JSON.stringify(body), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
};

// Spec agent-task-default-access W10.
it('keeps the parsed error details beside the code', async () => {
  const assigneeAccess = {
    canMakeEditable: false,
    reason: 'NO_ASSOCIATED_TEAMS',
    precondition: `v1:${'c'.repeat(64)}`,
  };
  fail({ error: { code: 'ASSIGNEE_READ_ONLY', assigneeAccess } });
  const error = await caught();
  expect(error).toBeInstanceOf(ApiClientError);
  expect(error).toMatchObject({ code: 'ASSIGNEE_READ_ONLY', status: 409 });
  expect(error.details).toEqual({ assigneeAccess });
});
it('fails closed on an envelope it cannot parse, and has empty details for a bare code', async () => {
  fail({ error: { code: 'ASSIGNEE_READ_ONLY', assigneeAccess: { canMakeEditable: true } } });
  expect(await caught()).toMatchObject({ code: 'INTERNAL_ERROR', details: {} });
  fail({ error: { code: 'ACCESS_CHANGED' } });
  expect(await caught()).toMatchObject({ code: 'ACCESS_CHANGED', details: {} });
});
// Spec asset-ownership-engineering-contract 7.1: new clients always opt in.
it('opts a GET into the asset contract and keeps the identity marker', async () => {
  const fetcher = ok();
  await api('/assets?q=x');
  const [input, init] = fetcher.mock.calls[0]!;
  const headers = init!.headers as Headers;
  expect(String(input)).toBe('/api/assets?q=x');
  expect(headers.get(ASSET_CONTRACT_HEADER)).toBe('1');
  expect(headers.get(IDENTITY_KIND_HEADER)).toBe('1');
  expect(headers.get('X-Requested-With')).toBeNull();
  expect(init!.credentials).toBe('same-origin');
});
it('opts a mutation in too, keeping caller headers and the CSRF marker', async () => {
  const fetcher = ok();
  await api('/project-assets/link', {
    method: 'PATCH',
    body: '{"tags":[]}',
    headers: { 'X-Prismage-Custom': 'kept' },
  });
  const [, init] = fetcher.mock.calls[0]!;
  const headers = init!.headers as Headers;
  expect(headers.get(ASSET_CONTRACT_HEADER)).toBe('1');
  expect(headers.get(IDENTITY_KIND_HEADER)).toBe('1');
  expect(headers.get('X-Prismage-Custom')).toBe('kept');
  expect(headers.get('X-Requested-With')).toBe('prismage');
  expect(headers.get('Content-Type')).toBe('application/json');
});
it('keeps a specific asset refusal code, status and empty details', async () => {
  fail({ error: { code: 'ASSET_TASK_LINKED' } });
  expect(await caught()).toMatchObject({
    code: 'ASSET_TASK_LINKED',
    status: 409,
    details: {},
  });
});
it('clears the session on 401 while propagating the code', async () => {
  queryClient.setQueryData(['me'], { id: 'user' });
  queryClient.setQueryData(['tasks'], []);
  fail({ error: { code: 'UNAUTHENTICATED' } }, 401);
  expect(await caught()).toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
  expect(queryClient.getQueryData(['me'])).toBeNull();
  expect(queryClient.getQueryData(['tasks'])).toBeUndefined();
});
