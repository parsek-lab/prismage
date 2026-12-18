/** Narrow declarations for inspected web-push 4.0.0 crypto-only API. No sender/global setters. */
declare module 'web-push' {
  export function generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
      contentEncoding: 'aes128gcm';
      TTL: number;
      urgency: 'normal';
    },
  ): { method: 'POST'; endpoint: string; headers: Record<string, string | number>; body: Buffer };
}
