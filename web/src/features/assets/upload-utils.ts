import { upload } from '@vercel/blob/client';
import {
  assetPathnameSchema,
  projectAssetV2Schema,
  type ProjectAssetV2,
  type UploadSettings,
} from 'shared';
import { api, ApiClientError } from '@/lib/api';

const EXTENSION_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  md: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  zip: 'application/zip',
  mp4: 'video/mp4',
};

export function uploadContentType(file: File): string {
  if (/\.md$/i.test(file.name)) return 'text/markdown';
  // Browsers report ZIP archives differently across operating systems.
  if (
    /\.zip$/i.test(file.name) &&
    [
      '',
      'application/zip',
      'application/x-zip-compressed',
      'application/x-zip',
      'application/octet-stream',
    ].includes(file.type.toLowerCase())
  )
    return 'application/zip';
  if (file.type) return file.type;
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  return EXTENSION_TYPES[extension ?? ''] ?? 'application/octet-stream';
}

/** File extensions accepted for the given allowed content types. */
export function allowedExtensions(types: readonly string[]): string[] {
  return Object.entries(EXTENSION_TYPES)
    .filter(([, type]) => types.includes(type))
    .map(([extension]) => extension);
}

/** True when the file's size and inferred type pass the upload settings. */
export function isUploadable(file: File, settings: UploadSettings): boolean {
  return (
    file.size <= settings.maxBytes &&
    settings.allowedTypes.some((allowed) => allowed === uploadContentType(file))
  );
}

/** Files above this size use the SDK multipart upload. */
export const MULTIPART_BYTES = 4 * 1024 * 1024;

/** Pathname, token and Blob transfer. Nothing is linked yet. Returns the pending asset id. */
export async function transferAsset(
  projectId: string,
  file: File,
  settings: UploadSettings,
  onProgress: (percent: number) => void = () => {},
  taskId?: string,
  signal?: AbortSignal,
): Promise<string> {
  onProgress(0);
  const contentType = uploadContentType(file);
  if (!isUploadable(file, settings)) throw new ApiClientError('VALIDATION_ERROR', 400);
  const { pathname } = assetPathnameSchema.parse(
    await api(`/projects/${projectId}/assets/pathname`, {
      method: 'POST',
      body: JSON.stringify({ name: file.name }),
      signal,
    }),
  );
  await upload(pathname, file, {
    access: 'private',
    handleUploadUrl: '/api/assets/upload-token',
    clientPayload: JSON.stringify({ projectId, name: file.name, taskId }),
    headers: { 'X-Requested-With': 'prismage' },
    contentType,
    multipart: file.size > MULTIPART_BYTES,
    onUploadProgress: ({ percentage }) => onProgress(percentage),
    abortSignal: signal,
  });
  return pathname.split('/')[1]!;
}

/** Links the transferred file; NOT_FOUND means it is no longer pending (maybe already completed). */
export async function completeAsset(
  projectId: string,
  assetId: string,
  taskId?: string,
): Promise<ProjectAssetV2> {
  return projectAssetV2Schema.parse(
    await api(`/assets/${assetId}/complete`, {
      method: 'POST',
      body: JSON.stringify({ projectId, taskId }),
    }),
  );
}

/** Replaces the link's tags. */
export async function setAssetTags(linkId: string, tags: string[]): Promise<ProjectAssetV2> {
  return projectAssetV2Schema.parse(
    await api(`/project-assets/${linkId}`, { method: 'PATCH', body: JSON.stringify({ tags }) }),
  );
}

/** Uploads a file through the standard flow (pathname, Blob, complete) and returns its link. */
export async function uploadAsset(
  projectId: string,
  file: File,
  settings: UploadSettings,
  onProgress: (percent: number) => void = () => {},
  taskId?: string,
): Promise<ProjectAssetV2> {
  const assetId = await transferAsset(projectId, file, settings, onProgress, taskId);
  return completeAsset(projectId, assetId, taskId);
}
