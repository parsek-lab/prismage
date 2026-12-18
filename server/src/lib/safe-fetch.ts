import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';

/**
 * The only place where the server fetches a URL supplied by a user (project cover from an
 * external image link). Every check below exists to prevent SSRF: reading internal addresses
 * through the server. Callers must map every failure to one generic error and never log the URL.
 */
export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
export class UnsafeFetchError extends Error {}

const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const blocked = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including the 169.254.169.254 metadata address
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved and broadcast
] as const)
  blocked.addSubnet(network, bits, 'ipv4');
for (const [network, bits] of [
  ['2001::', 23], // IETF assignments, including Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['3fff::', 20], // documentation
  ['5f00::', 16], // segment routing
] as const)
  blocked.addSubnet(network, bits, 'ipv6');

/** Expands an IPv6 literal into eight 16-bit groups (an embedded IPv4 tail counts as two). */
function ipv6Groups(address: string): number[] {
  let text = address.toLowerCase();
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  if (dotted) {
    const [a, b, c, d] = dotted.split('.').map(Number) as [number, number, number, number];
    text = `${text.slice(0, -dotted.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const first = head ? head.split(':') : [];
  const last = tail ? tail.split(':') : [];
  const fill = tail === undefined ? 0 : 8 - first.length - last.length;
  return [...first, ...Array<string>(fill).fill('0'), ...last].map((group) => parseInt(group, 16));
}

/** True only for a globally routable unicast address. Anything unparsable is not public. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family !== 6) return false;
  const g = ipv6Groups(address);
  if (g.length !== 8 || g.some((group) => !Number.isInteger(group))) return false;
  const v4 = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  const leadingZero = g.slice(0, 5).every((group) => group === 0);
  // IPv4-mapped (::ffff:a.b.c.d) and the deprecated compatible form (::a.b.c.d, which also covers
  // :: and ::1) are judged by the embedded IPv4 address, or rejected when it is not public.
  if (leadingZero && (g[5] === 0xffff || g[5] === 0)) return isPublicAddress(v4(g[6]!, g[7]!));
  // NAT64 well-known prefix 64:ff9b::/96 embeds an IPv4 address.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((group) => group === 0))
    return isPublicAddress(v4(g[6]!, g[7]!));
  // Global unicast is 2000::/3; fc00::/7, fe80::/10, ff00::/8 and the rest are outside it.
  if ((g[0]! & 0xe000) !== 0x2000) return false;
  return !blocked.check(address, 'ipv6');
}

type Resolve = (hostname: string) => Promise<LookupAddress[]>;
const systemResolve: Resolve = (hostname) =>
  new Promise((resolve, reject) =>
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses),
    ),
  );

/**
 * A `lookup` for `node:https`: it resolves the name, rejects it unless every address is public
 * and hands the socket only a validated address, so DNS cannot change between check and connect.
 */
export function publicLookup(resolve: Resolve = systemResolve) {
  return (
    hostname: string,
    options: { all?: boolean } | number | undefined,
    callback: (error: Error | null, address?: string | LookupAddress[], family?: number) => void,
  ) => {
    resolve(hostname).then(
      (addresses) => {
        if (!addresses.length || !addresses.every((entry) => isPublicAddress(entry.address)))
          return callback(new UnsafeFetchError('Address is not public'));
        if (typeof options === 'object' && options?.all) return callback(null, addresses);
        callback(null, addresses[0]!.address, addresses[0]!.family);
      },
      () => callback(new UnsafeFetchError('Name does not resolve')),
    );
  };
}

function checkUrl(url: URL): void {
  if (url.protocol !== 'https:' || url.port !== '' || url.username || url.password)
    throw new UnsafeFetchError('URL is not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Literal addresses never reach `lookup`, so they are checked here.
  if (isIP(host) && !isPublicAddress(host)) throw new UnsafeFetchError('Address is not public');
}

/** The type comes from the first bytes only. SVG and everything else is refused. */
export function sniffImageType(head: Uint8Array): ImageType | null {
  const starts = (bytes: number[], offset = 0) =>
    head.length >= offset + bytes.length && bytes.every((byte, i) => head[offset + i] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || starts([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))
    return 'image/gif';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

export type FetchImageOptions = {
  maxBytes: number;
  timeoutMs?: number;
  resolve?: Resolve;
  /** Test seam for `https.request`; production code never passes it. */
  request?: typeof httpsRequest;
};

/** One hop. Resolves with the response, which the caller must consume or destroy. */
function hop(
  url: URL,
  options: Required<Pick<FetchImageOptions, 'request'>> & { resolve: Resolve },
  signal: AbortSignal,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const requestOptions: RequestOptions = {
      protocol: 'https:',
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      agent: false,
      lookup: publicLookup(options.resolve) as RequestOptions['lookup'],
      // Generic client, no cookies or credentials.
      headers: { 'User-Agent': 'Prismage', Accept: 'image/png,image/jpeg,image/gif,image/webp' },
    };
    const req = options.request(requestOptions, resolve);
    req.on('error', () => reject(new UnsafeFetchError('Request failed')));
    signal.addEventListener('abort', () => req.destroy(), { once: true });
    req.end();
  });
}

/** Downloads a public https image: at most 3 redirects, 10 s in total, at most `maxBytes`. */
export async function fetchPublicImage(
  input: string,
  {
    maxBytes,
    timeoutMs = 10_000,
    resolve = systemResolve,
    request = httpsRequest,
  }: FetchImageOptions,
): Promise<{ bytes: Buffer; contentType: ImageType }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const aborted = new Promise<never>((_, reject) =>
    controller.signal.addEventListener('abort', () => reject(new UnsafeFetchError('Timed out')), {
      once: true,
    }),
  );
  aborted.catch(() => undefined);
  try {
    return await Promise.race([
      download(input, maxBytes, resolve, request, controller.signal),
      aborted,
    ]);
  } catch (error) {
    throw error instanceof UnsafeFetchError ? error : new UnsafeFetchError('Download failed');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function download(
  input: string,
  maxBytes: number,
  resolve: Resolve,
  request: typeof httpsRequest,
  signal: AbortSignal,
): Promise<{ bytes: Buffer; contentType: ImageType }> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new UnsafeFetchError('Invalid URL');
  }
  for (let redirects = 0; ; redirects += 1) {
    checkUrl(url);
    const response = await hop(url, { resolve, request }, signal);
    const status = response.statusCode ?? 0;
    if (REDIRECT_STATUSES.has(status)) {
      response.resume();
      const location = response.headers.location;
      if (!location || redirects >= MAX_REDIRECTS) throw new UnsafeFetchError('Bad redirect');
      try {
        url = new URL(location, url);
      } catch {
        throw new UnsafeFetchError('Bad redirect');
      }
      continue;
    }
    if (status !== 200) {
      response.destroy();
      throw new UnsafeFetchError('Unexpected status');
    }
    return readImage(response, maxBytes);
  }
}

function readImage(
  response: IncomingMessage,
  maxBytes: number,
): Promise<{ bytes: Buffer; contentType: ImageType }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let type: ImageType | null = null;
    const fail = () => {
      response.destroy();
      reject(new UnsafeFetchError('Not an acceptable image'));
    };
    response.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) return fail();
      chunks.push(chunk);
      if (!type && size >= 12) {
        type = sniffImageType(Buffer.concat(chunks));
        if (!type) fail();
      }
    });
    response.on('end', () => {
      const bytes = Buffer.concat(chunks);
      type ??= sniffImageType(bytes);
      if (type && bytes.length) resolve({ bytes, contentType: type });
      else reject(new UnsafeFetchError('Not an acceptable image'));
    });
    response.on('error', () => reject(new UnsafeFetchError('Download failed')));
    response.on('aborted', () => reject(new UnsafeFetchError('Download failed')));
  });
}
