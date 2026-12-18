// CLI coverage imports the server graph without server tsconfig includes. This ambient declaration
// must remain type-only: a side-effect import would emit a nonexistent runtime .d.ts module.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- Load the narrow inspected ambient API in every consumer's type graph.
/// <reference path="../types/web-push.d.ts" />
import { request as httpsRequest, type RequestOptions } from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { generateRequestDetails } from 'web-push';
import { z } from 'zod';
import { idSchema, pushSubscriptionSchema } from 'shared';
import { canonicalPushEndpoint, readPushConfig, type PushConfig } from './push-config';
import { publicLookup } from './safe-fetch';

/** Stable v1 wire payload from contract section 7; no resource context or credential fields. */
export const pushPayloadSchema = z.strictObject({
  v: z.literal(1),
  notificationId: idSchema,
  bindingId: idSchema,
  expiresAt: z.iso.datetime(),
  locale: z.enum(['en', 'it']),
});
export type PushPayload = z.infer<typeof pushPayloadSchema>;
export type WebPushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };
export type WebPushResult = { status: number; retryAfterSeconds: number | null };
/** Deliberately carries no raw error/cause, endpoint, provider body or credentials. */
export class PushTransportError extends Error {
  constructor(public readonly outcome: 'network' | 'invalid_payload' | 'credentials') {
    super(`Push transport: ${outcome}`);
    this.name = 'PushTransportError';
  }
}

export function retryAfterSeconds(value: string | undefined, now = Date.now()): number | null {
  if (!value || value.length > 128) return null;
  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), /.test(value)
      ? Math.ceil((Date.parse(value) - now) / 1000)
      : NaN;
  return Number.isFinite(seconds) && seconds >= 0 && seconds <= 86_400 ? seconds : null;
}

type SendOptions = {
  signal?: AbortSignal;
  config?: PushConfig;
  now?: () => number;
  /** Test-only injection. Production uses direct HTTPS and publicLookup, never a proxy. */
  request?: typeof httpsRequest;
  resolve?: Parameters<typeof publicLookup>[0];
};

/** Crypto-only library + our bounded, pinned HTTPS transport. Never uses sendNotification. */
export async function sendWebPush(
  subscription: WebPushSubscription,
  payload: PushPayload,
  options: SendOptions = {},
): Promise<WebPushResult> {
  const started = Date.now();
  const now = options.now ?? Date.now;
  const config = options.config ?? readPushConfig();
  if (!config) throw new PushTransportError('credentials');
  let details: ReturnType<typeof generateRequestDetails>;
  let url: URL;
  try {
    const endpoint = canonicalPushEndpoint(subscription.endpoint, config);
    pushSubscriptionSchema.parse({ ...subscription, expirationTime: null });
    const message = JSON.stringify(pushPayloadSchema.parse(payload));
    const ttl = Math.floor((Date.parse(payload.expiresAt) - now()) / 1000);
    if (Buffer.byteLength(message) > 1024 || ttl < 1 || ttl > 3600) throw new Error();
    url = new URL(endpoint);
    // This obsolete library branch omits VAPID and warns; never enter it or use GCM keys.
    if (endpoint.startsWith('https://android.googleapis.com/gcm/send')) throw new Error();
    details = generateRequestDetails({ ...subscription, endpoint }, message, {
      vapidDetails: {
        subject: config.subject,
        publicKey: config.publicKey,
        privateKey: config.privateKey,
      },
      contentEncoding: 'aes128gcm',
      TTL: ttl,
      urgency: 'normal',
    });
    if (
      details.method !== 'POST' ||
      details.endpoint !== endpoint ||
      !Buffer.isBuffer(details.body) ||
      details.body.length > 2048 ||
      !String(details.headers.Authorization).startsWith('vapid ') ||
      Object.keys(details.headers).some(
        (name) =>
          ![
            'ttl',
            'content-length',
            'content-type',
            'content-encoding',
            'authorization',
            'urgency',
          ].includes(name.toLowerCase()),
      )
    )
      throw new Error();
  } catch {
    throw new PushTransportError('invalid_payload');
  }
  return new Promise((resolve, reject) => {
    let req: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    let settled = false;
    const finish = (result?: WebPushResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      response?.destroy();
      req?.destroy();
      if (result) resolve(result);
      else reject(new PushTransportError('network'));
    };
    const abort = () => finish();
    const timer = setTimeout(abort, Math.max(0, 5000 - (Date.now() - started)));
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted || Date.now() - started >= 5000) return finish();
    try {
      const requestOptions: RequestOptions = {
        protocol: 'https:',
        hostname: url.hostname,
        servername: url.hostname,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        agent: false,
        lookup: publicLookup(options.resolve) as RequestOptions['lookup'],
        maxHeaderSize: 16 * 1024,
        headers: details.headers,
      };
      req = (options.request ?? httpsRequest)(requestOptions, (res) => {
        response = res;
        if (settled) {
          res.destroy();
          return;
        }
        let size = 0;
        // The real HTTP parser enforces maxHeaderSize; retain an explicit bound for adapters/tests.
        if (
          res.rawHeaders.reduce((total, value) => total + Buffer.byteLength(value) + 4, 0) >
          16 * 1024
        )
          return finish();
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 8 * 1024) finish();
        });
        res.on('error', abort);
        res.on('aborted', abort);
        res.on('close', () => {
          if (!res.complete) finish();
        });
        res.on('end', () => {
          const status = res.statusCode;
          if (!status || status < 200 || status > 599) return finish();
          finish({
            status,
            retryAfterSeconds: retryAfterSeconds(res.headers['retry-after'], now()),
          });
        });
      });
      req.on('error', abort);
      // No redirect handling: a 3xx is returned as a terminal status, never followed.
      req.end(details.body);
    } catch {
      finish();
    }
  });
}
