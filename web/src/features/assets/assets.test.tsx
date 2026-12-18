import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_UPLOAD_SETTINGS,
  type ProjectAsset,
  type ProjectAssetV2,
  type ProjectDetail,
} from 'shared';
import '@/i18n';
vi.mock('@vercel/blob/client', () => ({ upload: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { upload } from '@vercel/blob/client';
import { toast } from 'sonner';
import { queryClient } from '@/lib/api';
import { AssetBrowser } from './asset-browser';
import { AssetsPanel } from './assets-tab';
import { isUploadable, uploadContentType } from './upload-utils';
import { reply } from '@/test/http';

const id = '00000000-0000-4000-8000-000000000001';
const assetId = '00000000-0000-4000-8000-000000000002';
const linkId = '00000000-0000-4000-8000-000000000003';
const writer = { id, name: 'Writer', email: 'writer@example.com', avatarUrl: null };
const project: ProjectDetail = {
  id,
  name: 'Project',
  description: null,
  status: 'active',
  cover: null,
  parent: null,
  todoCount: 0,
  childCount: 0,
  myLevel: 'write',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const row: ProjectAsset = {
  id: linkId,
  projectId: id,
  projectName: 'Website',
  asset: {
    id: assetId,
    kind: 'file',
    status: 'ready',
    name: 'Report',
    blobPathname: `assets/${assetId}/report.pdf`,
    url: null,
    contentType: 'application/pdf',
    sizeBytes: 1234,
    uploader: writer,
    createdAt: '2026-01-01T00:00:00.000Z',
    canDelete: true,
  },
  createdBy: id,
  createdAt: '2026-01-01T00:00:00.000Z',
  tags: [],
  canUnlink: true,
  canRemove: true,
  taskOwned: false,
  task: null,
  teamOverride: false,
  teams: [],
};
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
const copy = vi.fn(async () => {});
function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}
const urlParams = () =>
  Object.fromEntries(new URLSearchParams(screen.getByTestId('search').textContent ?? ''));
const requested = () => fetcher.mock.calls.map(([url]) => String(url));
function mount(data = project, url = '/') {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <AssetsPanel project={data} />
        <Search />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const mountTask = (rows: ProjectAssetV2[], canWrite = true) =>
  render(
    <QueryClientProvider client={queryClient}>
      <AssetBrowser rows={rows} projectId={id} canWrite={canWrite} context="task" />
    </QueryClientProvider>,
  );
function mockFetch(item: ProjectAssetV2 = row, settings = DEFAULT_UPLOAD_SETTINGS) {
  fetcher = vi.fn(async (path, options) => {
    if (path === '/api/settings/upload') return reply(settings);
    if (path === `/api/projects/${id}/assets/pathname`)
      return reply({ pathname: row.asset.blobPathname });
    if (String(path).endsWith('/complete')) return reply(item);
    if (path === `/api/projects/${id}/assets/filter-options`) return reply({ tags: [] });
    if (String(path).startsWith(`/api/projects/${id}/assets`) && options?.method !== 'POST')
      return reply({ items: [item] });
    if (path === `/api/projects/${id}/assets`) return reply(item, 201);
    if (String(path).startsWith('/api/assets?') || path === '/api/assets')
      return reply({
        items: [
          { ...item.asset, id: '00000000-0000-4000-8000-000000000004', name: 'Another report' },
        ],
      });
    if (options?.method === 'DELETE') return reply(null, 204);
    if (options?.method === 'PATCH') return reply(item);
    throw new Error(`Unexpected request ${String(path)}`);
  });
  vi.stubGlobal('fetch', fetcher);
}
const openDetails = (name = 'Report') => fireEvent.click(screen.getByRole('button', { name }));
beforeEach(() => {
  queryClient.setQueryData(['me'], { ...writer, isAdmin: false, locale: 'en', theme: 'system' });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  vi.mocked(upload).mockResolvedValue({
    pathname: row.asset.blobPathname!,
    url: 'https://blob.invalid/file',
    downloadUrl: 'https://blob.invalid/file',
    contentType: 'application/pdf',
    contentDisposition: 'inline',
    etag: 'test',
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

it('lists the uploader, copies the asset ID and downloads from the details', async () => {
  mockFetch();
  mount();
  expect(await screen.findByText('Report')).toBeInTheDocument();
  expect(screen.getByText('1.2 KB')).toBeInTheDocument();
  // Revision 7 moves the uploader into the project column and every action into the dialog.
  expect(screen.getByRole('columnheader', { name: 'Uploader' })).toBeInTheDocument();
  expect(screen.getAllByText('Writer').length).toBeGreaterThan(0);
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  expect(within(details).getByText('report.pdf')).toBeInTheDocument();
  expect(within(details).getByRole('link', { name: 'Open / download' })).toHaveAttribute(
    'href',
    `/api/assets/${assetId}/download`,
  );
  fireEvent.click(within(details).getByRole('button', { name: 'Copy ID' }));
  expect(copy).toHaveBeenCalledWith(assetId);
  // Retired in revision 7: the Link ID and project-link fields.
  expect(screen.queryByText('Link ID')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument();
});
it('has no row actions: the download, cover and overflow controls live only in the details', async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  // Revision 7 removes the whole actions column and its menu.
  expect(screen.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Actions for Report' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Open / download' })).not.toBeInTheDocument();
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  expect(within(details).getByRole('link', { name: 'Open / download' })).toHaveAttribute(
    'href',
    `/api/assets/${assetId}/download`,
  );
});
it('read-only users keep preview and the details download but see no mutation controls', async () => {
  mockFetch({
    ...row,
    canUnlink: false,
    asset: { ...row.asset, canDelete: false },
  });
  mount({ ...project, myLevel: 'read' });
  await screen.findByText('Report');
  expect(screen.queryByRole('button', { name: 'Upload files' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Open preview of Report' })).toBeInTheDocument();
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  expect(within(details).getByRole('link', { name: 'Open / download' })).toBeInTheDocument();
  for (const name of [
    'Save changes',
    'Delete asset',
    'Detach from task',
    'Use as cover',
    'Move to…',
  ])
    expect(within(details).queryByRole('button', { name })).not.toBeInTheDocument();
});
it('adds a strict external link through a translated dialog with CSRF', async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  fireEvent.click(screen.getByRole('button', { name: 'Add external URL' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Docs' } });
  fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://example.com/docs' } });
  fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const call = fetcher.mock.calls.find(([, options]) => options?.method === 'POST');
  expect(JSON.parse(call?.[1]?.body as string)).toEqual({
    kind: 'link',
    name: 'Docs',
    url: 'https://example.com/docs',
  });
  expect(new Headers(call?.[1]?.headers).get('X-Requested-With')).toBe('prismage');
});
it('searches readable existing assets in a combobox and links the chosen asset', async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  fireEvent.click(screen.getByRole('combobox', { name: 'Link existing asset' }));
  fireEvent.change(await screen.findByRole('combobox', { name: 'Search readable assets' }), {
    target: { value: 'Another' },
  });
  fireEvent.click(await screen.findByRole('option', { name: /Another report/ }));
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(true),
  );
  expect(
    JSON.parse(
      fetcher.mock.calls.find(([, options]) => options?.method === 'POST')?.[1]?.body as string,
    ),
  ).toEqual({ kind: 'existing', assetId: '00000000-0000-4000-8000-000000000004' });
});
it('uploads privately with CSRF/progress and completes via the pathname UUID', async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  const input = screen.getByLabelText('Upload files');
  fireEvent.change(input, {
    target: { files: [new File(['PDF'], 'report.pdf', { type: 'application/pdf' })] },
  });
  expect(upload).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'Upload all' }));
  expect(await screen.findByText('1 of 1 uploaded')).toBeInTheDocument();
  expect(upload).toHaveBeenCalledWith(
    row.asset.blobPathname,
    expect.any(File),
    expect.objectContaining({
      access: 'private',
      handleUploadUrl: '/api/assets/upload-token',
      headers: { 'X-Requested-With': 'prismage' },
      clientPayload: JSON.stringify({ projectId: id, name: 'report.pdf' }),
      onUploadProgress: expect.any(Function),
      abortSignal: expect.any(AbortSignal),
    }),
  );
  expect(
    fetcher.mock.calls.some(
      ([path, options]) => path === `/api/assets/${assetId}/complete` && options?.method === 'POST',
    ),
  ).toBe(true);
});
it('accepts dropped Markdown files and normalizes text/plain metadata to text/markdown', async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  const file = new File(['# Notes'], 'notes.md', { type: 'text/plain' });
  fireEvent.drop(screen.getByText('Drop files anywhere on this tab.'), {
    dataTransfer: { files: [file] },
  });
  expect(upload).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'Upload all' }));
  await screen.findByText('1 of 1 uploaded');
  expect(upload).toHaveBeenCalledWith(
    expect.any(String),
    file,
    expect.objectContaining({ contentType: 'text/markdown' }),
  );
  expect(uploadContentType(new File(['zip'], 'archive.zip'))).toBe('application/zip');
});
it.each([
  'application/x-zip-compressed',
  'application/x-zip',
  'application/octet-stream',
  'application/zip',
  '',
])('uploads ZIP archives with browser MIME %s using canonical application/zip', async (type) => {
  mockFetch(row, { ...DEFAULT_UPLOAD_SETTINGS, allowedTypes: ['application/zip'] });
  mount();
  await screen.findByText('Report');
  const input = screen.getByLabelText('Upload files');
  expect(input).toHaveAttribute('accept', 'application/zip,.zip');
  const file = new File(['PK archive fixture'], 'ARCHIVE.ZIP', { type });
  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.click(await screen.findByRole('button', { name: 'Upload all' }));
  await screen.findByText('1 of 1 uploaded');
  expect(upload).toHaveBeenCalledWith(
    expect.any(String),
    file,
    expect.objectContaining({ contentType: 'application/zip' }),
  );
  expect(
    fetcher.mock.calls.some(
      ([path, options]) => path === `/api/assets/${assetId}/complete` && options?.method === 'POST',
    ),
  ).toBe(true);
});

it('does not bypass type or size restrictions when normalizing ZIP metadata', () => {
  const zip = new File(['archive'], 'archive.zip', { type: 'application/x-zip-compressed' });
  expect(isUploadable(zip, { ...DEFAULT_UPLOAD_SETTINGS, allowedTypes: ['application/pdf'] })).toBe(
    false,
  );
  expect(
    isUploadable(zip, {
      ...DEFAULT_UPLOAD_SETTINGS,
      maxBytes: 1,
      allowedTypes: ['application/zip'],
    }),
  ).toBe(false);
  expect(uploadContentType(new File(['content'], 'archive.zip', { type: 'text/plain' }))).toBe(
    'text/plain',
  );
  expect(
    uploadContentType(new File(['content'], 'archive.exe', { type: 'application/octet-stream' })),
  ).toBe('application/octet-stream');
});

it('saves pasted text as a Markdown file through the upload flow', async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  fireEvent.click(await screen.findByRole('button', { name: 'Paste text' }));
  const save = screen.getByRole('button', { name: 'Save as file' });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Content'), { target: { value: '# Checklist' } });
  fireEvent.change(screen.getByLabelText('File name'), { target: { value: 'release' } });
  fireEvent.click(save);
  await waitFor(() => expect(upload).toHaveBeenCalled());
  const file = vi.mocked(upload).mock.calls[0]![1] as File;
  expect(file.name).toBe('release.md');
  expect(await file.text()).toBe('# Checklist');
  expect(vi.mocked(upload).mock.calls[0]![2]).toEqual(
    expect.objectContaining({ contentType: 'text/markdown' }),
  );
});
it('maps .txt and .csv names to text content types', () => {
  expect(uploadContentType(new File([''], 'a.txt'))).toBe('text/plain');
  expect(uploadContentType(new File([''], 'a.csv'))).toBe('text/csv');
});
it('uses one wrapping toolbar and accepts drops anywhere on the tab, not inside dialogs', async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  const toolbar = screen.getByRole('button', { name: 'Upload files' }).parentElement!;
  expect(toolbar).toHaveClass('flex-wrap');
  for (const el of [
    screen.getByRole('button', { name: 'Paste text' }),
    screen.getByRole('button', { name: 'Add external URL' }),
    screen.getByRole('combobox', { name: 'Link existing asset' }),
  ])
    expect(toolbar).toContainElement(el);
  const file = new File(['# Notes'], 'notes.md');
  fireEvent.click(screen.getByRole('button', { name: 'Paste text' }));
  // fireEvent returns false when the handler called preventDefault.
  expect(
    fireEvent.drop(await screen.findByRole('dialog'), { dataTransfer: { files: [file] } }),
  ).toBe(false);
  expect(screen.queryByRole('button', { name: 'Upload all' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.drop(screen.getByText('Report'), { dataTransfer: { files: [file] } });
  expect(await screen.findByRole('button', { name: 'Upload all' })).toBeInTheDocument();
});
it('saves pasted text with the offered format when markdown is not allowed', async () => {
  mockFetch(row, { ...DEFAULT_UPLOAD_SETTINGS, allowedTypes: ['text/plain'] });
  mount();
  await screen.findByText('Report');
  fireEvent.click(await screen.findByRole('button', { name: 'Paste text' }));
  expect(screen.getByRole('combobox', { name: 'Format' })).toHaveTextContent('.txt');
  fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'hello' } });
  fireEvent.change(screen.getByLabelText('File name'), { target: { value: 'note' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save as file' }));
  await waitFor(() => expect(upload).toHaveBeenCalled());
  expect((vi.mocked(upload).mock.calls[0]![1] as File).name).toBe('note.txt');
});
const pngBlob = (type = 'image/png', head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) =>
  new Blob([new Uint8Array([...head, 0, 0])], { type });
const clipboard = (...items: { kind: string; type: string; getAsFile: () => Blob | null }[]) => ({
  clipboardData: { items },
});
const stubDecoder = () => {
  const bitmap = { width: 4, height: 3, close: vi.fn() };
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => bitmap),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
    fillRect: vi.fn(),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(pngBlob()));
  return bitmap;
};
const openPasteImage = async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  fireEvent.click(await screen.findByRole('button', { name: 'Paste image' }));
  return screen.findByRole('group', { name: 'Image paste area' });
};
it('accepts a drop on any part of the page while the tab is open, not on dialogs', async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  const file = new File(['# Notes'], 'notes.md');
  fireEvent.drop(document.body, { dataTransfer: { files: [file] } });
  expect(await screen.findByRole('button', { name: 'Upload all' })).toBeInTheDocument();
});
it('offers .md by default and explains formats the upload settings do not allow', async () => {
  mockFetch(row, { ...DEFAULT_UPLOAD_SETTINGS, allowedTypes: ['text/markdown', 'text/csv'] });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Paste text' }));
  expect(screen.getByRole('combobox', { name: 'Format' })).toHaveTextContent('.md');
  expect(screen.getByText('Not allowed by the upload settings: .txt.')).toBeInTheDocument();
});
it('disables paste buttons whose type the upload settings do not allow', async () => {
  mockFetch(row, { ...DEFAULT_UPLOAD_SETTINGS, allowedTypes: ['application/pdf'] });
  mount();
  expect(await screen.findByRole('button', { name: 'Paste text' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Paste image' })).toBeDisabled();
});
it('saves a pasted PNG as a project-owned .png file with a fixed suffix', async () => {
  stubDecoder();
  const area = await openPasteImage();
  expect(screen.getByRole('button', { name: 'Save image' })).toBeDisabled();
  fireEvent.paste(area, clipboard({ kind: 'file', type: 'image/png', getAsFile: () => pngBlob() }));
  expect(
    await screen.findByRole('region', { name: /Preview of pasted-image\.png/ }),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('File name'), { target: { value: 'shot.PNG' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save image' }));
  await waitFor(() => expect(upload).toHaveBeenCalled());
  const [, file, options] = vi.mocked(upload).mock.calls[0]!;
  expect((file as File).name).toBe('shot.png');
  expect(options).toEqual(
    expect.objectContaining({
      contentType: 'image/png',
      clientPayload: JSON.stringify({ projectId: id, name: 'shot.png' }),
    }),
  );
});
it.each([
  [
    'a non-PNG image',
    clipboard({ kind: 'file', type: 'image/jpeg', getAsFile: () => pngBlob('image/jpeg') }),
    'This image could not be read',
  ],
  [
    'PNG-typed data that is not a PNG',
    clipboard({
      kind: 'file',
      type: 'image/png',
      getAsFile: () => pngBlob('image/png', [1, 2, 3, 4, 5, 6, 7, 8]),
    }),
    'This image could not be read',
  ],
  [
    'a clipboard without an image',
    clipboard({ kind: 'string', type: 'text/plain', getAsFile: () => null }),
    'The clipboard has no image.',
  ],
])('refuses %s without saving', async (_label, data, message) => {
  const area = await openPasteImage();
  fireEvent.paste(area, data);
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect(screen.getByRole('button', { name: 'Save image' })).toBeDisabled();
  expect(upload).not.toHaveBeenCalled();
});
it('converts a pasted JPEG to a PNG file with the .png name and image/png type', async () => {
  const bitmap = stubDecoder();
  const area = await openPasteImage();
  fireEvent.paste(
    area,
    clipboard({
      kind: 'file',
      type: 'image/jpeg',
      getAsFile: () => new Blob(['jpeg'], { type: 'image/jpeg' }),
    }),
  );
  expect(
    await screen.findByRole('region', { name: /Preview of pasted-image\.png/ }),
  ).toBeInTheDocument();
  expect(bitmap.close).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save image' }));
  await waitFor(() => expect(upload).toHaveBeenCalled());
  const [, file, options] = vi.mocked(upload).mock.calls[0]!;
  expect((file as File).type).toBe('image/png');
  expect(new Uint8Array(await (file as File).arrayBuffer()).slice(0, 4)).toEqual(
    new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  );
  expect(options).toEqual(expect.objectContaining({ contentType: 'image/png' }));
});
it('auto saves a much smaller WebP, re-encodes on a format change and lists blocked formats', async () => {
  stubDecoder();
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) =>
    done(type === 'image/png' ? pngBlob() : new Blob(['x'], { type })),
  );
  mockFetch(row, { ...DEFAULT_UPLOAD_SETTINGS, allowedTypes: ['image/png', 'image/jpeg'] });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Paste image' }));
  expect(screen.getByRole('combobox', { name: 'Format' })).toHaveTextContent('Auto');
  expect(screen.getByText('Not allowed by the upload settings: .webp.')).toBeInTheDocument();
  const area = screen.getByRole('group', { name: 'Image paste area' });
  const jpeg = () => new Blob(['jpeg'], { type: 'image/jpeg' });
  fireEvent.paste(area, clipboard({ kind: 'file', type: 'image/jpeg', getAsFile: jpeg }));
  // 1-byte JPEG vs 10-byte PNG: auto picks the allowed lossy format.
  expect(
    await screen.findByRole('region', { name: /Preview of pasted-image\.jpg/ }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('combobox', { name: 'Format' }));
  fireEvent.click(await screen.findByRole('option', { name: '.png' }));
  expect(
    await screen.findByRole('region', { name: /Preview of pasted-image\.png/ }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('combobox', { name: 'Format' }));
  fireEvent.click(await screen.findByRole('option', { name: '.jpg' }));
  await screen.findByRole('region', { name: /Preview of pasted-image\.jpg/ });
  fireEvent.click(screen.getByRole('button', { name: 'Save image' }));
  await waitFor(() => expect(upload).toHaveBeenCalled());
  const [, file, options] = vi.mocked(upload).mock.calls[0]!;
  expect((file as File).name).toBe('pasted-image.jpg');
  expect(options).toEqual(expect.objectContaining({ contentType: 'image/jpeg' }));
});
it('reads a JPEG from the clipboard button and converts it', async () => {
  stubDecoder();
  await openPasteImage();
  const read = vi.fn(async () => [
    {
      types: ['text/plain', 'image/jpeg'],
      getType: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
    },
  ]);
  Object.defineProperty(navigator, 'clipboard', { value: { read }, configurable: true });
  fireEvent.click(screen.getByRole('button', { name: 'Paste from clipboard' }));
  expect(
    await screen.findByRole('region', { name: /Preview of pasted-image\.png/ }),
  ).toBeInTheDocument();
  Reflect.deleteProperty(navigator, 'clipboard');
});
it('refuses an undecodable image and a converted PNG above the size limit', async () => {
  stubDecoder();
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => {
      throw new Error('bad data');
    }),
  );
  const area = await openPasteImage();
  fireEvent.paste(
    area,
    clipboard({
      kind: 'file',
      type: 'image/jpeg',
      getAsFile: () => new Blob(['junk'], { type: 'image/jpeg' }),
    }),
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('This image could not be read');
  stubDecoder();
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) =>
    done(new Blob([new Uint8Array(DEFAULT_UPLOAD_SETTINGS.maxBytes + 1)], { type: 'image/png' })),
  );
  fireEvent.paste(
    area,
    clipboard({
      kind: 'file',
      type: 'image/jpeg',
      getAsFile: () => new Blob(['jpeg'], { type: 'image/jpeg' }),
    }),
  );
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('exceeds the maximum'));
  expect(upload).not.toHaveBeenCalled();
});
it('starts every Paste text dialog with .md and an empty draft', async () => {
  mockFetch();
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Paste text' }));
  fireEvent.click(screen.getByRole('combobox', { name: 'Format' }));
  fireEvent.click(await screen.findByRole('option', { name: '.csv' }));
  expect(screen.getByRole('combobox', { name: 'Format' })).toHaveTextContent('.csv');
  fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'a,b' } });
  fireEvent.change(screen.getByLabelText('File name'), { target: { value: 'data' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save as file' }));
  await waitFor(() => expect(upload).toHaveBeenCalled());
  expect((vi.mocked(upload).mock.calls[0]![1] as File).name).toBe('data.csv');
  await waitFor(() => expect(screen.queryByLabelText('Content')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'Paste text' }));
  expect(screen.getByRole('combobox', { name: 'Format' })).toHaveTextContent('.md');
  expect(screen.getByLabelText('Content')).toHaveValue('');
  fireEvent.click(screen.getByRole('combobox', { name: 'Format' }));
  fireEvent.click(await screen.findByRole('option', { name: '.txt' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Paste text' }));
  expect(screen.getByRole('combobox', { name: 'Format' })).toHaveTextContent('.md');
});
it('reads an image from the clipboard button and reports a denied clipboard', async () => {
  stubDecoder();
  await openPasteImage();
  fireEvent.click(screen.getByRole('button', { name: 'Paste from clipboard' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The clipboard could not be read.');
  const read = vi.fn(async () => [{ types: ['image/png'], getType: async () => pngBlob() }]);
  Object.defineProperty(navigator, 'clipboard', { value: { read }, configurable: true });
  fireEvent.click(screen.getByRole('button', { name: 'Paste from clipboard' }));
  expect(
    await screen.findByRole('region', { name: /Preview of pasted-image\.png/ }),
  ).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  Reflect.deleteProperty(navigator, 'clipboard');
});
it('shows upload progress under the toolbar while a file uploads', async () => {
  mockFetch();
  let finish: (value: never) => void = () => {};
  vi.mocked(upload).mockImplementation(((_p: string, _f: File, options: never) => {
    (options as { onUploadProgress: (e: { percentage: number }) => void }).onUploadProgress({
      percentage: 40,
    });
    return new Promise((resolve) => (finish = resolve));
  }) as never);
  mount();
  await screen.findByText('Report');
  fireEvent.change(screen.getByLabelText('Upload files'), {
    target: { files: [new File(['# Notes'], 'notes.md')] },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Upload all' }));
  expect(
    await screen.findByRole('progressbar', { name: 'Upload progress of notes.md' }),
  ).toHaveValue(40);
  finish({ url: '' } as never);
  expect(await screen.findByText('1 of 1 uploaded')).toBeInTheDocument();
});
it('rejects disallowed types before pathname or SDK requests', async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  fireEvent.change(screen.getByLabelText('Upload files'), {
    target: { files: [new File(['html'], 'bad.html', { type: 'text/html' })] },
  });
  expect(await screen.findByText('Rejected: File type not allowed')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Dismiss bad.html' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Preview bad.html' })).not.toBeInTheDocument();
  expect(upload).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.some(([path]) => String(path).endsWith('/pathname'))).toBe(false);
});
it('previews PDF through the authorized endpoint and never stores a private Blob URL', async () => {
  mockFetch();
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Open preview of Report' }));
  expect(screen.getByTitle('Preview Report')).toHaveAttribute(
    'src',
    `/api/assets/${assetId}/download`,
  );
});
it.each(['image/png', 'video/mp4'])('previews %s through the authorized endpoint', async (type) => {
  mockFetch({ ...row, asset: { ...row.asset, contentType: type } });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Open preview of Report' }));
  const element = type.startsWith('image/')
    ? screen.getByRole('img', { name: 'Report' })
    : screen.getByLabelText('Preview Report');
  expect(element).toHaveAttribute('src', `/api/assets/${assetId}/download`);
});
it.each(['image/png', 'image/jpeg'])(
  'keeps %s previews undistorted and never upscaled',
  async (type) => {
    mockFetch({ ...row, asset: { ...row.asset, contentType: type } });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Open preview of Report' }));
    const image = screen.getByRole('img', { name: 'Report' });
    // `object-contain` preserves the aspect ratio; the box must follow the image
    // instead of stretching to the dialog width, which upscales small pictures.
    expect(image).toHaveClass('object-contain');
    expect(image).toHaveClass('max-h-[65vh]');
    expect(image).toHaveClass('max-w-full');
    expect(image).not.toHaveClass('w-full');
  },
);
it('renders Markdown with raw HTML disabled', async () => {
  mockFetch({ ...row, asset: { ...row.asset, contentType: 'text/markdown' } });
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, options) =>
    path === `/api/assets/${assetId}/download`
      ? new Response('# Safe heading\n<script>alert(1)</script>')
      : original(path, options),
  );
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Open preview of Report' }));
  expect(await screen.findByRole('heading', { name: 'Safe heading' })).toBeInTheDocument();
  expect(document.querySelector('script')).toBeNull();
});
it('renders GFM tables in the Markdown asset preview', async () => {
  mockFetch({ ...row, asset: { ...row.asset, contentType: 'text/markdown' } });
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, options) =>
    path === `/api/assets/${assetId}/download`
      ? new Response('| ID | Status |\n|---|---|\n| D01 | Confirmed |')
      : original(path, options),
  );
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Open preview of Report' }));
  const region = await screen.findByRole('region', { name: 'Preview Report' });
  expect(await screen.findByRole('columnheader', { name: 'Status' })).toBeInTheDocument();
  expect(region.querySelector('.markdown-table')).toContainElement(
    screen.getByRole('cell', { name: 'Confirmed' }),
  );
});
it('renders Markdown preview as an accessible region with safe links', async () => {
  mockFetch({ ...row, asset: { ...row.asset, contentType: 'text/markdown' } });
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, options) =>
    path === `/api/assets/${assetId}/download`
      ? new Response('[ok](https://example.com) [bad](javascript:alert(1)) <b>raw</b>')
      : original(path, options),
  );
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Open preview of Report' }));
  const region = await screen.findByRole('region', { name: 'Preview Report' });
  expect(region).toHaveAttribute('tabindex', '0');
  const ok = await screen.findByRole('link', { name: 'ok' });
  expect(ok).toHaveAttribute('target', '_blank');
  expect(ok).toHaveAttribute('rel', expect.stringContaining('noopener'));
  expect(screen.getByText('bad').closest('a')?.getAttribute('href') ?? '').not.toMatch(
    /javascript:/,
  );
  expect(region.querySelector('b')).toBeNull();
});
it('shows the owning task, explains the move refusal and offers no project unlink', async () => {
  const taskId = '00000000-0000-4000-8000-000000000009';
  mockFetch({
    ...row,
    taskOwned: true,
    canMove: true,
    task: { id: taskId, title: 'Release checklist' },
  });
  mount();
  expect(await screen.findByRole('link', { name: 'Release checklist' })).toHaveAttribute(
    'href',
    `/projects/${id}?tab=tasks&task=${taskId}`,
  );
  expect(screen.getByRole('columnheader', { name: 'Task' })).toBeInTheDocument();
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  expect(within(details).queryByRole('button', { name: 'Move to…' })).not.toBeInTheDocument();
  // Without the server canDetach hint there is no detach either.
  expect(
    within(details).queryByRole('button', { name: 'Detach from task' }),
  ).not.toBeInTheDocument();
  expect(within(details).queryByRole('button', { name: 'Unlink' })).not.toBeInTheDocument();
});
it('detaches a task-owned asset from the project grid only when canDetach is true', async () => {
  mockFetch({ ...row, taskOwned: true, canMove: true, canDetach: true });
  mount();
  await screen.findByText('Report');
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  expect(within(details).queryByRole('button', { name: 'Move to…' })).not.toBeInTheDocument();
  fireEvent.click(within(details).getByRole('button', { name: 'Detach from task' }));
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Detach from task',
    }),
  );
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some(
        ([path, init]) => path === `/api/project-assets/${linkId}` && init?.method === 'DELETE',
      ),
    ).toBe(true),
  );
});
it('confirms deletion and keeps retryable Blob-delete errors visible', async () => {
  mockFetch();
  mount();
  await screen.findByText('Report');
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  fireEvent.click(within(details).getByRole('button', { name: 'Delete asset' }));
  const confirm = await screen.findByRole('alertdialog');
  expect(
    within(confirm).getByText(
      'Permanently delete the asset, its file and all its project and task links.',
    ),
  ).toBeInTheDocument();
  fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
  expect(fetcher.mock.calls.some(([, options]) => options?.method === 'DELETE')).toBe(false);
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, options) =>
    options?.method === 'DELETE'
      ? reply({ error: { code: 'BLOB_DELETE_FAILED' } }, 500)
      : original(path, options),
  );
  fireEvent.click(within(details).getByRole('button', { name: 'Delete asset' }));
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete asset' }),
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'File deletion failed. The asset and its links are unchanged. Retry the deletion.',
  );
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
});
it('shows tags, filters by tag on the server and lets writers edit them', async () => {
  const other = {
    ...row,
    id: '00000000-0000-4000-8000-000000000009',
    asset: { ...row.asset, id: '00000000-0000-4000-8000-00000000000a', name: 'Other' },
  };
  mockFetch({ ...row, tags: ['prod'] });
  const listed = [
    { ...row, tags: ['prod'] },
    { ...other, tags: ['dev'] },
  ];
  fetcher.mockImplementation(async (path, options) => {
    if (path === '/api/settings/upload') return reply(DEFAULT_UPLOAD_SETTINGS);
    if (path === `/api/project-assets/${linkId}` && options?.method === 'PATCH')
      return reply({ ...listed[0], tags: ['prod', 'api'] });
    if (path === `/api/projects/${id}/assets/filter-options`)
      return reply({ tags: ['dev', 'prod', 'rare'] });
    if (path === `/api/projects/${id}/assets?tag=dev`) return reply({ items: [listed[1]] });
    if (String(path).startsWith(`/api/projects/${id}/assets`)) return reply({ items: listed });
    throw new Error(`Unexpected request ${String(path)}`);
  });
  mount();
  expect(await screen.findByText('Report')).toBeInTheDocument();
  expect(screen.getByRole('columnheader', { name: 'Tags' })).toBeInTheDocument();
  // `rare` is in no loaded row: options come from the facet endpoint.
  expect(screen.getByRole('button', { name: 'rare' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'dev' }));
  await waitFor(() => expect(screen.queryByText('Report')).not.toBeInTheDocument());
  expect(requested()).toContain(`/api/projects/${id}/assets?tag=dev`);
  expect(urlParams()).toEqual({ asset_tag: 'dev' });
  expect(await screen.findByText('Other')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  expect(await screen.findByText('Report')).toBeInTheDocument();

  openDetails();
  // Tags and access live in the main details dialog, not in a nested one.
  const dialog = await screen.findByRole('dialog', { name: 'Report' });
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Tags'), { target: { value: ' API ' } });
  fireEvent.keyDown(screen.getByLabelText('Tags'), { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const call = fetcher.mock.calls.find(([, options]) => options?.method === 'PATCH');
  expect(call?.[0]).toBe(`/api/project-assets/${linkId}`);
  expect(JSON.parse(call?.[1]?.body as string)).toEqual({ tags: ['prod', 'api'] });
});
it('searches by name and kind on the server, keeping other params', async () => {
  mockFetch();
  mount(project, '/?tab=assets&prop_q=keep&note_q=keep');
  expect(await screen.findByText('Report')).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Search asset names'), { target: { value: 'rep' } });
  await waitFor(() => expect(requested()).toContain(`/api/projects/${id}/assets?q=rep`));
  fireEvent.click(screen.getByRole('combobox', { name: 'Kind' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Links' }));
  await waitFor(() => expect(requested()).toContain(`/api/projects/${id}/assets?q=rep&kind=link`));
  expect(urlParams()).toEqual({
    tab: 'assets',
    prop_q: 'keep',
    note_q: 'keep',
    asset_q: 'rep',
    asset_kind: 'link',
  });
});
it('distinguishes an empty project from a filter with no match and clears only asset params', async () => {
  mockFetch();
  fetcher.mockImplementation(async (path) => {
    if (path === '/api/settings/upload') return reply(DEFAULT_UPLOAD_SETTINGS);
    if (path === `/api/projects/${id}/assets/filter-options`) return reply({ tags: [] });
    if (String(path).startsWith(`/api/projects/${id}/assets`)) return reply({ items: [] });
    throw new Error(`Unexpected request ${String(path)}`);
  });
  mount(project, '/?tab=assets&asset_q=zzz&prop_q=keep');
  expect(await screen.findByText('No assets match the filters')).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
  expect(await screen.findByText('No assets yet')).toBeInTheDocument();
  expect(urlParams()).toEqual({ tab: 'assets', prop_q: 'keep' });
});
it('keeps hiding already linked assets in the picker while a filter excludes them', async () => {
  mockFetch();
  const unfiltered = { ...row, asset: { ...row.asset, id: assetId, name: 'Report' } };
  fetcher.mockImplementation(async (path) => {
    if (path === '/api/settings/upload') return reply(DEFAULT_UPLOAD_SETTINGS);
    if (path === `/api/projects/${id}/assets/filter-options`) return reply({ tags: [] });
    if (path === `/api/projects/${id}/assets`) return reply({ items: [unfiltered] });
    if (String(path).startsWith(`/api/projects/${id}/assets`)) return reply({ items: [] });
    if (String(path).startsWith('/api/assets'))
      return reply({
        items: [
          unfiltered.asset,
          { ...row.asset, id: '00000000-0000-4000-8000-000000000004', name: 'Another report' },
        ],
      });
    throw new Error(`Unexpected request ${String(path)}`);
  });
  mount(project, '/?asset_q=nomatch');
  expect(await screen.findByText('No assets match the filters')).toBeInTheDocument();
  await waitFor(() => expect(requested()).toContain(`/api/projects/${id}/assets`));
  fireEvent.click(screen.getByRole('combobox', { name: 'Link existing asset' }));
  expect(await screen.findByText('Another report')).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: /^Report/ })).not.toBeInTheDocument();
});
it('hides the tags editor from read-only users but still shows their tags', async () => {
  mockFetch({ ...row, tags: ['prod'], canUnlink: false });
  mount({ ...project, myLevel: 'read' });
  expect(await screen.findByText('Report')).toBeInTheDocument();
  expect(screen.getAllByText('prod').length).toBeGreaterThan(0);
  openDetails();
  await screen.findByRole('dialog');
  expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
});

const linkRow: ProjectAsset = {
  ...row,
  asset: {
    ...row.asset,
    kind: 'link',
    blobPathname: null,
    contentType: null,
    sizeBytes: null,
    url: 'https://example.com/hero.png',
  },
};
it('offers Use as cover in the details only on link assets of this project to writers', async () => {
  let finishCover: (response: Response) => void = () => {};
  mockFetch(row);
  fetcher.mockImplementation(async (path, options) => {
    if (path === '/api/settings/upload') return reply(DEFAULT_UPLOAD_SETTINGS);
    if (path === `/api/projects/${id}/assets`)
      return reply({
        items: [
          row,
          {
            ...linkRow,
            id: '00000000-0000-4000-8000-0000000000aa',
            asset: {
              ...linkRow.asset,
              id: '00000000-0000-4000-8000-0000000000ab',
              name: 'Hero link',
            },
          },
        ],
      });
    if (
      path === '/api/project-assets/00000000-0000-4000-8000-0000000000aa/use-as-cover' &&
      options?.method === 'POST'
    )
      return new Promise<Response>((resolve) => (finishCover = resolve));
    throw new Error(`Unexpected request ${String(path)}`);
  });
  mount();
  expect(await screen.findByText('Hero link')).toBeInTheDocument();
  openDetails('Report');
  const fileDetails = await screen.findByRole('dialog', { name: 'Report' });
  // A file asset never gets the cover action.
  expect(
    within(fileDetails).queryByRole('button', { name: 'Use as cover' }),
  ).not.toBeInTheDocument();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Report' })).not.toBeInTheDocument(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Hero link' }));
  const details = await screen.findByRole('dialog', { name: 'Hero link' });
  fireEvent.click(within(details).getByRole('button', { name: 'Use as cover' }));
  expect(await within(details).findByRole('button', { name: 'Downloading image…' })).toBeDisabled();
  finishCover(reply(project));
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  const call = fetcher.mock.calls.find(([path]) => String(path).endsWith('/use-as-cover'));
  expect(call?.[1]?.method).toBe('POST');
});
it('shows a clear cover error and hides the action from readers', async () => {
  fetcher = vi.fn(async (path, options) => {
    if (path === '/api/settings/upload') return reply(DEFAULT_UPLOAD_SETTINGS);
    if (path === `/api/projects/${id}/assets`) return reply({ items: [linkRow] });
    if (options?.method === 'POST')
      return reply({ error: { code: 'INVALID_COVER', message: 'x' } }, 400);
    throw new Error(`Unexpected request ${String(path)}`);
  });
  vi.stubGlobal('fetch', fetcher);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Report' }));
  const details = await screen.findByRole('dialog', { name: 'Report' });
  fireEvent.click(within(details).getByRole('button', { name: 'Use as cover' }));
  expect(
    await screen.findByText(/must point directly to a public PNG, JPEG, GIF or WebP image/),
  ).toBeInTheDocument();
  expect(toast.success).not.toHaveBeenCalled();
  cleanup();
  mount({ ...project, myLevel: 'read' });
  expect(await screen.findByText('Report')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Report' }));
  const readOnly = await screen.findByRole('dialog', { name: 'Report' });
  expect(within(readOnly).queryByRole('button', { name: 'Use as cover' })).not.toBeInTheDocument();
});
it('hides task assets through an accessible, default-off switch', async () => {
  fetcher = vi.fn(async (path) => {
    if (path === '/api/settings/upload') return reply(DEFAULT_UPLOAD_SETTINGS);
    if (String(path).includes('/filter-options')) return reply({ tags: ['prod'] });
    if (String(path).startsWith(`/api/projects/${id}/assets`)) return reply({ items: [row] });
    if (String(path).startsWith('/api/assets')) return reply({ items: [] });
    throw new Error(`Unexpected request ${String(path)}`);
  });
  vi.stubGlobal('fetch', fetcher);
  mount(project, '/?tab=assets&prop_q=keep&note_q=keep&asset_hideTasks=junk');
  expect(await screen.findByText('Report')).toBeInTheDocument();
  const toggle = screen.getByRole('switch', { name: 'Hide task assets' });
  expect(toggle).not.toBeChecked();
  // A junk value is off, so no flag reaches the server.
  expect(requested()).toContain(`/api/projects/${id}/assets`);
  expect(requested()).toContain(`/api/projects/${id}/assets/filter-options`);

  fireEvent.click(toggle);
  await waitFor(() =>
    expect(requested()).toContain(`/api/projects/${id}/assets?hideTaskItems=true`),
  );
  expect(requested()).toContain(`/api/projects/${id}/assets/filter-options?hideTaskItems=true`);
  expect(toggle).toBeChecked();
  expect(urlParams()).toEqual({
    tab: 'assets',
    prop_q: 'keep',
    note_q: 'keep',
    asset_hideTasks: '1',
  });
});
it('treats the asset hide flag alone as active and clears only asset params', async () => {
  fetcher = vi.fn(async (path) => {
    if (path === '/api/settings/upload') return reply(DEFAULT_UPLOAD_SETTINGS);
    if (String(path).includes('/filter-options')) return reply({ tags: [] });
    if (String(path).startsWith(`/api/projects/${id}/assets`)) return reply({ items: [] });
    throw new Error(`Unexpected request ${String(path)}`);
  });
  vi.stubGlobal('fetch', fetcher);
  mount(project, '/?tab=assets&asset_hideTasks=1&note_q=keep');
  expect(await screen.findByText('No assets match the filters')).toBeInTheDocument();
  expect(screen.getByRole('switch', { name: 'Hide task assets' })).toBeChecked();
  expect(requested()).toContain(`/api/projects/${id}/assets?hideTaskItems=true`);
  fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
  await waitFor(() => expect(urlParams()).toEqual({ tab: 'assets', note_q: 'keep' }));
});

it.each([
  ['image/png', true],
  ['application/pdf', true],
  ['video/mp4', true],
  ['text/markdown', true],
  ['text/plain', true],
  ['text/csv', true],
  ['application/zip', false],
])('shows the decorative lens only for the previewable type %s', async (type, shown) => {
  mockFetch({ ...row, asset: { ...row.asset, contentType: type } });
  const { container } = mount();
  await screen.findByText('Report');
  const lens = container.querySelectorAll('.lucide-zoom-in');
  expect(lens).toHaveLength(shown ? 1 : 0);
  if (!shown) {
    expect(
      screen.queryByRole('button', { name: 'Open preview of Report' }),
    ).not.toBeInTheDocument();
    return;
  }
  // Decorative, lower-right, inside the translated preview button and its hit area.
  expect(lens[0]).toHaveAttribute('aria-hidden', 'true');
  expect(lens[0]).toHaveClass('absolute', 'right-0.5', 'bottom-0.5');
  expect(screen.getByRole('button', { name: 'Open preview of Report' })).toHaveClass('relative');
});
it('shows no lens and no preview button for a link', async () => {
  mockFetch({
    ...row,
    asset: {
      ...row.asset,
      kind: 'link',
      blobPathname: null,
      contentType: null,
      sizeBytes: null,
      url: 'https://example.com/docs',
    },
  });
  const { container } = mount();
  await screen.findByText('Report');
  expect(screen.queryByRole('button', { name: 'Open preview of Report' })).not.toBeInTheDocument();
  expect(container.querySelectorAll('.lucide-zoom-in')).toHaveLength(0);
});
it('shows the uploader name or email and an Agent badge only for service identities', async () => {
  mockFetch({
    ...row,
    asset: {
      ...row.asset,
      uploader: { ...writer, name: null, email: 'agent@example.com', isService: true },
    },
  });
  mount();
  await screen.findByText('Report');
  const uploader = screen.getAllByText('agent@example.com')[0]!;
  expect(uploader).toHaveAttribute('title', 'agent@example.com');
  expect(uploader).toHaveTextContent('agent@example.com');
  expect(screen.getAllByText('Agent').length).toBeGreaterThan(0);
});
it('shows the uploader under the name and no Uploader column in the task context', async () => {
  mockFetch();
  mountTask([row]);
  expect(await screen.findByText('Report')).toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Uploader' })).not.toBeInTheDocument();
  expect(screen.getByText('Writer')).toBeInTheDocument();
  expect(screen.queryByText('Agent')).not.toBeInTheDocument();
});
it.each([
  ['true', { canRename: true }, true],
  ['false', { canRename: false }, false],
  ['absent', {}, false],
] as const)(
  'shows the Name editor only when asset.canRename is %s',
  async (_label, caps, shown) => {
    mockFetch({ ...row, asset: { ...row.asset, ...caps } });
    mount();
    await screen.findByText('Report');
    openDetails();
    const details = await screen.findByRole('dialog', { name: 'Report' });
    if (!shown) {
      expect(within(details).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
      expect(within(details).queryByLabelText('Name')).not.toBeInTheDocument();
      return;
    }
    fireEvent.click(within(details).getByRole('button', { name: 'Edit' }));
    expect(within(details).getByLabelText('Name')).toHaveValue('Report');
  },
);
it.each([
  ['true', true, true],
  ['false', false, false],
  ['absent', undefined, false],
] as const)('shows Move to project only when canMove is %s', async (_label, canMove, shown) => {
  mockFetch({ ...row, ...(canMove === undefined ? {} : { canMove }) });
  mount();
  await screen.findByText('Report');
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  if (shown) expect(within(details).getByRole('button', { name: 'Move to…' })).toBeInTheDocument();
  else expect(within(details).queryByRole('button', { name: 'Move to…' })).not.toBeInTheDocument();
});
it.each([
  ['true', true, true],
  ['false', false, false],
  ['absent', undefined, false],
] as const)(
  'shows Detach from task only when canDetach is %s',
  async (_label, canDetach, shown) => {
    mockFetch();
    const capability = canDetach === undefined ? row : { ...row, canDetach };
    mountTask([capability]);
    fireEvent.click(await screen.findByRole('button', { name: 'Report' }));
    const details = await screen.findByRole('dialog', { name: 'Report' });
    if (shown)
      expect(within(details).getByRole('button', { name: 'Detach from task' })).toBeInTheDocument();
    else
      expect(
        within(details).queryByRole('button', { name: 'Detach from task' }),
      ).not.toBeInTheDocument();
  },
);
it('hides the tags editor and Delete from a writer when the server denies them', async () => {
  mockFetch({ ...row, canUnlink: false, asset: { ...row.asset, canDelete: false } });
  mount();
  await screen.findByText('Report');
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  expect(within(details).queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
  expect(within(details).queryByRole('button', { name: 'Delete asset' })).not.toBeInTheDocument();
});
it('renames through the strict PATCH and keeps the stored filename', async () => {
  const initial = { ...row, asset: { ...row.asset, canRename: true } };
  mockFetch(initial);
  const original = fetcher.getMockImplementation()!;
  let renamed = initial;
  fetcher.mockImplementation(async (path, options) => {
    if (path === `/api/assets/${assetId}` && options?.method === 'PATCH') {
      const { name } = JSON.parse(String(options.body));
      renamed = { ...initial, asset: { ...initial.asset, name } };
      return reply({ ...renamed.asset, linkedProjectIds: [] });
    }
    if (path === `/api/projects/${id}/assets`) return reply({ items: [renamed] });
    return original(path, options);
  });
  mount();
  await screen.findByText('Report');
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  expect(within(details).getByText('report.pdf')).toBeInTheDocument();
  fireEvent.click(within(details).getByRole('button', { name: 'Edit' }));
  fireEvent.change(within(details).getByLabelText('Name'), {
    target: { value: '  Renamed report  ' },
  });
  fireEvent.click(within(details).getByRole('button', { name: 'Save' }));
  const updated = await screen.findByRole('dialog', { name: 'Renamed report' });
  const patch = fetcher.mock.calls.find(
    ([path, options]) => path === `/api/assets/${assetId}` && options?.method === 'PATCH',
  );
  expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ name: 'Renamed report' });
  // The immutable stored filename never follows the display name.
  expect(within(updated).getByText('report.pdf')).toBeInTheDocument();
});
it('Enter in the rename input saves once through PATCH and ignores an unchanged name', async () => {
  const initial = { ...row, asset: { ...row.asset, canRename: true } };
  mockFetch(initial);
  const original = fetcher.getMockImplementation()!;
  let renamed = initial;
  fetcher.mockImplementation(async (path, options) => {
    if (path === `/api/assets/${assetId}` && options?.method === 'PATCH') {
      const { name } = JSON.parse(String(options.body));
      renamed = { ...initial, asset: { ...initial.asset, name } };
      return reply({ ...renamed.asset, linkedProjectIds: [] });
    }
    if (path === `/api/projects/${id}/assets`) return reply({ items: [renamed] });
    return original(path, options);
  });
  mount();
  await screen.findByText('Report');
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  fireEvent.click(within(details).getByRole('button', { name: 'Edit' }));
  const input = within(details).getByLabelText('Name');
  expect(input).toHaveFocus();
  const patches = () =>
    fetcher.mock.calls.filter(
      ([path, options]) => path === `/api/assets/${assetId}` && options?.method === 'PATCH',
    );
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(patches()).toHaveLength(0);
  fireEvent.change(input, { target: { value: 'Enter name' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByRole('dialog', { name: 'Enter name' });
  expect(patches()).toHaveLength(1);
  expect(JSON.parse(String(patches()[0]?.[1]?.body))).toEqual({ name: 'Enter name' });
});
it('cancel restores the saved name and sends nothing; whitespace disables Save', async () => {
  mockFetch({ ...row, asset: { ...row.asset, canRename: true } });
  mount();
  await screen.findByText('Report');
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  fireEvent.click(within(details).getByRole('button', { name: 'Edit' }));
  const input = within(details).getByLabelText('Name');
  expect(input).toHaveAttribute('maxLength', '255');
  fireEvent.change(input, { target: { value: '   ' } });
  expect(within(details).getByRole('button', { name: 'Save' })).toBeDisabled();
  fireEvent.change(input, { target: { value: 'Other name' } });
  expect(within(details).getByRole('button', { name: 'Save' })).toBeEnabled();
  fireEvent.click(within(input.parentElement!).getByRole('button', { name: 'Cancel' }));
  expect(within(details).getAllByText('Report').length).toBeGreaterThan(0);
  expect(within(details).queryByLabelText('Name')).not.toBeInTheDocument();
  expect(
    fetcher.mock.calls.some(
      ([path, options]) => path === `/api/assets/${assetId}` && options?.method === 'PATCH',
    ),
  ).toBe(false);
});
it('keeps the rename draft on error and releases the guard for a retry', async () => {
  mockFetch({ ...row, asset: { ...row.asset, canRename: true } });
  const original = fetcher.getMockImplementation()!;
  let fail = true;
  fetcher.mockImplementation(async (path, options) => {
    if (path === `/api/assets/${assetId}` && options?.method === 'PATCH') {
      if (fail) {
        fail = false;
        return reply({ error: { code: 'TASK_ARCHIVED' } }, 409);
      }
      const { name } = JSON.parse(String(options.body));
      return reply({ ...row.asset, name, canRename: true, linkedProjectIds: [] });
    }
    return original(path, options);
  });
  const patches = () =>
    fetcher.mock.calls.filter(
      ([path, options]) => path === `/api/assets/${assetId}` && options?.method === 'PATCH',
    );
  mount();
  await screen.findByText('Report');
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  fireEvent.click(within(details).getByRole('button', { name: 'Edit' }));
  fireEvent.change(within(details).getByLabelText('Name'), { target: { value: 'Kept draft' } });
  fireEvent.click(within(details).getByRole('button', { name: 'Save' }));
  expect(
    await within(details).findByText(/This task is archived\. Restore it/),
  ).toBeInTheDocument();
  expect(within(details).getByLabelText('Name')).toHaveValue('Kept draft');
  expect(patches()).toHaveLength(1);
  // The failed settlement released the guard: the same draft can be submitted again.
  fireEvent.click(within(details).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(patches()).toHaveLength(2));
  await waitFor(() => expect(within(details).queryByLabelText('Name')).not.toBeInTheDocument());
});
it('sends one rename request while it is pending', async () => {
  mockFetch({ ...row, asset: { ...row.asset, canRename: true } });
  const original = fetcher.getMockImplementation()!;
  let finish: (response: Response) => void = () => {};
  fetcher.mockImplementation(async (path, options) =>
    path === `/api/assets/${assetId}` && options?.method === 'PATCH'
      ? new Promise<Response>((resolve) => (finish = resolve))
      : original(path, options),
  );
  mount();
  await screen.findByText('Report');
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  fireEvent.click(within(details).getByRole('button', { name: 'Edit' }));
  fireEvent.change(within(details).getByLabelText('Name'), { target: { value: 'Renamed' } });
  const patches = () =>
    fetcher.mock.calls.filter(
      ([path, options]) => path === `/api/assets/${assetId}` && options?.method === 'PATCH',
    );
  // Regression for the confirmed counterexample: the second click lands before the pending
  // state is rendered, so only a synchronous guard can prevent the duplicate PATCH.
  fireEvent.click(within(details).getByRole('button', { name: 'Save' }));
  fireEvent.click(within(details).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(within(details).getByLabelText('Name')).toBeDisabled();
  fireEvent.click(within(details).getByRole('button', { name: 'Save' }));
  expect(patches()).toHaveLength(1);
  finish(reply({ ...row.asset, name: 'Renamed', canRename: true, linkedProjectIds: [] }));
  await waitFor(() => expect(within(details).queryByLabelText('Name')).not.toBeInTheDocument());
  // A successful settlement releases the guard for a later intended rename.
  fireEvent.click(within(details).getByRole('button', { name: 'Edit' }));
  fireEvent.change(within(details).getByLabelText('Name'), {
    target: { value: 'Second rename' },
  });
  fireEvent.click(within(details).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(patches()).toHaveLength(2));
  finish(reply({ ...row.asset, name: 'Second rename', canRename: true, linkedProjectIds: [] }));
  await waitFor(() => expect(within(details).queryByLabelText('Name')).not.toBeInTheDocument());
});
it.each([null, `assets/${assetId}/`])(
  'shows an explicit unavailable filename instead of crashing or inventing one (%s)',
  async (blobPathname) => {
    mockFetch({ ...row, asset: { ...row.asset, blobPathname } });
    mount();
    await screen.findByRole('button', { name: 'Report' });
    openDetails();
    const details = await screen.findByRole('dialog', { name: 'Report' });
    expect(within(details).getByText('Filename unavailable.')).toBeInTheDocument();
    expect(within(details).queryByText('report.pdf')).not.toBeInTheDocument();
  },
);
it('shows no Filename field for a link', async () => {
  mockFetch({
    ...row,
    asset: {
      ...row.asset,
      kind: 'link',
      blobPathname: null,
      contentType: null,
      sizeBytes: null,
      url: 'https://example.com/docs',
    },
  });
  mount();
  await screen.findByRole('button', { name: 'Report' });
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  expect(within(details).queryByText('Filename')).not.toBeInTheDocument();
});
it('renders hostile names as text, keeps the full title and never parses markup', async () => {
  const name = `<img src=x onerror="alert(1)"> \u202e${'x'.repeat(220)}`.slice(0, 255);
  mockFetch({ ...row, asset: { ...row.asset, name } });
  mount();
  const button = await screen.findByRole('button', { name });
  expect(button).toHaveAttribute('title', name);
  expect(button.querySelector('img')).toBeNull();
  expect(document.querySelector('img[src="x"]')).toBeNull();
  fireEvent.click(button);
  const details = await screen.findByRole('dialog', { name });
  expect(within(details).getAllByText(name).length).toBeGreaterThan(0);
});
it('moves only with canMove through the existing project-asset endpoint', async () => {
  const otherId = '00000000-0000-4000-8000-0000000000f1';
  mockFetch({ ...row, canMove: true });
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, options) => {
    if (path === '/api/projects')
      return reply({
        items: [
          {
            id: otherId,
            name: 'Other project',
            description: null,
            status: 'active',
            cover: null,
            parent: null,
            todoCount: 0,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          },
        ],
      });
    if (path === `/api/project-assets/${linkId}/move` && options?.method === 'POST')
      return reply(row);
    return original(path, options);
  });
  mount();
  await screen.findByText('Report');
  openDetails();
  const details = await screen.findByRole('dialog', { name: 'Report' });
  fireEvent.click(within(details).getByRole('button', { name: 'Move to…' }));
  const move = await screen.findByRole('dialog', { name: 'Move Report to another project' });
  fireEvent.click(within(move).getByRole('combobox', { name: 'Destination project' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Other project' }));
  fireEvent.click(within(move).getByRole('button', { name: 'Move' }));
  const call = await waitFor(() => {
    const found = fetcher.mock.calls.find(
      ([path, options]) =>
        path === `/api/project-assets/${linkId}/move` && options?.method === 'POST',
    );
    expect(found).toBeDefined();
    return found!;
  });
  expect(JSON.parse(String(call[1]?.body))).toEqual({ projectId: otherId });
});
it('detaches from a task with the exact link endpoint and non-destructive copy', async () => {
  mockFetch();
  const detach = { ...row, canDetach: true };
  mountTask([detach]);
  fireEvent.click(await screen.findByRole('button', { name: 'Report' }));
  const details = await screen.findByRole('dialog', { name: 'Report' });
  fireEvent.click(within(details).getByRole('button', { name: 'Detach from task' }));
  const confirm = await screen.findByRole('alertdialog', { name: 'Detach Report from this task?' });
  expect(
    within(confirm).getByText('The asset stays in its project with the same tags and permissions.'),
  ).toBeInTheDocument();
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  fireEvent.click(within(confirm).getByRole('button', { name: 'Detach from task' }));
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some(
        ([path, init]) => path === `/api/project-assets/${linkId}` && init?.method === 'DELETE',
      ),
    ).toBe(true),
  );
  const call = fetcher.mock.calls.find(
    ([path, init]) => path === `/api/project-assets/${linkId}` && init?.method === 'DELETE',
  );
  expect(call?.[1]?.body).toBeUndefined();
  expect(fetcher.mock.calls.some(([path]) => path === `/api/assets/${assetId}`)).toBe(false);
});
it('shows a detach refusal as an error, never as success', async () => {
  mockFetch();
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, options) =>
    options?.method === 'DELETE'
      ? reply({ error: { code: 'ASSET_ASSOCIATION_CONFLICT' } }, 409)
      : original(path, options),
  );
  const detach = { ...row, canDetach: true };
  mountTask([detach]);
  fireEvent.click(await screen.findByRole('button', { name: 'Report' }));
  const details = await screen.findByRole('dialog', { name: 'Report' });
  fireEvent.click(within(details).getByRole('button', { name: 'Detach from task' }));
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Detach from task',
    }),
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This file has another association. Resolve it before retrying.',
  );
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  // Cancelling the refusal returns to the still-open details, never a success state.
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(screen.getByRole('dialog', { name: 'Report' })).toBeInTheDocument();
});
