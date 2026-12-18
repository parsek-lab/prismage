import { expect, it } from 'vitest';
import { readTextExcerpt, UndecodableError } from './text-excerpt';

const bytes = (text: string) => new TextEncoder().encode(text);
const stream = (...chunks: Uint8Array[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
  );

it('decodes UTF-8 and strips a BOM', async () => {
  const body = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('héllo ✓')]);
  expect(await readTextExcerpt(new Response(body), 1000)).toEqual({
    text: 'héllo ✓',
    truncated: false,
  });
});

it('reads at most the limit and reports truncation', async () => {
  const result = await readTextExcerpt(stream(bytes('abcdef'), bytes('ghij')), 8);
  expect(result).toEqual({ text: 'abcdefgh', truncated: true });
  expect((await readTextExcerpt(new Response('abcdefgh'), 8)).truncated).toBe(false);
});

it('stops pulling the body once the limit is reached', async () => {
  let pulls = 0;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(bytes('x'.repeat(100)));
      },
    }),
  );
  const result = await readTextExcerpt(response, 250);
  expect(result.truncated).toBe(true);
  expect(result.text).toHaveLength(250);
  expect(pulls).toBeLessThan(10);
});

it('drops a multi-byte character cut by the limit instead of failing', async () => {
  // "é" is two bytes: a limit of 3 cuts the second one.
  expect(await readTextExcerpt(new Response(bytes('abé')), 3)).toEqual({
    text: 'ab',
    truncated: true,
  });
  expect(await readTextExcerpt(stream(bytes('ab'), bytes('é')), 3)).toEqual({
    text: 'ab',
    truncated: true,
  });
});

it('decodes a character split across chunks', async () => {
  const [first, second] = [new Uint8Array([0xc3]), new Uint8Array([0xa9])];
  expect((await readTextExcerpt(stream(first!, second!), 100)).text).toBe('é');
});

it('rejects bytes that are not UTF-8', async () => {
  await expect(
    readTextExcerpt(new Response(new Uint8Array([0x61, 0xff, 0xfe, 0x62])), 100),
  ).rejects.toBeInstanceOf(UndecodableError);
});

it('returns empty text for an empty body', async () => {
  expect(await readTextExcerpt(new Response(''), 100)).toEqual({ text: '', truncated: false });
});
