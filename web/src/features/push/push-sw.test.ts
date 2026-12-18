// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const PUBLIC_DIR = fileURLToPath(new URL('../../../public', import.meta.url));
const LOCALES_DIR = fileURLToPath(new URL('../../i18n/locales', import.meta.url));
const workerSource = readFileSync(`${PUBLIC_DIR}/push-sw.js`, 'utf8');

function localeMessages(locale: string) {
  const resource = JSON.parse(readFileSync(`${LOCALES_DIR}/${locale}/push.json`, 'utf8'));
  return {
    title: resource.worker.title,
    body: resource.worker.body,
    events: resource.worker.events,
  };
}

/** The block is a plain object literal, which Prettier may reformat after generation. */
function embeddedMessages(): Record<
  string,
  { title: string; body: string; events: Record<string, string> }
> {
  const match = /var MESSAGES = (\{[\s\S]*?\n\});/.exec(workerSource);
  if (!match) throw new Error('MESSAGES block not found');
  return new Function(`return (${match[1]});`)() as Record<
    string,
    { title: string; body: string; events: Record<string, string> }
  >;
}

const BINDING = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';

/** Execute the shipped worker, replacing only the IndexedDB boundary, not its handlers. */
function workerHarness(fetcher?: (url: string, options: RequestInit) => Promise<Response>) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const shown: unknown[] = [];
  const context = createContext({
    URL,
    Date,
    Promise,
    fetch: fetcher,
    AbortController,
    setTimeout,
    clearTimeout,
    self: {
      addEventListener: (name: string, handler: (event: unknown) => void) => {
        handlers[name] = handler;
      },
      registration: {
        showNotification: async (...args: unknown[]) => {
          shown.push(args);
        },
      },
      location: { origin: 'https://push.test.invalid' },
    },
  });
  runInContext(workerSource, context);
  runInContext(
    `activeBinding = () => Promise.resolve('${BINDING}'); isDuplicate = () => Promise.resolve(false);`,
    context,
  );
  return {
    shown,
    context,
    async push(expiresAt: string, locale = 'en') {
      let pending: Promise<unknown> | undefined;
      handlers.push!({
        data: {
          text: () =>
            JSON.stringify({
              v: 1,
              notificationId: EVENT_ID,
              bindingId: BINDING,
              expiresAt,
              locale,
            }),
        },
        waitUntil: (value: Promise<unknown>) => {
          pending = value;
        },
      });
      await pending;
    },
  };
}

describe('push service worker', () => {
  it('never displays an already expired payload', async () => {
    const worker = workerHarness();
    await worker.push(new Date(Date.now() - 1000).toISOString());
    expect(worker.shown).toHaveLength(0);
  });

  it('displays an unexpired payload for the active binding', async () => {
    const worker = workerHarness();
    await worker.push(new Date(Date.now() + 60_000).toISOString());
    expect(worker.shown).toHaveLength(1);
  });

  it('rechecks expiry after asynchronous dedup work before showing a notification', async () => {
    const worker = workerHarness();
    const expiry = Date.now() + 60_000;
    const advance = expiry + 1;
    runInContext(
      `isDuplicate = () => { Date = class extends Date { static now() { return ${advance}; } }; return Promise.resolve(false); };`,
      worker.context,
    );
    await worker.push(new Date(expiry).toISOString());
    expect(worker.shown).toHaveLength(0);
  });

  it.each(['en', 'it'])(
    'shows only each known event type in %s without private contents',
    async (locale) => {
      const messages = localeMessages(locale);
      for (const [type, label] of Object.entries(messages.events)) {
        const fetcher = vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                id: EVENT_ID,
                type,
                title: 'PRIVATE TASK TITLE',
                actor: { email: 'private@example.test' },
              }),
            ),
        );
        const worker = workerHarness(fetcher);
        await worker.push(new Date(Date.now() + 60_000).toISOString(), locale);
        expect(worker.shown).toHaveLength(1);
        expect(worker.shown[0]).toEqual([messages.title, expect.objectContaining({ body: label })]);
        expect(JSON.stringify(worker.shown)).not.toMatch(/PRIVATE TASK TITLE|private@example/);
        expect(fetcher).toHaveBeenCalledWith(
          `https://push.test.invalid/api/notifications/${EVENT_ID}`,
          expect.objectContaining({
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
          }),
        );
      }
    },
  );

  it.each([401, 404, 503])('falls back to generic text for API status %s', async (status) => {
    const worker = workerHarness(async () => new Response('{}', { status }));
    await worker.push(new Date(Date.now() + 60_000).toISOString());
    expect(worker.shown[0]).toEqual([
      'Prismage',
      expect.objectContaining({ body: 'New activity is available' }),
    ]);
  });

  it.each([
    { id: EVENT_ID, type: 'unknown' },
    { id: 'different-id', type: 'task_assigned' },
    { id: EVENT_ID, type: 'constructor' },
  ])('uses generic text for an unexpected resolver response %j', async (response) => {
    const worker = workerHarness(async () => new Response(JSON.stringify(response)));
    await worker.push(new Date(Date.now() + 60_000).toISOString());
    expect(worker.shown[0]).toEqual([
      'Prismage',
      expect.objectContaining({ body: 'New activity is available' }),
    ]);
  });

  it('uses generic text on network failure without exposing the error', async () => {
    const worker = workerHarness(async () => {
      throw new Error('PRIVATE ENDPOINT');
    });
    await worker.push(new Date(Date.now() + 60_000).toISOString());
    expect(worker.shown[0]).toEqual([
      'Prismage',
      expect.objectContaining({ body: 'New activity is available' }),
    ]);
    expect(JSON.stringify(worker.shown)).not.toContain('PRIVATE ENDPOINT');
  });

  it('bounds API lookup time and still shows a generic notification', async () => {
    vi.useFakeTimers();
    try {
      const worker = workerHarness(
        (_url, options) =>
          new Promise((_resolve, reject) => {
            options.signal!.addEventListener('abort', () => reject(new Error('aborted')), {
              once: true,
            });
          }),
      );
      const pending = worker.push(new Date(Date.now() + 60_000).toISOString());
      await vi.advanceTimersByTimeAsync(3000);
      await pending;
      expect(worker.shown[0]).toEqual([
        'Prismage',
        expect.objectContaining({ body: 'New activity is available' }),
      ]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes its generic strings from the shipped locale resources', () => {
    expect(embeddedMessages()).toEqual({
      en: localeMessages('en'),
      it: localeMessages('it'),
    });
  });

  it('has no fetch/offline caching and keeps the payload strict and bounded', () => {
    expect(workerSource).not.toMatch(/addEventListener\(\s*'fetch'/);
    expect(workerSource).not.toMatch(/caches\./);
    expect(workerSource).toMatch(/var DEDUP_LIMIT = 100;/);
    expect(workerSource).toMatch(/var MAX_PAYLOAD_LENGTH = 2048;/);
    expect(workerSource).toMatch(
      /var PAYLOAD_KEYS = \['v', 'notificationId', 'bindingId', 'expiresAt', 'locale'\];/,
    );
    expect(workerSource).toMatch(/renotify: false/);
    expect(workerSource).toMatch(/tag: payload\.bindingId \+ ':' \+ payload\.notificationId/);
  });

  it('links clicks to a same-origin notification URL and keeps a public icon', () => {
    expect(workerSource).toMatch(
      /new URL\('\/\?notification=' \+ notificationId, self\.location\.origin\)/,
    );
    expect(workerSource).toMatch(/var ICON = '\/icon-192\.png';/);
    expect(existsSync(`${PUBLIC_DIR}/icon-192.png`)).toBe(true);
    expect(existsSync(`${PUBLIC_DIR}/icon-512.png`)).toBe(true);
  });

  it('ships an installable manifest scoped to the whole app', () => {
    const manifest = JSON.parse(readFileSync(`${PUBLIC_DIR}/manifest.webmanifest`, 'utf8'));
    expect(manifest).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone' });
    expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual([
      '192x192',
      '512x512',
    ]);
  });
});
