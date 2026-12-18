export type TextExcerpt = {
  text: string;
  /** The file was longer than `maxBytes`; only its start is returned. */
  truncated: boolean;
};

/** Content that is not valid UTF-8: the preview shows a fallback instead of mojibake. */
export class UndecodableError extends Error {}

/**
 * Reads at most `maxBytes` of a response body and decodes it as strict UTF-8 (a BOM is dropped).
 * Stops reading as soon as the limit is reached, so a huge file is never fully downloaded. A
 * multi-byte character cut by the limit is dropped, not reported as invalid.
 */
export async function readTextExcerpt(response: Response, maxBytes: number): Promise<TextExcerpt> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const reader = response.body?.getReader();
  let text = '';
  let received = 0;
  let truncated = false;
  try {
    if (!reader) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      truncated = bytes.length > maxBytes;
      text = decoder.decode(truncated ? bytes.slice(0, maxBytes) : bytes, { stream: truncated });
    } else
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          text += decoder.decode();
          break;
        }
        const room = maxBytes - received;
        const chunk = value.length > room ? value.slice(0, room) : value;
        received += chunk.length;
        truncated = value.length > room;
        // Streaming keeps an incomplete trailing sequence pending instead of failing on it.
        text += decoder.decode(chunk, { stream: true });
        if (truncated) break;
      }
  } catch (error) {
    if (error instanceof TypeError) throw new UndecodableError();
    throw error;
  } finally {
    // The remaining body is not needed; cancelling is best effort.
    void reader?.cancel().catch(() => undefined);
  }
  return { text: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, truncated };
}
