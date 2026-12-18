import type { Asset } from 'shared';

export const assetDownloadUrl = (assetId: string) => `/api/assets/${assetId}/download`;

/** How a stored file can be previewed; `null` when it cannot. */
export function previewKind(asset: Pick<Asset, 'kind' | 'contentType'>) {
  if (asset.kind !== 'file') return null;
  const type = asset.contentType?.split(';')[0]?.trim();
  if (type?.startsWith('image/')) return 'image';
  if (type === 'application/pdf') return 'pdf';
  if (type === 'video/mp4') return 'video';
  if (type === 'text/markdown') return 'markdown';
  if (type === 'text/plain') return 'text';
  if (type === 'text/csv') return 'csv';
  return null;
}
