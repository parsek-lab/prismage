import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_UPLOAD_SETTINGS, type AssetDetail } from 'shared';
vi.mock('@vercel/blob/client', () => ({ put: vi.fn(async () => ({})) }));
import { put } from '@vercel/blob/client';
import { Client, parse, type IO } from '../context';
import { assets } from './assets';
import { settings } from './settings';

const id = '00000000-0000-4000-8000-000000000001';
const projectId = '00000000-0000-4000-8000-000000000002';
const linkId = '00000000-0000-4000-8000-000000000003';
const secret = `pmg_${'a'.repeat(43)}`;
const baseAsset = {
  id,
  kind: 'file' as const,
  status: 'ready' as const,
  name: 'report.pdf',
  blobPathname: `assets/${id}/report.pdf`,
  url: null,
  contentType: 'application/pdf',
  sizeBytes: 4,
  uploader: { id, name: 'Writer', email: 'writer@example.com', avatarUrl: null },
  createdAt: '2026-01-01T00:00:00.000Z',
  canDelete: true,
};
const asset: AssetDetail = { ...baseAsset, linkedProjectIds: [projectId] };
const link = {
  id: linkId,
  projectId,
  projectName: 'Project',
  asset: baseAsset,
  createdBy: id,
  createdAt: '2026-01-01T00:00:00.000Z',
  tags: ['prod'],
  teamOverride: false,
  teams: [],
  canUnlink: true,
  canRemove: false,
  taskOwned: false,
  task: null,
  canDetach: false,
  canMove: true,
};
let directory: string;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
let io: IO;
const reply = (data: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(data), { status });
function client(argv: string[]) {
  return new Client({ url: 'https://example.test', token: secret }, parse(argv), io, fetcher);
}
async function command(argv: string[]) {
  const c = client(argv);
  return assets(c, c.args);
}
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'prismage-assets-cli-'));
  io = {
    out: vi.fn(),
    err: vi.fn(),
    stdin: async () => '',
    secret: async () => '',
    isTTY: false,
    confirm: vi.fn(async () => true),
    choose: async () => 'cancel' as const,
    sleep: async () => {},
    openBrowser: async () => {},
  };
  fetcher = vi.fn(async () => reply({ items: [] }));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
  vi.clearAllMocks();
});

it('lists, searches, reads projects, creates links and links existing assets through the API', async () => {
  fetcher.mockImplementation(async (url) => {
    const path = String(url);
    return path.includes('/api/assets/') ? reply(asset) : reply({ items: [] });
  });
  await command(['assets', 'list', '--q', 'report']);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain('/api/assets?q=report');
  await command(['assets', 'project', projectId]);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain(`/api/projects/${projectId}/assets`);
  await command(['assets', 'project', projectId, '--tag', ' Prod ']);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain(
    `/api/projects/${projectId}/assets?tag=prod`,
  );
  await command(['assets', 'show', id]);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain(`/api/assets/${id}`);
  fetcher.mockImplementation(async () => reply(link));
  await command(['assets', 'add-link', projectId, 'https://example.com', '--name', 'Docs']);
  expect(JSON.parse(fetcher.mock.calls.at(-1)?.[1]?.body as string)).toEqual({
    kind: 'link',
    name: 'Docs',
    url: 'https://example.com',
  });
  await command(['assets', 'link', projectId, id]);
  expect(JSON.parse(fetcher.mock.calls.at(-1)?.[1]?.body as string)).toEqual({
    kind: 'existing',
    assetId: id,
  });
});
it('renames an asset by its display name through the API', async () => {
  fetcher.mockResolvedValue(reply(asset));
  const result = await command(['assets', 'rename', id, '--name', ' Quarter report ']);
  const call = fetcher.mock.calls.at(-1);
  expect(String(call?.[0])).toContain(`/api/assets/${id}`);
  expect(call?.[1]?.method).toBe('PATCH');
  expect(JSON.parse(call?.[1]?.body as string)).toEqual({ name: 'Quarter report' });
  expect(result).toEqual(asset);
  const calls = fetcher.mock.calls.length;
  await expect(command(['assets', 'rename', id])).rejects.toThrow('Expected --name');
  await expect(command(['assets', 'rename', id, '--name', '   '])).rejects.toThrow();
  await expect(command(['assets', 'rename', 'bad', '--name', 'x'])).rejects.toThrow();
  expect(fetcher.mock.calls).toHaveLength(calls);
});
it('replaces a link tag list and validates tag input', async () => {
  fetcher.mockResolvedValue(reply(link));
  await command(['assets', 'tags', id, '--tag', ' Prod ', '--tag', 'api', '--tag', 'prod']);
  const call = fetcher.mock.calls.at(-1);
  expect(String(call?.[0])).toContain(`/api/project-assets/${id}`);
  expect(call?.[1]?.method).toBe('PATCH');
  expect(JSON.parse(call?.[1]?.body as string)).toEqual({ tags: ['prod', 'api'] });
  const calls = fetcher.mock.calls.length;
  await expect(command(['assets', 'tags', id])).rejects.toThrow('Expected at least one --tag');
  await expect(command(['assets', 'tags', 'bad', '--tag', 'a'])).rejects.toThrow();
  await expect(command(['assets', 'tags', id, '--tag', 'a', '--yes'])).rejects.toThrow(
    'Unsupported flag',
  );
  await expect(command(['assets', 'tags', id, '--tag', 't'.repeat(51)])).rejects.toThrow();
  expect(fetcher.mock.calls).toHaveLength(calls);
});
it('detaches a task link without confirmation, keeps delete destructive, and still rejects invalid input', async () => {
  fetcher.mockResolvedValue(reply(null, 204));
  await command(['assets', 'detach', linkId]);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain(`/api/project-assets/${linkId}`);
  expect(fetcher.mock.calls.at(-1)?.[1]?.method).toBe('DELETE');
  expect(vi.mocked(io.confirm)).not.toHaveBeenCalled();
  // Deprecated alias: same non-destructive request, --yes accepted as a no-op.
  await command(['assets', 'unlink', linkId, '--yes']);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain(`/api/project-assets/${linkId}`);
  expect(vi.mocked(io.confirm)).not.toHaveBeenCalled();
  expect(String(vi.mocked(io.err).mock.calls.at(-1)?.[0])).toContain('DEPRECATED');
  await expect(command(['assets', 'detach', linkId, '--yes'])).rejects.toThrow('Unsupported flag');
  await expect(command(['assets', 'delete', id])).rejects.toThrow(
    'Confirmation requires a terminal',
  );
  await command(['assets', 'delete', id, '--yes']);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain(`/api/assets/${id}`);
  // --yes is the confirmation itself, so the terminal prompt is not reached.
  expect(vi.mocked(io.confirm)).not.toHaveBeenCalled();
  await expect(command(['assets', 'visibility', id, 'private', '--yes'])).rejects.toThrow();
  await expect(command(['assets', 'show', 'bad'])).rejects.toThrow();
  await expect(
    command(['assets', 'add-link', projectId, 'javascript:alert(1)', '--name', 'Bad']),
  ).rejects.toThrow();
  await expect(command(['assets', 'list', '--name', 'unused'])).rejects.toThrow('Unsupported flag');
});
it('uploads with a scoped client token, then completes using the pathname UUID', async () => {
  const path = join(directory, 'report.pdf');
  await writeFile(path, 'file');
  fetcher.mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/settings/upload')) return reply(DEFAULT_UPLOAD_SETTINGS);
    if (path.endsWith('/pathname')) return reply({ pathname: asset.blobPathname });
    if (path.endsWith('/upload-token')) return reply({ clientToken: 'scoped-upload-token' });
    return reply(link);
  });
  await command(['assets', 'upload', projectId, path]);
  expect(put).toHaveBeenCalledWith(asset.blobPathname, expect.any(Blob), {
    access: 'private',
    token: 'scoped-upload-token',
    contentType: 'application/pdf',
    multipart: false,
  });
  const tokenRequest = fetcher.mock.calls.find(([url]) => String(url).endsWith('/upload-token'));
  expect(JSON.parse(tokenRequest?.[1]?.body as string)).toEqual({
    type: 'blob.generate-client-token',
    payload: {
      pathname: asset.blobPathname,
      multipart: false,
      clientPayload: JSON.stringify({ projectId, name: 'report.pdf' }),
    },
  });
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain(`/api/assets/${id}/complete`);
  expect(fetcher.mock.calls.every(([, options]) => options?.redirect === 'error')).toBe(true);
  expect(io.err).not.toHaveBeenCalled();
});
it('uploads .txt and .csv files with their text content types', async () => {
  fetcher.mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/settings/upload')) return reply(DEFAULT_UPLOAD_SETTINGS);
    if (path.endsWith('/pathname')) return reply({ pathname: asset.blobPathname });
    if (path.endsWith('/upload-token')) return reply({ clientToken: 'scoped-upload-token' });
    return reply(link);
  });
  for (const [name, contentType] of [
    ['notes.txt', 'text/plain'],
    ['data.csv', 'text/csv'],
  ] as const) {
    const path = join(directory, name);
    await writeFile(path, 'a,b');
    await command(['assets', 'upload', projectId, path]);
    expect(put).toHaveBeenLastCalledWith(
      asset.blobPathname,
      expect.any(Blob),
      expect.objectContaining({ contentType }),
    );
  }
});
it('rejects disallowed/oversize uploads before requesting a token', async () => {
  const path = join(directory, 'report.pdf');
  await writeFile(path, 'too long');
  fetcher.mockResolvedValue(reply({ maxBytes: 1, allowedTypes: ['application/pdf'] }));
  await expect(command(['assets', 'upload', projectId, path])).rejects.toThrow(
    'exceeds upload limits',
  );
  expect(put).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('downloads large-file redirects without credentials, never overwrites, emits only safe JSON', async () => {
  const destination = join(directory, 'download.pdf');
  const signedUrl = 'https://blob.invalid/file?signed=secret';
  fetcher.mockImplementation(async (url) => {
    if (String(url).endsWith('/download'))
      return new Response(null, { status: 302, headers: { Location: signedUrl } });
    if (String(url) === signedUrl) return new Response('file');
    return reply(asset);
  });
  const c = client(['assets', 'download', id, destination, '--json']);
  await assets(c, c.args);
  expect(await readFile(destination, 'utf8')).toBe('file');
  if (process.platform !== 'win32') expect((await stat(destination)).mode & 0o777).toBe(0o600);
  const apiCall = fetcher.mock.calls.find(([url]) => String(url).endsWith('/download'));
  expect(new Headers(apiCall?.[1]?.headers).get('Authorization')).toBe(`Bearer ${secret}`);
  // The first-party binary request opts into the asset contract like every other API call.
  expect(new Headers(apiCall?.[1]?.headers).get('X-Prismage-Asset-Contract')).toBe('1');
  expect(apiCall?.[1]?.redirect).toBe('manual');
  const blobCall = fetcher.mock.calls.find(([url]) => String(url) === signedUrl);
  expect(blobCall?.[1]?.headers).toBeUndefined();
  expect(blobCall?.[1]?.redirect).toBe('error');
  expect(JSON.parse(c.lastJson!)).toEqual({ id, path: destination, sizeBytes: 4 });
  expect(c.lastJson).not.toContain('signed');
  expect(io.err).not.toHaveBeenCalled();
  await expect(command(['assets', 'download', id, destination])).rejects.toThrow(
    'never overwritten',
  );
  expect(await readFile(destination, 'utf8')).toBe('file');
});
it('removes only the newly-created partial file when a download fails', async () => {
  const destination = join(directory, 'partial.pdf');
  fetcher.mockImplementation(async (url) =>
    String(url).endsWith('/download')
      ? new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error('interrupted'));
            },
          }),
        )
      : reply(asset),
  );
  await expect(command(['assets', 'download', id, destination])).rejects.toThrow(
    'partial file was removed',
  );
  await expect(stat(destination)).rejects.toThrow();
});
it('gets and validates full admin upload settings', async () => {
  let c = client(['settings', 'upload']);
  await settings(c, c.args);
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain('/api/settings/upload');
  c = client(['settings', 'set-upload', '100', 'image/png', 'text/markdown']);
  await settings(c, c.args);
  expect(JSON.parse(fetcher.mock.calls.at(-1)?.[1]?.body as string)).toEqual({
    maxBytes: 100,
    allowedTypes: ['image/png', 'text/markdown'],
  });
  c = client(['settings', 'set-upload', '0']);
  await expect(settings(c, c.args)).rejects.toThrow();
  c = client(['settings', 'set-upload', '100', 'text/html']);
  await expect(settings(c, c.args)).rejects.toThrow();
});
