import { afterEach, expect, it, vi } from 'vitest';
vi.mock('@vercel/blob', async (original) => ({
  ...(await original<typeof import('@vercel/blob')>()),
  head: vi.fn(),
  get: vi.fn(),
  del: vi.fn(),
  issueSignedToken: vi.fn(),
  presignUrl: vi.fn(),
  put: vi.fn(),
}));
import { BlobNotFoundError, del, get, head, issueSignedToken, presignUrl, put } from '@vercel/blob';
import { blobToken, contentDisposition, fileStore, sanitizeFilename } from '../lib/files';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
it('validates Blob env only when the real store is used', async () => {
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
  expect(() => blobToken()).toThrow(
    expect.objectContaining({ status: 503, code: 'STORAGE_NOT_CONFIGURED' }),
  );
  expect(() => fileStore.head('assets/test/file')).toThrow('BLOB_READ_WRITE_TOKEN');
  expect(head).not.toHaveBeenCalled();
});
it('signs private GET only, scoped to exactly one pathname for at most 300 seconds', async () => {
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'local-only-test-token');
  const pathname = 'assets/test-id/video.mp4';
  const signed = {
    delegationToken: 'delegation',
    clientSigningToken: 'signing',
    validUntil: Date.now() + 300_000,
  };
  vi.mocked(issueSignedToken).mockResolvedValue(signed);
  vi.mocked(presignUrl).mockResolvedValue({ presignedUrl: 'https://blob.invalid/signed' });
  const before = Date.now();
  expect(await fileStore.signGet(pathname, 9999)).toBe('https://blob.invalid/signed');
  const options = vi.mocked(issueSignedToken).mock.calls[0]?.[0];
  expect(options).toMatchObject({ token: 'local-only-test-token', pathname, operations: ['get'] });
  expect(options?.validUntil).toBeGreaterThanOrEqual(before + 300_000);
  expect(options?.validUntil).toBeLessThanOrEqual(Date.now() + 300_000);
  expect(presignUrl).toHaveBeenCalledWith(signed, {
    operation: 'get',
    access: 'private',
    pathname,
    validUntil: options?.validUntil,
  });
});
it('gets only private uncached streams and tolerates already-deleted objects on retry', async () => {
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'local-only-test-token');
  vi.mocked(get).mockResolvedValue(null);
  expect(await fileStore.get('assets/test/file', { access: 'private' })).toBeNull();
  expect(get).toHaveBeenCalledWith('assets/test/file', {
    token: 'local-only-test-token',
    access: 'private',
    useCache: false,
  });
  vi.mocked(del).mockRejectedValueOnce(new BlobNotFoundError());
  await expect(fileStore.del('assets/test/file')).resolves.toBeUndefined();
  vi.mocked(del).mockRejectedValueOnce(new Error('offline'));
  await expect(fileStore.del('assets/test/file')).rejects.toThrow('offline');
});
it('sanitizes Unicode filenames safely, including truncated surrogate pairs', () => {
  const filename = sanitizeFilename(`${'x'.repeat(199)}😀`);
  expect(filename).toHaveLength(199);
  expect(() => contentDisposition(filename, 'image/png')).not.toThrow();
  expect(contentDisposition('résumé.pdf', 'application/pdf')).toContain(
    "filename*=UTF-8''r%C3%A9sum%C3%A9.pdf",
  );
  expect(contentDisposition('image.svg', 'image/svg+xml; charset=utf-8')).toMatch(/^attachment;/);
});
it('puts private objects at the exact pathname without overwriting or a random suffix', async () => {
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'local-only-test-token');
  const body = Buffer.from([1, 2, 3]);
  await fileStore.put('assets/test-id/cover.png', body, 'image/png');
  expect(put).toHaveBeenCalledWith('assets/test-id/cover.png', body, {
    access: 'private',
    token: 'local-only-test-token',
    contentType: 'image/png',
    allowOverwrite: false,
    addRandomSuffix: false,
  });
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
  await expect(fileStore.put('assets/x/y.png', body, 'image/png')).rejects.toMatchObject({
    code: 'STORAGE_NOT_CONFIGURED',
  });
});
