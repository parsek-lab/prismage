import { idSchema } from 'shared';

/** Canonical in-app target of a push notification click. */
export function notificationPath(id: string): string {
  return `/?notification=${id.toLowerCase()}`;
}

export function notificationId(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = idSchema.safeParse(value);
  return parsed.success ? parsed.data.toLowerCase() : null;
}

const BASE = 'https://prismage.invalid';

/**
 * Accepts only a same-origin root URL with exactly one canonical `notification`
 * parameter and rebuilds it, so a crafted login return cannot redirect anywhere else.
 */
export function notificationDeepLink(next: string | null | undefined): string | null {
  if (!next) return null;
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE || url.pathname !== '/' || url.hash) return null;
  const keys = [...url.searchParams.keys()];
  if (keys.length !== 1 || keys[0] !== 'notification') return null;
  const id = notificationId(url.searchParams.get('notification'));
  return id ? notificationPath(id) : null;
}

/** Login return path: the existing CLI activation flow, a notification deep link, or `/`. */
export function loginReturnPath(next: string | null | undefined): string {
  if (next && /^\/cli\/activate(?:\?|$)/.test(next)) return next;
  return notificationDeepLink(next) ?? '/';
}
