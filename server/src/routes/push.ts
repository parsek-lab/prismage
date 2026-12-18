import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { pushPreferencePatchSchema, pushRegistrationSchema } from 'shared';
import { ApiError } from '../lib/errors';
import { pushCapability } from '../lib/push-config';
import { cookieOnly, requireSession, type AppEnv } from '../lib/session';
import { body, routeId } from '../lib/validation';
import {
  listPushDevices,
  patchPushPreferences,
  pushPreferences,
  registerPushDevice,
  revokeAllPushDevices,
  revokePushDevice,
} from '../services/push';

export function registerPushRoutes(app: Hono<AppEnv>) {
  app.get('/api/push/config', cookieOnly, async (c) => c.json(await pushCapability()));
  app.get('/api/push/preferences', requireSession, async (c) =>
    c.json(await pushPreferences(c.get('user').id)),
  );
  app.patch('/api/push/preferences', requireSession, async (c) =>
    c.json(await patchPushPreferences(c.get('user').id, await body(c, pushPreferencePatchSchema))),
  );
  app.get('/api/push/subscriptions', cookieOnly, async (c) =>
    c.json(await listPushDevices(c.get('user').id, c.get('sessionId'))),
  );
  app.post(
    '/api/push/subscriptions',
    cookieOnly,
    bodyLimit({
      maxSize: 4096,
      onError: () => {
        throw new ApiError(400, 'VALIDATION_ERROR');
      },
    }),
    async (c) =>
      c.json(
        await registerPushDevice(
          c.get('user').id,
          c.get('sessionId'),
          await body(c, pushRegistrationSchema),
        ),
      ),
  );
  app.post('/api/push/subscriptions/revoke-all', cookieOnly, async (c) => {
    if ((await c.req.text()).length) throw new ApiError(400, 'VALIDATION_ERROR');
    await revokeAllPushDevices(c.get('user').id);
    return c.body(null, 204);
  });
  app.delete('/api/push/subscriptions/:id', cookieOnly, async (c) => {
    await revokePushDevice(c.get('user').id, routeId(c));
    return c.body(null, 204);
  });
}
