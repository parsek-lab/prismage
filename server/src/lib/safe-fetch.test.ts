import { EventEmitter } from 'node:events';
import type { LookupAddress } from 'node:dns';
import type { request as httpsRequest, RequestOptions } from 'node:https';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { fetchPublicImage, isPublicAddress, publicLookup, sniffImageType } from './safe-fetch';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(32, 3)]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.alloc(4),
  Buffer.from('WEBP'),
  Buffer.alloc(8),
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

describe('isPublicAddress', () => {
  it.each([
    '0.0.0.0',
    '0.1.2.3',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '169.254.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '192.168.0.1',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fe80::1',
    'febf::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '2001:db8::1',
    '2001::1',
    '2002:7f00:1::',
    '3fff::1',
    '100::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:192.168.1.1',
    '::127.0.0.1',
    '0:0:0:0:0:ffff:7f00:1',
    '64:ff9b::7f00:1',
    '64:ff9b::a9fe:a9fe',
    'not-an-ip',
    '',
    '127.1',
  ])('rejects %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '100.63.255.255',
    '100.128.0.1',
    '172.15.255.255',
    '172.32.0.1',
    '192.0.3.1',
    '198.17.255.255',
    '198.20.0.1',
    '223.255.255.254',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
    '2a00:1450:4001:81b::200e',
    '::ffff:8.8.8.8',
    '64:ff9b::808:808',
  ])('accepts %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe('sniffImageType', () => {
  it('reads PNG, JPEG, GIF and WebP from the first bytes and refuses everything else', () => {
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(JPEG)).toBe('image/jpeg');
    expect(sniffImageType(GIF)).toBe('image/gif');
    expect(sniffImageType(Buffer.from('GIF87a....'))).toBe('image/gif');
    expect(sniffImageType(WEBP)).toBe('image/webp');
    expect(sniffImageType(SVG)).toBeNull();
    expect(sniffImageType(Buffer.from('<!doctype html>'))).toBeNull();
    expect(sniffImageType(Buffer.from('RIFF....WAVE'))).toBeNull();
    expect(sniffImageType(Buffer.alloc(0))).toBeNull();
  });
});

const addresses = (...list: string[]): LookupAddress[] =>
  list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

function runLookup(
  resolve: (hostname: string) => Promise<LookupAddress[]>,
  options: { all?: boolean } = {},
) {
  return new Promise<{ error: Error | null; address?: unknown; family?: number }>((done) =>
    publicLookup(resolve)('example.com', options, (error, address, family) =>
      done({ error, address, family }),
    ),
  );
}

describe('publicLookup', () => {
  it('hands the socket the validated address', async () => {
    const one = await runLookup(async () => addresses('93.184.216.34'));
    expect(one).toMatchObject({ error: null, address: '93.184.216.34', family: 4 });
    const all = await runLookup(async () => addresses('93.184.216.34', '2606:4700::1'), {
      all: true,
    });
    expect(all.address).toEqual(addresses('93.184.216.34', '2606:4700::1'));
  });

  it('rejects a name when any address is not public', async () => {
    for (const mixed of [
      ['93.184.216.34', '10.0.0.5'],
      ['10.0.0.5', '93.184.216.34'],
      ['93.184.216.34', '::1'],
      ['2606:4700::1', '::ffff:127.0.0.1'],
      ['93.184.216.34', '169.254.169.254'],
    ])
      expect((await runLookup(async () => addresses(...mixed))).error).toBeInstanceOf(Error);
    expect((await runLookup(async () => [])).error).toBeInstanceOf(Error);
    expect((await runLookup(() => Promise.reject(new Error('ENOTFOUND')))).error).toBeInstanceOf(
      Error,
    );
  });
});

type Script = { status?: number; headers?: Record<string, string>; body?: Readable | Buffer };
type Seen = { host: string; path: string; headers: Record<string, unknown>; connected?: string };

/**
 * A fake `https.request`: it calls the supplied `lookup` exactly as Node does before connecting,
 * and records the address that would have been used. Nothing touches the network.
 */
function fakeNetwork(
  routes: Record<string, Script | (() => Script)>,
  resolve: (hostname: string) => Promise<LookupAddress[]>,
) {
  const seen: Seen[] = [];
  const request = ((options: RequestOptions, callback: (response: never) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(): void; destroy(): void };
    const entry: Seen = {
      host: String(options.hostname),
      path: String(options.path),
      headers: (options.headers ?? {}) as Record<string, unknown>,
    };
    seen.push(entry);
    req.destroy = () => undefined;
    req.end = () => {
      (options.lookup as ReturnType<typeof publicLookup>)(entry.host, {}, (error, address) => {
        if (error) return req.emit('error', error);
        entry.connected = String(address);
        const route = routes[`${entry.host}${entry.path}`];
        if (!route) return req.emit('error', new Error('ECONNREFUSED'));
        const script = typeof route === 'function' ? route() : route;
        const body = script.body ?? Buffer.alloc(0);
        const response = Object.assign(body instanceof Readable ? body : Readable.from([body]), {
          statusCode: script.status ?? 200,
          headers: script.headers ?? {},
        });
        callback(response as never);
      });
    };
    return req;
  }) as unknown as typeof httpsRequest;
  void resolve;
  return { request, seen };
}

const PUBLIC = async () => addresses('93.184.216.34');
const options = (overrides: object = {}) => ({ maxBytes: 1024, resolve: PUBLIC, ...overrides });

describe('fetchPublicImage', () => {
  it('downloads an image, connects to the validated address and sends a generic request', async () => {
    const { request, seen } = fakeNetwork(
      { 'img.example.com/a.png?token=secret': { body: PNG } },
      PUBLIC,
    );
    const result = await fetchPublicImage(
      'https://img.example.com/a.png?token=secret',
      options({ request }),
    );
    expect(result.contentType).toBe('image/png');
    expect(result.bytes.equals(PNG)).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.connected).toBe('93.184.216.34');
    expect(
      Object.keys(seen[0]!.headers)
        .map((key) => key.toLowerCase())
        .sort(),
    ).toEqual(['accept', 'user-agent']);
  });

  it('decides the type from the bytes, whatever the header or extension say', async () => {
    for (const [body, type] of [
      [JPEG, 'image/jpeg'],
      [GIF, 'image/gif'],
      [WEBP, 'image/webp'],
    ] as const) {
      const { request } = fakeNetwork(
        { 'img.example.com/x.png': { body, headers: { 'content-type': 'image/png' } } },
        PUBLIC,
      );
      expect(
        (await fetchPublicImage('https://img.example.com/x.png', options({ request }))).contentType,
      ).toBe(type);
    }
    for (const body of [SVG, Buffer.from('<html>not an image</html>'), Buffer.alloc(0)]) {
      const { request } = fakeNetwork(
        { 'img.example.com/x.png': { body, headers: { 'content-type': 'image/png' } } },
        PUBLIC,
      );
      await expect(
        fetchPublicImage('https://img.example.com/x.png', options({ request })),
      ).rejects.toThrow();
    }
  });

  it('rejects URLs that are not plain https on the default port without credentials', async () => {
    const { request, seen } = fakeNetwork({}, PUBLIC);
    for (const url of [
      'http://img.example.com/a.png',
      'ftp://img.example.com/a.png',
      'file:///etc/passwd',
      'https://img.example.com:8443/a.png',
      'https://img.example.com:80/a.png',
      'https://user:pass@img.example.com/a.png',
      'https://user@img.example.com/a.png',
      'not a url',
    ])
      await expect(fetchPublicImage(url, options({ request }))).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });

  it('rejects literal non-public addresses before any request', async () => {
    const { request, seen } = fakeNetwork({}, PUBLIC);
    for (const url of [
      'https://127.0.0.1/a.png',
      'https://2130706433/a.png',
      'https://0x7f.0.0.1/a.png',
      'https://10.0.0.1/a.png',
      'https://169.254.169.254/latest/meta-data/',
      'https://100.64.0.1/a.png',
      'https://[::1]/a.png',
      'https://[::ffff:127.0.0.1]/a.png',
      'https://[fe80::1]/a.png',
      'https://[fd00::1]/a.png',
    ])
      await expect(fetchPublicImage(url, options({ request }))).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });

  it.each([
    ['loopback', ['127.0.0.1']],
    ['private', ['192.168.1.10']],
    ['metadata', ['169.254.169.254']],
    ['CGNAT', ['100.64.1.1']],
    ['IPv6 loopback', ['::1']],
    ['IPv4-mapped', ['::ffff:10.0.0.1']],
    ['public and private mixed', ['93.184.216.34', '10.0.0.5']],
  ])('rejects a name that resolves to %s addresses', async (_label, resolved) => {
    const { request, seen } = fakeNetwork({ 'img.example.com/a.png': { body: PNG } }, PUBLIC);
    await expect(
      fetchPublicImage(
        'https://img.example.com/a.png',
        options({ request, resolve: async () => addresses(...resolved) }),
      ),
    ).rejects.toThrow();
    expect(seen.every((entry) => entry.connected === undefined)).toBe(true);
  });

  it('connects to the address it validated even if DNS changes afterwards', async () => {
    const answers = [addresses('93.184.216.34'), addresses('127.0.0.1')];
    const resolve = vi.fn(async () => answers.shift() ?? addresses('127.0.0.1'));
    const { request, seen } = fakeNetwork({ 'img.example.com/a.png': { body: PNG } }, PUBLIC);
    await fetchPublicImage('https://img.example.com/a.png', options({ request, resolve }));
    // One lookup per hop: the socket gets the answer that was validated, never a second one.
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(seen[0]?.connected).toBe('93.184.216.34');
  });

  it('follows up to three redirects and repeats every check on each hop', async () => {
    const redirect = (to: string): Script => ({ status: 302, headers: { location: to } });
    const ok = fakeNetwork(
      {
        'a.example.com/1': redirect('https://b.example.com/2'),
        'b.example.com/2': redirect('/3'),
        'b.example.com/3': redirect('https://c.example.com/4.png'),
        'c.example.com/4.png': { body: PNG },
      },
      PUBLIC,
    );
    expect(
      (await fetchPublicImage('https://a.example.com/1', options({ request: ok.request })))
        .contentType,
    ).toBe('image/png');
    expect(ok.seen.map((entry) => entry.host)).toEqual([
      'a.example.com',
      'b.example.com',
      'b.example.com',
      'c.example.com',
    ]);

    const tooMany = fakeNetwork(
      {
        'a.example.com/1': redirect('/2'),
        'a.example.com/2': redirect('/3'),
        'a.example.com/3': redirect('/4'),
        'a.example.com/4': redirect('/5'),
        'a.example.com/5': { body: PNG },
      },
      PUBLIC,
    );
    await expect(
      fetchPublicImage('https://a.example.com/1', options({ request: tooMany.request })),
    ).rejects.toThrow();
  });

  it('blocks a redirect to a private literal, a private name, http and another port', async () => {
    for (const target of [
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/a.png',
      'https://[::1]/a.png',
      'http://img.example.com/a.png',
      'https://img.example.com:8443/a.png',
      'https://user:pw@img.example.com/a.png',
      'https://internal.example.com/a.png',
    ]) {
      const resolve = async (host: string) =>
        host === 'internal.example.com' ? addresses('10.1.1.1') : addresses('93.184.216.34');
      const { request, seen } = fakeNetwork(
        {
          'img.example.com/start': { status: 301, headers: { location: target } },
          'img.example.com/a.png': { body: PNG },
          'internal.example.com/a.png': { body: PNG },
        },
        PUBLIC,
      );
      await expect(
        fetchPublicImage('https://img.example.com/start', options({ request, resolve })),
      ).rejects.toThrow();
      expect(seen.some((entry) => entry.connected === '10.1.1.1')).toBe(false);
      expect(seen.map((entry) => entry.host)).not.toContain('169.254.169.254');
    }
  });

  it('rejects a redirect without a location and any non-200 final status', async () => {
    for (const script of [
      { status: 302 },
      { status: 404, body: PNG },
      { status: 500 },
      { status: 204 },
    ]) {
      const { request } = fakeNetwork({ 'img.example.com/a.png': script }, PUBLIC);
      await expect(
        fetchPublicImage('https://img.example.com/a.png', options({ request })),
      ).rejects.toThrow();
    }
  });

  it('stops reading as soon as the size limit is exceeded', async () => {
    let produced = 0;
    const endless = new Readable({
      read() {
        produced += 1;
        this.push(produced === 1 ? Buffer.concat([PNG, Buffer.alloc(100)]) : Buffer.alloc(100));
      },
    });
    const { request } = fakeNetwork({ 'img.example.com/big.png': { body: endless } }, PUBLIC);
    await expect(
      fetchPublicImage('https://img.example.com/big.png', options({ request, maxBytes: 500 })),
    ).rejects.toThrow();
    expect(endless.destroyed).toBe(true);
    // Only a few chunks were pulled from an endless body: it was never read to the end.
    expect(produced).toBeLessThan(50);
  });

  it('accepts a body exactly at the limit', async () => {
    const { request } = fakeNetwork({ 'img.example.com/a.png': { body: PNG } }, PUBLIC);
    const result = await fetchPublicImage(
      'https://img.example.com/a.png',
      options({ request, maxBytes: PNG.length }),
    );
    expect(result.bytes).toHaveLength(PNG.length);
    await expect(
      fetchPublicImage(
        'https://img.example.com/a.png',
        options({ request, maxBytes: PNG.length - 1 }),
      ),
    ).rejects.toThrow();
  });

  it('gives up after the total timeout, including a body that never ends', async () => {
    const stalled = fakeNetwork(
      { 'img.example.com/a.png': () => ({ body: new Readable({ read() {} }) }) },
      PUBLIC,
    );
    await expect(
      fetchPublicImage(
        'https://img.example.com/a.png',
        options({ request: stalled.request, timeoutMs: 50 }),
      ),
    ).rejects.toThrow();
  });
});
