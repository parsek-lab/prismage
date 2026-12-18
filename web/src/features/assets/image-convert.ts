const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' } as const;
export type ImageFormat = keyof typeof IMAGE_TYPES;
export type ConvertedImage = { blob: Blob; format: ImageFormat };
const LOSSY_QUALITY = 0.9;
/** Auto keeps PNG unless a lossy encoding is at least this many times smaller (photos, not screenshots). */
export const AUTO_RATIO = 3;

/** True when the blob really starts with the PNG signature and declares image/png. */
export async function isPng(blob: Blob) {
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  return blob.type === 'image/png' && PNG_SIGNATURE.every((byte, i) => head[i] === byte);
}

/** PNG keeps text and edges sharp; a lossy result wins only when it is much smaller. */
export function pickAuto(results: ConvertedImage[]): ConvertedImage | null {
  const png = results.find((r) => r.format === 'png');
  const lossy = results
    .filter((r) => r.format !== 'png')
    .sort((a, b) => a.blob.size - b.blob.size)[0];
  if (png && (!lossy || lossy.blob.size * AUTO_RATIO > png.blob.size)) return png;
  return lossy ?? null;
}

function encode(bitmap: ImageBitmap, format: ImageFormat): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d');
  if (!context) return Promise.resolve(null);
  // JPEG has no alpha channel: transparent pixels would turn black.
  if (format === 'jpg') {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(bitmap, 0, 0);
  const type = IMAGE_TYPES[format];
  // Browsers that cannot encode a type fall back to PNG: such results are discarded.
  return new Promise((done) =>
    canvas.toBlob((out) => done(out?.type === type ? out : null), type, LOSSY_QUALITY),
  );
}

/**
 * Encodes the image in each given format (a real PNG source is kept as is) and returns the only
 * result, or with several formats the {@link pickAuto} choice. Null when the data is not an image
 * the browser can decode (never trusts the declared type) or no format could be encoded.
 */
export async function convertImage(
  blob: Blob,
  formats: readonly ImageFormat[],
): Promise<ConvertedImage | null> {
  const sourcePng = await isPng(blob);
  if (formats.length === 1 && formats[0] === 'png' && sourcePng) return { blob, format: 'png' };
  if (!blob.type.startsWith('image/')) return null;
  try {
    const bitmap = await createImageBitmap(blob);
    try {
      if (bitmap.width === 0 || bitmap.height === 0) return null;
      const results: ConvertedImage[] = [];
      for (const format of formats) {
        const out = format === 'png' && sourcePng ? blob : await encode(bitmap, format);
        if (out) results.push({ blob: out, format });
      }
      return pickAuto(results);
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}
