import { AsyncLocalStorage } from 'node:async_hooks';
import type { MiddlewareHandler } from 'hono';
import { IDENTITY_KIND_HEADER } from 'shared';

const optedIn = new AsyncLocalStorage<boolean>();

/** Scopes the request's identity-kind opt-in, read by the user DTO builders. */
export const identityMarker: MiddlewareHandler = (c, next) =>
  optedIn.run(c.req.header(IDENTITY_KIND_HEADER) === '1', next);

/** False outside a request and for clients that did not opt in: strict old clients reject the markers. */
export function wantsIdentityKind(): boolean {
  return optedIn.getStore() === true;
}
