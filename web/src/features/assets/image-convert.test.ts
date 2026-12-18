import { afterEach, expect, it, vi } from 'vitest';
import { convertImage, pickAuto, type ImageFormat } from './image-convert';

const toPng = async (blob: Blob) => (await convertImage(blob, ['png']))?.blob ?? null;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = () => new Blob([new Uint8Array(SIGNATURE)], { type: 'image/png' });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function stub(width = 2, height = 2) {
  const bitmap = { width, height, close: vi.fn() };
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => bitmap),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(png()));
  return bitmap;
}
it('keeps a real PNG untouched without decoding', async () => {
  const decode = vi.fn();
  vi.stubGlobal('createImageBitmap', decode);
  const input = png();
  expect(await toPng(input)).toBe(input);
  expect(decode).not.toHaveBeenCalled();
});
it('re-encodes a decodable image and releases the bitmap', async () => {
  const bitmap = stub();
  const out = await toPng(new Blob(['x'], { type: 'image/jpeg' }));
  expect(out?.type).toBe('image/png');
  expect(bitmap.close).toHaveBeenCalled();
});
it('treats PNG-typed data without the signature as an image to decode, not as a PNG', async () => {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => {
      throw new Error('bad');
    }),
  );
  expect(await toPng(new Blob(['not png'], { type: 'image/png' }))).toBeNull();
});
it.each([
  ['a non-image type', () => stub(), new Blob(['x'], { type: 'text/plain' })],
  ['an empty bitmap', () => stub(0, 0), new Blob(['x'], { type: 'image/jpeg' })],
])('rejects %s', async (_label, setup, input) => {
  setup();
  expect(await toPng(input)).toBeNull();
});
it('rejects when the canvas cannot encode a PNG', async () => {
  stub();
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(null));
  expect(await toPng(new Blob(['x'], { type: 'image/jpeg' }))).toBeNull();
});

const sized = (format: ImageFormat, size: number) => ({
  blob: new Blob([new Uint8Array(size)]),
  format,
});
it.each([
  ['PNG when no lossy result is at least 3x smaller', [sized('png', 90), sized('webp', 31)], 'png'],
  [
    'the smallest lossy result when it is 3x smaller',
    [sized('png', 90), sized('jpg', 30), sized('webp', 20)],
    'webp',
  ],
  ['the smallest lossy result without PNG', [sized('jpg', 50), sized('webp', 60)], 'jpg'],
  ['PNG when no lossy format could be encoded', [sized('png', 90)], 'png'],
] as const)('auto picks %s', (_label, results, expected) => {
  expect(pickAuto([...results])?.format).toBe(expected);
});
it('encodes every format with its own type, white-filling JPEG, and keeps a source PNG', async () => {
  stub();
  const fill = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
    fillRect: fill,
  } as never);
  const sizes = { 'image/jpeg': 5, 'image/webp': 4 } as Record<string, number>;
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) =>
    done(new Blob([new Uint8Array(sizes[type!] ?? 0)], { type })),
  );
  const input = new Blob([new Uint8Array([...SIGNATURE, ...new Uint8Array(92)])], {
    type: 'image/png',
  });
  expect(await convertImage(input, ['jpg'])).toMatchObject({ format: 'jpg' });
  expect(fill).toHaveBeenCalledTimes(1);
  expect((await convertImage(input, ['png', 'jpg', 'webp']))?.format).toBe('webp');
  expect((await convertImage(input, ['png']))?.blob).toBe(input);
});
it('drops a format the browser cannot encode (it falls back to PNG)', async () => {
  stub();
  expect(await convertImage(new Blob(['x'], { type: 'image/jpeg' }), ['webp'])).toBeNull();
  expect(
    (await convertImage(new Blob(['x'], { type: 'image/jpeg' }), ['png', 'webp']))?.format,
  ).toBe('png');
});
