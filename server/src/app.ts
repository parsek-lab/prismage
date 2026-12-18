import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ApiError, errorResponse } from './lib/errors';
import { checkDb } from './db/client';
import { registerHealthRoutes, registerNotFound } from './routes/health';
import { csrf, requireSession, type AppEnv } from './lib/session';
import { identityMarker } from './lib/identity-marker';
import { assetContract } from './lib/asset-contract';
import { registerAuthRoutes } from './routes/auth';
import { registerUserRoutes } from './routes/users';
import { registerProjectRoutes } from './routes/projects';
import { registerTeamRoutes } from './routes/teams';
import { registerCliRoutes } from './routes/cli';
import { registerAssetRoutes } from './routes/assets';
import { registerSettingsRoutes } from './routes/settings';
import { registerPropertyRoutes } from './routes/properties';
import { registerNoteRoutes } from './routes/notes';
import { registerTaskRoutes } from './routes/tasks';
import { registerNotificationRoutes } from './routes/notifications';
import { registerSummaryRoutes } from './routes/summary';
import { registerSearchRoutes } from './routes/search';
import { registerPushRoutes } from './routes/push';
import { authenticatePushDispatcher } from './lib/push-config';
import { dispatchPushBatch } from './services/push-delivery';

export type AppDependencies = {
  /** Injected so tests can simulate a healthy or failing database. */
  checkDb: () => Promise<unknown>;
};

export const MAX_BODY_BYTES = 1024 * 1024;
const defaults: AppDependencies = { checkDb };

export function createApp(deps: AppDependencies = defaults): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.onError((error, c) => errorResponse(c, error));
  registerNotFound(app);

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.use('*', identityMarker);
  app.use('*', assetContract);
  // Uploads go straight to Blob; the largest JSON bodies are ~20 KB (notes), so 1 MiB is generous.
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: () => {
        throw new ApiError(413, 'VALIDATION_ERROR');
      },
    }),
  );
  // Exact path only: safe middleware above still runs; user bearer/CSRF parsers below do not.
  app.use('*', async (c, next) => {
    if (c.req.path !== '/api/internal/push/dispatch') return next();
    if (c.req.method !== 'GET') throw new ApiError(404, 'NOT_FOUND');
    authenticatePushDispatcher(c.req.header('Authorization'), c.req.header('Cookie'));
    if (
      c.req.url.includes('?') ||
      c.req.raw.body !== null ||
      (c.req.header('Content-Length') !== undefined && c.req.header('Content-Length') !== '0') ||
      c.req.header('Transfer-Encoding') !== undefined
    )
      throw new ApiError(400, 'VALIDATION_ERROR');
    return c.json(await dispatchPushBatch());
  });
  app.use('*', csrf);
  app.use('/api/*', async (c, next) => {
    if (c.req.header('Authorization') !== undefined) await requireSession(c, next);
    else await next();
  });
  registerHealthRoutes(app, deps.checkDb);
  registerAuthRoutes(app);
  registerUserRoutes(app);
  registerProjectRoutes(app);
  registerTeamRoutes(app);
  registerCliRoutes(app);
  registerAssetRoutes(app);
  registerSettingsRoutes(app);
  registerPropertyRoutes(app);
  registerNoteRoutes(app);
  registerTaskRoutes(app);
  registerNotificationRoutes(app);
  registerSummaryRoutes(app);
  registerSearchRoutes(app);
  registerPushRoutes(app);

  return app;
}
