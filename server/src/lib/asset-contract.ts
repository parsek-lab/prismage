import { AsyncLocalStorage } from 'node:async_hooks';
import type { MiddlewareHandler } from 'hono';
import { ASSET_CONTRACT_HEADER } from 'shared';

const optedIn = new AsyncLocalStorage<boolean>();

/** Scopes the request's asset-contract opt-in, read by the asset DTO builders and the error mapper. */
export const assetContract: MiddlewareHandler = (c, next) =>
  optedIn.run(c.req.header(ASSET_CONTRACT_HEADER) === '1', next);

/** False outside a request and for clients that did not opt in: they keep the previous shapes and codes. */
export function wantsAssetContract(): boolean {
  return optedIn.getStore() === true;
}
