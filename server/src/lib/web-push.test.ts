import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ClientRequest } from 'node:http';
import type { request as httpsRequest, RequestOptions } from 'node:https';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateRequestDetails } from 'web-push';
import { browserSubscription, pushTestConfig } from '../test/push';
import { readPushConfig } from './push-config';
import { PushTransportError, retryAfterSeconds, sendWebPush, type PushPayload } from './web-push';

vi.mock('web-push', async (original) => {
  const actual = await original<typeof import('web-push')>();
  return { ...actual, generateRequestDetails: vi.fn(actual.generateRequestDetails) };
});

let payload: PushPayload;
beforeEach(() => {
  pushTestConfig();
  payload = {
    v: 1,
    notificationId: randomUUID(),
    bindingId: randomUUID(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    locale: 'en',
  };
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function fakeRequest(
  respond: (res: IncomingMessage & PassThrough) => void = (res) => {
    res.end();
  },
  addresses = ['8.8.8.8'],
) {
  const req = new EventEmitter() as ClientRequest;
  req.destroy = vi.fn(() => req);
  const res = Object.assign(new PassThrough(), {
    statusCode: 201,
    headers: {},
    rawHeaders: [],
    complete: true,
  }) as unknown as IncomingMessage & PassThrough;
  const calls: RequestOptions[] = [];
  req.end = vi.fn(() => {
    queueMicrotask(() => {
      const lookup = calls[0]!.lookup!;
      lookup('provider.test.invalid', { all: true }, (error) => {
        if (error) req.emit('error', error);
        else {
          callback!(res);
          respond(res);
        }
      });
    });
    return req;
  });
  let callback: ((res: IncomingMessage) => void) | undefined;
  const request = ((options: RequestOptions, cb: (res: IncomingMessage) => void) => {
    calls.push(options);
    callback = cb;
    return req;
  }) as unknown as typeof httpsRequest;
  return {
    request,
    req,
    res,
    calls,
    resolve: vi.fn(async () =>
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    ),
  };
}

it('uses actual 4.0.0 crypto-only details and pins direct HTTPS with SNI, TTL and no proxy/caller headers', async () => {
  vi.stubEnv('HTTPS_PROXY', 'http://secret-proxy.invalid');
  const fake = fakeRequest();
  const subscription = browserSubscription();
  const result = await sendWebPush(subscription, payload, fake);
  expect(result).toEqual({ status: 201, retryAfterSeconds: null });
  expect(fake.calls).toHaveLength(1);
  expect(fake.resolve).toHaveBeenCalledTimes(1);
  expect(fake.calls[0]).toMatchObject({
    protocol: 'https:',
    hostname: 'provider.test.invalid',
    servername: 'provider.test.invalid',
    port: 443,
    agent: false,
    method: 'POST',
    maxHeaderSize: 16 * 1024,
  });
  expect(fake.calls[0]).not.toHaveProperty('proxy');
  expect(generateRequestDetails).toHaveBeenCalledWith(
    expect.objectContaining({ endpoint: subscription.endpoint }),
    JSON.stringify(payload),
    expect.objectContaining({
      contentEncoding: 'aes128gcm',
      urgency: 'normal',
      TTL: expect.any(Number),
      vapidDetails: expect.objectContaining({ privateKey: process.env.WEB_PUSH_VAPID_PRIVATE_KEY }),
    }),
  );
  const details = vi.mocked(generateRequestDetails).mock.results[0]!.value;
  expect(Buffer.isBuffer(details.body)).toBe(true);
  expect(details.body.includes(Buffer.from(JSON.stringify(payload)))).toBe(false);
  expect(details.headers.Authorization).toMatch(/^vapid t=/);
  expect(details.headers.TTL).toBeGreaterThanOrEqual(3598);
  expect(details.headers.TTL).toBeLessThanOrEqual(3600);
});

it.each([
  'http://provider.test.invalid/p',
  'https://127.0.0.1/p',
  'https://[::1]/p',
  'https://user:secret@provider.test.invalid/p',
  'https://provider.test.invalid:444/p',
  'https://other.test.invalid/p',
  'https://provider.test.invalid/p#fragment',
  'https://provider.test.invalid\\@other.test.invalid/p',
  'https://prövider.test.invalid/p',
])('rejects endpoint %s before crypto or transport', async (endpoint) => {
  const fake = fakeRequest();
  await expect(sendWebPush(browserSubscription(endpoint), payload, fake)).rejects.toMatchObject({
    outcome: 'invalid_payload',
  });
  expect(generateRequestDetails).not.toHaveBeenCalled();
  expect(fake.calls).toHaveLength(0);
});

it.each(
  [
    ['127.0.0.1'],
    ['10.0.0.1'],
    ['169.254.169.254'],
    ['::1'],
    ['::ffff:127.0.0.1'],
    ['64:ff9b::a00:1'],
    ['fc00::1'],
    ['8.8.8.8', '192.168.1.1'],
    [],
  ].map((addresses) => ({ addresses })),
)(
  'rejects nonpublic/mixed DNS answers $addresses and sanitizes failures',
  async ({ addresses }) => {
    const fake = fakeRequest(undefined, addresses);
    await expect(sendWebPush(browserSubscription(), payload, fake)).rejects.toEqual(
      new PushTransportError('network'),
    );
    expect(fake.req.destroy).toHaveBeenCalled();
  },
);

it('never follows redirects or retains response body/location', async () => {
  const fake = fakeRequest((res) => {
    res.statusCode = 302;
    res.headers.location = 'http://127.0.0.1/secret';
    res.headers['retry-after'] = '120';
    res.end('private provider error and endpoint');
  });
  expect(await sendWebPush(browserSubscription(), payload, fake)).toEqual({
    status: 302,
    retryAfterSeconds: 120,
  });
  expect(fake.calls).toHaveLength(1);
});

it('bounds response to 8KiB and discards raw provider/network errors', async () => {
  const fake = fakeRequest((res) => res.end(Buffer.alloc(8193)));
  const error = await sendWebPush(browserSubscription(), payload, fake).catch(
    (error: unknown) => error,
  );
  expect(error).toEqual(new PushTransportError('network'));
  expect(error).not.toHaveProperty('cause');
  expect(fake.req.destroy).toHaveBeenCalled();
  const exact = fakeRequest((res) => res.end(Buffer.alloc(8192)));
  expect(await sendWebPush(browserSubscription(), payload, exact)).toMatchObject({ status: 201 });
});

it('bounds headers to 16KiB and rejects incomplete responses', async () => {
  const large = fakeRequest();
  large.res.rawHeaders = ['X-Private', 'secret'.repeat(3000)];
  await expect(sendWebPush(browserSubscription(), payload, large)).rejects.toMatchObject({
    outcome: 'network',
  });
  const incomplete = fakeRequest((res) => {
    res.complete = false;
    res.destroy();
  });
  await expect(sendWebPush(browserSubscription(), payload, incomplete)).rejects.toMatchObject({
    outcome: 'network',
  });
});

it('enforces an absolute five-second deadline across slow-drip response, not socket inactivity', async () => {
  vi.useFakeTimers();
  const fake = fakeRequest((res) => {
    res.write('x');
  });
  const pending = sendWebPush(browserSubscription(), payload, fake);
  const check = expect(pending).rejects.toMatchObject({ outcome: 'network' });
  await vi.advanceTimersByTimeAsync(4900);
  fake.res.write('x');
  await vi.advanceTimersByTimeAsync(100);
  await check;
  expect(fake.req.destroy).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds DNS and TLS waits and supports already-aborted/caller abort without leaked timers', async () => {
  vi.useFakeTimers();
  const fake = fakeRequest();
  fake.resolve = vi.fn(() => new Promise(() => {}));
  const check = expect(sendWebPush(browserSubscription(), payload, fake)).rejects.toMatchObject({
    outcome: 'network',
  });
  await vi.advanceTimersByTimeAsync(5000);
  await check;
  const controller = new AbortController();
  controller.abort();
  const next = fakeRequest();
  await expect(
    sendWebPush(browserSubscription(), payload, { ...next, signal: controller.signal }),
  ).rejects.toMatchObject({ outcome: 'network' });
  expect(next.calls).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('fails invalid crypto/payload/expired TTL without raw library errors or request', async () => {
  const fake = fakeRequest();
  for (const value of [
    { ...payload, expiresAt: new Date(Date.now() - 1).toISOString() },
    { ...payload, resourceTitle: 'secret' },
  ])
    await expect(sendWebPush(browserSubscription(), value, fake)).rejects.toMatchObject({
      outcome: 'invalid_payload',
    });
  await expect(
    sendWebPush(
      { endpoint: browserSubscription().endpoint, keys: { p256dh: 'secret', auth: 'secret' } },
      payload,
      fake,
    ),
  ).rejects.toMatchObject({ outcome: 'invalid_payload' });
  vi.mocked(generateRequestDetails).mockImplementationOnce(() => {
    throw new Error('endpoint key Authorization secret');
  });
  const error = await sendWebPush(browserSubscription(), payload, fake).catch(
    (error: unknown) => error,
  );
  expect(error).toEqual(new PushTransportError('invalid_payload'));
  expect(error).not.toHaveProperty('cause');
  expect(fake.calls).toHaveLength(0);
});

it('rejects mismatching generated endpoint/method instead of trusting a crypto adapter redirect', async () => {
  vi.mocked(generateRequestDetails).mockReturnValueOnce({
    endpoint: 'https://other.test.invalid/',
    method: 'POST',
    headers: {},
    body: Buffer.alloc(1),
  });
  const fake = fakeRequest();
  await expect(sendWebPush(browserSubscription(), payload, fake)).rejects.toMatchObject({
    outcome: 'invalid_payload',
  });
  expect(fake.calls).toHaveLength(0);
  expect(readPushConfig()).not.toBeNull();
});

it('parses only bounded Retry-After seconds/HTTP date, including zero, never arbitrary dates/numbers', () => {
  const now = Date.now();
  expect(retryAfterSeconds('0', now)).toBe(0);
  expect(retryAfterSeconds('86400', now)).toBe(86400);
  expect(retryAfterSeconds(new Date(now + 60_000).toUTCString(), now)).toBeGreaterThanOrEqual(59);
  for (const value of [
    undefined,
    '-1',
    '1.5',
    'Infinity',
    '86401',
    '2026-11-12',
    'secret'.repeat(100),
  ])
    expect(retryAfterSeconds(value, now)).toBeNull();
});
