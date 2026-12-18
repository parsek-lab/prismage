import { StrictMode, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_UPLOAD_SETTINGS, type ProjectAsset, type UploadSettings } from 'shared';
import '@/i18n';
import { ApiClientError, queryClient } from '@/lib/api';
import { completeAsset, setAssetTags, transferAsset } from './upload-utils';
import { AssetUpload } from './upload';

vi.mock('./upload-utils', async (original) => ({
  ...(await original<typeof import('./upload-utils')>()),
  transferAsset: vi.fn(),
  completeAsset: vi.fn(),
  setAssetTags: vi.fn(),
}));

const link = { id: 'link-1' } as ProjectAsset;
const created: string[] = [];
const revoked: string[] = [];
let invalidate: ReturnType<typeof vi.spyOn>;

/** number of `refresh()` runs, i.e. invalidations of the project asset list */
const refreshes = () =>
  invalidate.mock.calls.filter(
    (call: unknown[]) =>
      String((call[0] as { queryKey?: unknown[] })?.queryKey?.[0]) === 'project-assets',
  ).length;

type Pending<A extends unknown[], V> = {
  args: A;
  resolve: (value: V) => void;
  reject: (error: unknown) => void;
};

function transfers() {
  const calls: Pending<Parameters<typeof transferAsset>, string>[] = [];
  vi.mocked(transferAsset).mockImplementation(
    (...args) => new Promise<string>((resolve, reject) => calls.push({ args, resolve, reject })),
  );
  return calls;
}
function completes() {
  const calls: Pending<Parameters<typeof completeAsset>, ProjectAsset>[] = [];
  vi.mocked(completeAsset).mockImplementation(
    (...args) => new Promise((resolve, reject) => calls.push({ args, resolve, reject })),
  );
  return calls;
}
function patches() {
  const calls: Pending<Parameters<typeof setAssetTags>, ProjectAsset>[] = [];
  vi.mocked(setAssetTags).mockImplementation(
    (...args) => new Promise((resolve, reject) => calls.push({ args, resolve, reject })),
  );
  return calls;
}

beforeEach(() => {
  created.length = 0;
  revoked.length = 0;
  vi.mocked(transferAsset).mockReset().mockResolvedValue('asset-1');
  vi.mocked(completeAsset).mockReset().mockResolvedValue(link);
  vi.mocked(setAssetTags).mockReset().mockResolvedValue(link);
  invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${n++}`;
    created.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

type Options = {
  projectId?: string;
  taskId?: string;
  settings?: UploadSettings;
  strict?: boolean;
  children?: ReactNode;
};

function tree(options: Options = {}) {
  const {
    projectId = 'p1',
    taskId,
    settings = DEFAULT_UPLOAD_SETTINGS,
    strict = false,
    children,
  } = options;
  const content = (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AssetUpload projectId={projectId} taskId={taskId} settings={settings}>
          {children}
        </AssetUpload>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return strict ? <StrictMode>{content}</StrictMode> : content;
}
const mount = (options: Options = {}) => render(tree(options));

const input = () => screen.getByLabelText('Upload files', { selector: 'input' });
const trigger = () => screen.getByRole('button', { name: 'Upload files' });
const start = () => fireEvent.click(screen.getByRole('button', { name: 'Upload all' }));
const pick = (...files: File[]) => fireEvent.change(input(), { target: { files } });
const drop = (files: File[], target: Element = document.body) =>
  fireEvent.drop(target, { dataTransfer: { files } });
const png = (name = 'a.png', size = 1) =>
  new File([new Uint8Array(size)], name, { type: 'image/png' });
const big = (name: string) => png(name, 5 * 1024 * 1024);
const rows = () => screen.queryAllByRole('listitem');
const row = (name: string) => within(screen.getByText(name).closest('[role="listitem"]')!);
const addTag = (value: string) => {
  const field = screen.getByLabelText('Tags');
  fireEvent.change(field, { target: { value } });
  fireEvent.keyDown(field, { key: 'Enter' });
};

it('lists a multi pick, uploads nothing before Upload all, then one transfer per file', async () => {
  const calls = transfers();
  mount({ taskId: 't1' });
  pick(png('a.png'), png('b.png'), png('c.png'));
  expect(rows()).toHaveLength(3);
  expect(transferAsset).not.toHaveBeenCalled();
  start();
  await waitFor(() => expect(transferAsset).toHaveBeenCalledTimes(3));
  expect(calls[0]?.args[0]).toBe('p1');
  expect(calls[0]?.args[1].name).toBe('a.png');
  expect(calls[0]?.args[4]).toBe('t1');
  await act(async () => {
    calls[0]?.resolve('asset-1');
    calls[1]?.resolve('asset-2');
    calls[2]?.resolve('asset-3');
  });
  expect(await screen.findByText('3 of 3 uploaded')).toBeInTheDocument();
});

it('accepts several dropped files but ignores a drop inside a dialog', async () => {
  mount({ children: <div role="dialog" /> });
  expect(fireEvent.drop(screen.getByRole('dialog'), { dataTransfer: { files: [png()] } })).toBe(
    false,
  );
  expect(rows()).toHaveLength(0);
  drop([png('a.png'), png('b.png')], screen.getByText('Drop files anywhere on this tab.'));
  expect(rows()).toHaveLength(2);
  expect(transferAsset).not.toHaveBeenCalled();
});

it('keeps a row added during a run queued until Upload all is pressed again', async () => {
  const calls = transfers();
  mount();
  pick(png('a.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  pick(png('b.png'));
  expect(row('b.png').getByText('Queued')).toBeInTheDocument();
  expect(calls).toHaveLength(1);
  start();
  await waitFor(() => expect(calls).toHaveLength(2));
});

it('runs three small transfers at once and starts the fourth as one finishes', async () => {
  const calls = transfers();
  mount();
  pick(...Array.from({ length: 5 }, (_, index) => png(`f${index}.png`)));
  start();
  await waitFor(() => expect(calls).toHaveLength(3));
  await act(async () => calls[0]?.resolve('asset-1'));
  await waitFor(() => expect(calls).toHaveLength(4));
});

it('runs one multipart transfer at a time', async () => {
  const calls = transfers();
  mount();
  pick(big('a.png'), big('b.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls).toHaveLength(1);
  await act(async () => calls[0]?.resolve('asset-1'));
  await waitFor(() => expect(calls).toHaveLength(2));
});

it('removes a cancelled row and returns focus to the picker', async () => {
  const calls = transfers();
  mount();
  pick(png('cancelled.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel cancelled.png' }));
  expect(row('cancelled.png').getByText('Cancelled')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Remove cancelled.png' }));
  expect(rows()).toHaveLength(0);
  expect(trigger()).toHaveFocus();
});

it('adds at most fifty rows and reports the files that did not fit', async () => {
  mount();
  pick(...Array.from({ length: 51 }, (_, index) => png(`f${index}.png`)));
  expect(rows()).toHaveLength(50);
  expect(
    screen.getByText('1 file was not added: the list holds at most 50 files.'),
  ).toBeInTheDocument();
});

it('shows a reason for rejected files, no preview, and dismisses them with focus back on the picker', async () => {
  mount();
  pick(new File(['h'], 'bad.html', { type: 'text/html' }));
  expect(screen.getByText('Rejected: File type not allowed')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Preview bad.html' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Upload all' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss bad.html' }));
  expect(rows()).toHaveLength(0);
  expect(transferAsset).not.toHaveBeenCalled();
  expect(trigger()).toHaveFocus();
});

it('allocates a preview URL only on demand and releases it again', async () => {
  const view = mount();
  pick(png('a.png'), png('b.png'));
  expect(created).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Preview a.png' }));
  await waitFor(() => expect(created).toEqual(['blob:test/0']));
  fireEvent.click(screen.getByRole('button', { name: 'Preview b.png' }));
  await waitFor(() => expect(revoked).toEqual(['blob:test/0']));
  fireEvent.click(screen.getByRole('button', { name: 'Remove b.png' }));
  await waitFor(() => expect(revoked).toEqual(['blob:test/0', 'blob:test/1']));
  expect(trigger()).toHaveFocus();

  pick(png('c.png'));
  fireEvent.click(screen.getByRole('button', { name: 'Preview c.png' }));
  await waitFor(() => expect(created).toHaveLength(3));
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  await waitFor(() => expect(revoked).toContain('blob:test/2'));

  pick(png('d.png'));
  fireEvent.click(screen.getByRole('button', { name: 'Preview d.png' }));
  await waitFor(() => expect(created).toHaveLength(4));
  view.unmount();
  expect(revoked).toContain('blob:test/3');
});

it('keeps the Markdown excerpt escaped and the video preview controlled', async () => {
  mount();
  pick(new File(['<script>x</script>'], 'n.md', { type: 'text/plain' }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview n.md' }));
  expect(await screen.findByText('<script>x</script>')).toBeInTheDocument();
  expect(document.querySelector('script')).toBeNull();
  pick(new File(['v'], 'clip.mp4'));
  fireEvent.click(screen.getByRole('button', { name: 'Preview clip.mp4' }));
  const video = document.querySelector('video')!;
  expect(video).toHaveAttribute('controls');
  expect(video).not.toHaveAttribute('autoplay');
});

it('previews .txt and .csv uploads as escaped raw text', async () => {
  mount();
  pick(new File(['<b>plain</b>'], 'a.txt'), new File(['x,"<i>y</i>"\n1,2'], 'b.csv'));
  fireEvent.click(screen.getByRole('button', { name: 'Preview a.txt' }));
  const block = await screen.findByText('<b>plain</b>');
  expect(block.tagName).toBe('PRE');
  fireEvent.click(screen.getByRole('button', { name: 'Preview b.csv' }));
  expect(await screen.findByText(/x,"<i>y<\/i>"/)).toBeInTheDocument();
  expect(document.querySelector('b, i')).toBeNull();
  expect(screen.queryByText(/Preview unavailable/)).toBeNull();
});

it('follows per-file progress and shows a byte-weighted total outside the live region', async () => {
  const calls = transfers();
  mount();
  pick(png('small.png', 100), png('big.png', 300));
  start();
  await waitFor(() => expect(calls).toHaveLength(2));
  act(() => calls[0]?.args[3]?.(100));
  act(() => calls[1]?.args[3]?.(50));
  expect(screen.getByRole('progressbar', { name: 'Upload progress of small.png' })).toHaveValue(
    100,
  );
  expect(screen.getByRole('progressbar', { name: 'Total upload progress' })).toHaveValue(62);
  const status = screen.getByRole('status');
  expect(status).toHaveTextContent('0 of 2 uploaded');
  expect(status.textContent).not.toContain('62');
});

it('cancels a transfer truthfully and never completes that attempt', async () => {
  const calls = transfers();
  mount();
  pick(png('a.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel a.png' }));
  expect(calls[0]?.args[5]?.aborted).toBe(true);
  expect(screen.getByText('Cancelled')).toBeInTheDocument();
  await act(async () => calls[0]?.resolve('asset-late'));
  expect(completeAsset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry a.png' }));
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(rows()).toHaveLength(1);
});

it('offers no cancel once the transfer is over and cancels all without touching server work', async () => {
  const calls = transfers();
  const complete = completes();
  mount();
  pick(png('a.png'), png('b.png'), png('c.png'), png('d.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(3));
  await act(async () => {
    calls[0]?.resolve('asset-1');
    calls[1]?.resolve('asset-2');
  });
  expect(screen.queryByRole('button', { name: 'Cancel a.png' })).not.toBeInTheDocument();
  expect(row('a.png').getByText('Finishing')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel all' }));
  expect(calls[2]?.args[5]?.aborted).toBe(true);
  expect(row('c.png').getByText('Cancelled')).toBeInTheDocument();
  expect(row('d.png').getByText('Queued')).toBeInTheDocument();
  expect(row('a.png').getByText('Finishing')).toBeInTheDocument();
  await act(async () => complete[0]?.resolve(link));
  expect(row('a.png').getByText('Uploaded')).toBeInTheDocument();
});

it('fails one row without stopping the others and retries only that row', async () => {
  const calls = transfers();
  mount();
  pick(png('a.png'), png('b.png'), png('c.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(3));
  await act(async () => calls[1]?.reject(new TypeError('network down')));
  await act(async () => {
    calls[0]?.resolve('asset-1');
    calls[2]?.resolve('asset-3');
  });
  expect(await screen.findByText('Failed: Upload failed. Try again.')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('2 of 3 uploaded');
  expect(screen.getByText(/1 failed/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry failed (1)' }));
  await waitFor(() => expect(calls).toHaveLength(4));
  expect(calls[3]?.args[1].name).toBe('b.png');
});

it('resumes at complete with the same asset id and never re-transfers', async () => {
  const calls = transfers();
  const complete = completes();
  mount();
  pick(png('a.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]?.resolve('asset-9'));
  await waitFor(() => expect(complete).toHaveLength(1));
  await act(async () => complete[0]?.reject(new ApiClientError('INTERNAL_ERROR', 500)));
  expect(screen.getByText('Failed: Upload failed. Try again.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry a.png' }));
  await waitFor(() => expect(complete).toHaveLength(2));
  expect(complete[1]?.args[1]).toBe('asset-9');
  expect(calls).toHaveLength(1);
});

it('shows NOT_FOUND from complete as unconfirmed and offers no retry', async () => {
  const calls = transfers();
  const complete = completes();
  mount();
  pick(png('a.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]?.resolve('asset-9'));
  await waitFor(() => expect(complete).toHaveLength(1));
  await act(async () => complete[0]?.reject(new ApiClientError('NOT_FOUND', 404)));
  expect(
    screen.getByText('Failed: Status unknown; check the asset list before uploading it again'),
  ).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry a.png' })).not.toBeInTheDocument();
});

it('applies the batch tags once per uploaded file and freezes the editor during the run', async () => {
  const calls = transfers();
  const patch = patches();
  mount();
  pick(png('a.png'), png('b.png'));
  addTag('docs');
  addTag('Docs ');
  start();
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(screen.queryByLabelText('Tags')).not.toBeInTheDocument();
  expect(screen.getByText('Tags cannot change while files are uploading.')).toBeInTheDocument();
  await act(async () => {
    calls[0]?.resolve('asset-1');
    calls[1]?.resolve('asset-2');
  });
  await waitFor(() => expect(patch).toHaveLength(2));
  expect(patch[0]?.args).toEqual(['link-1', ['docs']]);
  expect(patch[1]?.args).toEqual(['link-1', ['docs']]);
  await act(async () => {
    patch[0]?.resolve(link);
    patch[1]?.resolve(link);
  });
  expect(await screen.findByText('2 of 2 uploaded')).toBeInTheDocument();
  expect(screen.getByLabelText('Tags')).toBeInTheDocument();
});

it('patches nothing when no batch tag is chosen and commits a typed draft on start', async () => {
  const calls = transfers();
  const patch = patches();
  mount();
  pick(png('a.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]?.resolve('asset-1'));
  expect(await screen.findByText('Uploaded')).toBeInTheDocument();
  expect(patch).toHaveLength(0);

  pick(png('b.png'));
  fireEvent.change(screen.getByLabelText('Tags'), { target: { value: 'docs' } });
  start();
  await waitFor(() => expect(calls).toHaveLength(2));
  await act(async () => calls[1]?.resolve('asset-2'));
  await waitFor(() => expect(patch).toHaveLength(1));
  expect(patch[0]?.args).toEqual(['link-1', ['docs']]);
});

it('reports a failed tag patch as uploaded and retries only the tags', async () => {
  const calls = transfers();
  const complete = completes();
  const patch = patches();
  mount();
  pick(png('a.png'));
  addTag('docs');
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]?.resolve('asset-1'));
  await waitFor(() => expect(complete).toHaveLength(1));
  await act(async () => complete[0]?.resolve(link));
  await waitFor(() => expect(patch).toHaveLength(1));
  await act(async () => patch[0]?.reject(new ApiClientError('INTERNAL_ERROR', 500)));
  expect(
    screen.getByText('Uploaded; tags not applied: Upload failed. Try again.'),
  ).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('1 of 1 uploaded');
  fireEvent.click(screen.getByRole('button', { name: 'Retry a.png' }));
  await waitFor(() => expect(patch).toHaveLength(2));
  expect(calls).toHaveLength(1);
  expect(complete).toHaveLength(1);
  expect(patch[1]?.args).toEqual(['link-1', ['docs']]);
});

it('patches an empty selection when a tags retry clears the shared tags', async () => {
  const calls = transfers();
  const complete = completes();
  const patch = patches();
  mount();
  pick(png('a.png'));
  addTag('docs');
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]?.resolve('asset-1'));
  await waitFor(() => expect(complete).toHaveLength(1));
  await act(async () => complete[0]?.resolve(link));
  await waitFor(() => expect(patch).toHaveLength(1));
  await act(async () => patch[0]?.reject(new ApiClientError('INTERNAL_ERROR', 500)));
  fireEvent.click(screen.getByRole('button', { name: 'Remove tag docs' }));
  expect(screen.queryByText('docs')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry a.png' }));
  await waitFor(() => expect(patch).toHaveLength(2));
  expect(patch[1]?.args).toEqual(['link-1', []]);
  expect(calls).toHaveLength(1);
  expect(complete).toHaveLength(1);
  await act(async () => patch[1]?.resolve(link));
  expect(await screen.findByText('Uploaded')).toBeInTheDocument();
});

it('offers Done when everything is uploaded and Clear otherwise, never while active', async () => {
  const calls = transfers();
  mount();
  pick(png('a.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
  await act(async () => calls[0]?.resolve('asset-1'));
  fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
  expect(rows()).toHaveLength(0);
  expect(trigger()).toHaveFocus();

  pick(png('b.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(2));
  await act(async () => calls[1]?.reject(new Error('boom')));
  expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  expect(rows()).toHaveLength(0);
});

it('refreshes the asset list once per run, not once per file', async () => {
  const calls = transfers();
  mount();
  pick(png('a.png'), png('b.png'), png('c.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(3));
  await act(async () => {
    calls[0]?.resolve('asset-1');
    calls[1]?.resolve('asset-2');
    calls[2]?.resolve('asset-3');
  });
  await screen.findByText('3 of 3 uploaded');
  expect(refreshes()).toBe(1);
});

it.each([
  ['project', 'p2', undefined],
  ['task', 'p1', 't2'],
] as const)(
  'aborts a transfer when the destination %s changes',
  async (_name, projectId, taskId) => {
    const calls = transfers();
    const view = mount({ taskId: 't1' });
    pick(png('a.png'));
    start();
    await waitFor(() => expect(calls).toHaveLength(1));
    view.rerender(tree({ projectId, taskId }));
    expect(rows()).toHaveLength(0);
    expect(calls[0]?.args[5]?.aborted).toBe(true);
    await act(async () => calls[0]?.resolve('asset-late'));
    expect(completeAsset).not.toHaveBeenCalled();
    pick(png('new.png'));
    start();
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]?.args[0]).toBe(projectId);
    expect(calls[1]?.args[4]).toBe(taskId);
  },
);

it('finishes a completion that arrives after unmount without updating the state', async () => {
  const calls = transfers();
  const complete = completes();
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const view = mount();
  pick(png('a.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]?.resolve('asset-1'));
  await waitFor(() => expect(complete).toHaveLength(1));
  view.unmount();
  await act(async () => complete[0]?.resolve(link));
  expect(setAssetTags).not.toHaveBeenCalled();
  expect(refreshes()).toBe(1);
  expect(errors).not.toHaveBeenCalled();
});

it('guards a reload only while uploads are active', async () => {
  const calls = transfers();
  mount();
  pick(png('a.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  const active = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(active);
  expect(active.defaultPrevented).toBe(true);
  await act(async () => calls[0]?.resolve('asset-1'));
  await screen.findByText('Uploaded');
  const idle = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(idle);
  expect(idle.defaultPrevented).toBe(false);
});

it('disables the picker and ignores drops when no type is allowed', () => {
  mount({ settings: { ...DEFAULT_UPLOAD_SETTINGS, allowedTypes: [] } });
  expect(trigger()).toBeDisabled();
  expect(input()).toBeDisabled();
  drop([png()]);
  expect(rows()).toHaveLength(0);
});

it('starts exactly one transfer per row under StrictMode', async () => {
  const calls = transfers();
  mount({ strict: true });
  pick(png('a.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => calls[0]?.resolve('asset-1'));
  expect(await screen.findByText('Uploaded')).toBeInTheDocument();
  expect(calls).toHaveLength(1);
});

it('keeps the retry controller when a cancelled attempt settles late', async () => {
  const calls = transfers();
  mount();
  pick(png('a.png'));
  start();
  await waitFor(() => expect(calls).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel a.png' }));
  fireEvent.click(screen.getByRole('button', { name: 'Retry a.png' }));
  await waitFor(() => expect(calls).toHaveLength(2));
  await act(async () => calls[0]?.resolve('asset-old'));
  expect(completeAsset).not.toHaveBeenCalled();
  expect(row('a.png').getByText('Uploading')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel a.png' }));
  expect(calls[1]?.args[5]?.aborted).toBe(true);
});
