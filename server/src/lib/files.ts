import { BlobNotFoundError, del, get, head, issueSignedToken, presignUrl, put } from '@vercel/blob';
import { z } from 'zod';
import { ApiError } from './errors';

export interface FileMetadata {
  pathname: string;
  size: number;
  contentType: string;
}
export interface FileStore {
  head(pathname: string): Promise<FileMetadata>;
  get(pathname: string, options: { access: 'private' }): Promise<ReadableStream<Uint8Array> | null>;
  /** Server-side upload (private access, no overwrite, no random suffix: the pathname is final). */
  put(pathname: string, body: Buffer, contentType: string): Promise<void>;
  del(pathname: string): Promise<void>;
  signGet(pathname: string, seconds: number): Promise<string>;
}

// Validate only when a real store operation is requested, never at startup.
export function blobToken(): string {
  const token = z.string().min(1).safeParse(process.env.BLOB_READ_WRITE_TOKEN);
  if (!token.success)
    throw new ApiError(503, 'STORAGE_NOT_CONFIGURED', {
      message: 'File storage is not configured (BLOB_READ_WRITE_TOKEN)',
    });
  return token.data;
}
export const fileStore: FileStore = {
  head: (pathname) => head(pathname, { token: blobToken() }),
  async get(pathname, options) {
    const result = await get(pathname, { ...options, token: blobToken(), useCache: false });
    return result?.statusCode === 200 ? result.stream : null;
  },
  async put(pathname, body, contentType) {
    await put(pathname, body, {
      access: 'private',
      token: blobToken(),
      contentType,
      allowOverwrite: false,
      addRandomSuffix: false,
    });
  },
  async del(pathname) {
    try {
      await del(pathname, { token: blobToken() });
    } catch (error) {
      // A retry after a successful Blob delete and failed DB transaction is safe.
      if (!(error instanceof BlobNotFoundError)) throw error;
    }
  },
  async signGet(pathname, seconds) {
    const validUntil = Date.now() + Math.min(300, Math.max(1, seconds)) * 1000;
    const signed = await issueSignedToken({
      token: blobToken(),
      pathname,
      operations: ['get'],
      validUntil,
    });
    const { presignedUrl } = await presignUrl(signed, {
      operation: 'get',
      access: 'private',
      pathname,
      validUntil,
    });
    return presignedUrl;
  },
};

export function sanitizeFilename(name: string): string {
  return (
    Array.from(name)
      .filter((char) => {
        const code = char.codePointAt(0)!;
        return (
          char !== '/' &&
          char !== '\\' &&
          code >= 32 &&
          !(code >= 127 && code <= 159) &&
          !(code >= 0xd800 && code <= 0xdfff)
        );
      })
      .join('')
      .trim()
      .slice(0, 200)
      .replace(/[\uD800-\uDBFF]$/, '') || 'file'
  );
}
/** Media types are case-insensitive: compare the lowercased type without parameters. */
export function baseContentType(contentType: string): string {
  return contentType.split(';')[0]?.trim().toLowerCase() ?? '';
}
export function isSvg(contentType: string): boolean {
  return baseContentType(contentType) === 'image/svg+xml';
}
export function contentDisposition(name: string, contentType: string): string {
  const filename = sanitizeFilename(name);
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${isSvg(contentType) ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
