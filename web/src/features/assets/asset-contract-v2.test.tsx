import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ASSET_CONTRACT_HEADER, type ProjectAsset, type ProjectAssetV2 } from 'shared';
import '@/i18n';
import { useTaskAssets } from '@/features/tasks/use-tasks';
import { EditTagsForm } from './edit-tags-dialog';
import { completeAsset, setAssetTags } from './upload-utils';
import { useAssetSearch, useProjectAssets } from './use-assets';

const projectId = '00000000-0000-4000-8000-000000000001';
const taskId = '00000000-0000-4000-8000-000000000004';
const person = {
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Writer',
  email: 'writer@example.com',
  avatarUrl: null,
};
const baseAsset: ProjectAsset['asset'] = {
  id: '00000000-0000-4000-8000-000000000003',
  kind: 'file',
  status: 'ready',
  name: 'Report',
  blobPathname: 'assets/00000000-0000-4000-8000-000000000003/report.pdf',
  url: null,
  contentType: 'application/pdf',
  sizeBytes: 1234,
  uploader: person,
  createdAt: '2026-01-01T00:00:00.000Z',
  canDelete: true,
};
/** A response from a server that has not opted into the V2 DTOs. */
const v1Row: ProjectAsset = {
  id: '00000000-0000-4000-8000-000000000005',
  projectId,
  projectName: 'Website',
  asset: baseAsset,
  createdBy: person.id,
  createdAt: '2026-01-01T00:00:00.000Z',
  tags: [],
  canUnlink: true,
  canRemove: true,
  taskOwned: false,
  task: null,
  teamOverride: false,
  teams: [],
};
const v2Row: ProjectAssetV2 = {
  ...v1Row,
  canDetach: true,
  canMove: false,
  asset: { ...baseAsset, canRename: true },
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

function installFetch(handler: (url: string, init: RequestInit | undefined) => Response) {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  );
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

const headersOf = (fetcher: ReturnType<typeof installFetch>, index = 0) =>
  fetcher.mock.calls[index]![1]!.headers as Headers;

let cache: QueryClient;
beforeEach(() => {
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  cleanup();
  cache.clear();
  vi.unstubAllGlobals();
});
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: cache }, children);

it('parses strict V2 project assets and keeps the capabilities', async () => {
  const fetcher = installFetch(() => json({ items: [v2Row] }));
  const { result } = renderHook(() => useProjectAssets(projectId), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data!.items[0]).toMatchObject({
    canDetach: true,
    canMove: false,
    asset: { canRename: true },
  });
  expect(headersOf(fetcher).get(ASSET_CONTRACT_HEADER)).toBe('1');
  expect(String(fetcher.mock.calls[0]![0])).toBe(`/api/projects/${projectId}/assets`);
});

it('accepts rows without capability fields and treats them as not granted', async () => {
  installFetch(() => json({ items: [v1Row] }));
  const { result } = renderHook(() => useProjectAssets(projectId), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const [row] = result.current.data!.items;
  expect(row!.canDetach ?? false).toBe(false);
  expect(row!.canMove ?? false).toBe(false);
  expect(row!.asset.canRename ?? false).toBe(false);
});

it('still rejects an unknown key instead of stripping it', async () => {
  installFetch(() => json({ items: [{ ...v2Row, ownerId: projectId }] }));
  const { result } = renderHook(() => useProjectAssets(projectId), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

it('parses V2 asset search rows with the rename capability', async () => {
  const fetcher = installFetch(() => json({ items: [v2Row.asset] }));
  const { result } = renderHook(() => useAssetSearch('report', true), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data!.items[0]).toMatchObject({ canRename: true });
  expect(String(fetcher.mock.calls[0]![0])).toBe('/api/assets?q=report');
});

it('parses V2 task assets and treats an absent capability as false', async () => {
  const fetcher = installFetch(() => json({ items: [{ ...v2Row, canMove: undefined }] }));
  const { result } = renderHook(() => useTaskAssets(taskId), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const [row] = result.current.data!.items;
  expect(row!.canDetach).toBe(true);
  expect(row!.canMove ?? false).toBe(false);
  expect(String(fetcher.mock.calls[0]![0])).toBe(`/api/tasks/${taskId}/assets`);
});

it('parses V2 rows from upload completion and tag updates', async () => {
  const fetcher = installFetch(() => json(v2Row));
  const completed = await completeAsset(projectId, baseAsset.id);
  expect(completed).toMatchObject({
    canDetach: true,
    canMove: false,
    asset: { canRename: true },
  });
  const tagged = await setAssetTags(v1Row.id, ['tag']);
  expect(tagged).toMatchObject({ canMove: false });
  expect(fetcher.mock.calls.map(([, init]) => init!.method)).toEqual(['POST', 'PATCH']);
  expect(fetcher.mock.calls.map(([, init]) => init!.body)).toEqual([
    JSON.stringify({ projectId }),
    JSON.stringify({ tags: ['tag'] }),
  ]);
  for (const [, init] of fetcher.mock.calls) {
    expect((init!.headers as Headers).get(ASSET_CONTRACT_HEADER)).toBe('1');
  }
});

it('saves tags through the V2 parse of the PATCH response', async () => {
  const fetcher = installFetch((url) =>
    url.endsWith('/teams') ? json({ items: [] }) : json(v2Row),
  );
  const close = vi.fn();
  render(
    <QueryClientProvider client={cache}>
      <EditTagsForm link={v1Row} suggestions={[]} onSaved={close} onPendingChange={() => {}} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(close).toHaveBeenCalled());
  const patch = fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')!;
  expect(String(patch[0])).toBe(`/api/project-assets/${v1Row.id}`);
  expect((patch[1]!.headers as Headers).get(ASSET_CONTRACT_HEADER)).toBe('1');
});

it('shows an error and keeps the dialog when the PATCH response breaks strictness', async () => {
  const fetcher = installFetch((url) =>
    url.endsWith('/teams') ? json({ items: [] }) : json({ ...v2Row, ownerId: projectId }),
  );
  const close = vi.fn();
  render(
    <QueryClientProvider client={cache}>
      <EditTagsForm link={v1Row} suggestions={[]} onSaved={close} onPendingChange={() => {}} />
    </QueryClientProvider>,
  );
  const patches = () => fetcher.mock.calls.filter(([, init]) => init?.method === 'PATCH');
  const form = screen.getByRole('button', { name: 'Save changes' }).closest('form')!;
  // Two submits in the same tick issue exactly one PATCH.
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  expect(await screen.findByText('The request failed. Try again.')).toBeInTheDocument();
  expect(patches()).toHaveLength(1);
  expect(close).not.toHaveBeenCalled();
  // After settlement the guard is released for an intended retry.
  fireEvent.submit(form);
  await waitFor(() => expect(patches()).toHaveLength(2));
});
