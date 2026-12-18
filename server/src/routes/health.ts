import type { Hono } from 'hono';
import type { AppEnv } from '../lib/session';
import { healthResponseSchema } from 'shared';
import { errorBody } from '../lib/errors';

/** Resolves when the database answers, rejects otherwise. */
export type DbHealthCheck = () => Promise<unknown>;

export function registerHealthRoutes(app: Hono<AppEnv>, checkDb: DbHealthCheck): void {
  app.get('/api/health', async (c) => {
    let db = true;
    try {
      await checkDb();
    } catch {
      db = false;
    }

    c.header('Cache-Control', 'no-store');
    return c.json(healthResponseSchema.parse({ status: 'ok', db }), db ? 200 : 503);
  });
}

/** Unknown API paths always answer JSON, never the SPA shell. */
export function registerNotFound(app: Hono<AppEnv>): void {
  app.notFound((c) => c.json(errorBody('NOT_FOUND'), 404));
}
