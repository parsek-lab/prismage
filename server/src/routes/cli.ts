import type { Hono } from 'hono';
import {
  approveDeviceSchema,
  CLI_VERSION,
  createTokenSchema,
  deviceCodeSchema,
  deviceUserCodeSchema,
  idSchema,
  startDeviceSchema,
} from 'shared';
import { requireAdmin } from '../authz/users';
import { getDb } from '../db/client';
import { ApiError } from '../lib/errors';
import { cookieOnly, requireSession, type AppEnv } from '../lib/session';
import { body, query, routeId, validate } from '../lib/validation';
import { decideDevice, pollDevice, previewDevice, startDevice } from '../services/device';
import { createToken, listTokens, revokeToken } from '../services/tokens';
import { issueServiceToken } from '../services/users';

export function registerCliRoutes(app: Hono<AppEnv>) {
  app.get('/api/cli/version', (c) => c.json({ version: CLI_VERSION }));
  app.post('/api/cli/device', async (c) =>
    c.json(await startDevice((await body(c, startDeviceSchema)).clientName), 201),
  );
  // Session-only preview supplies the details required before approval.
  app.get('/api/cli/device', cookieOnly, async (c) => {
    return c.json(await previewDevice(query(c, deviceUserCodeSchema).userCode));
  });
  app.post('/api/cli/device/approve', cookieOnly, async (c) => {
    const input = await body(c, approveDeviceSchema);
    await decideDevice(c.get('user'), input.userCode, input);
    return c.body(null, 204);
  });
  app.post('/api/cli/device/deny', cookieOnly, async (c) => {
    await decideDevice(c.get('user'), (await body(c, deviceUserCodeSchema)).userCode);
    return c.body(null, 204);
  });
  app.post('/api/cli/token', async (c) =>
    c.json(await pollDevice((await body(c, deviceCodeSchema)).deviceCode)),
  );
  app.post(
    '/api/cli/logout',
    async (c, next) => {
      if (c.req.header('Cookie') !== undefined || c.req.header('Authorization') === undefined)
        throw new ApiError(401, 'UNAUTHENTICATED');
      if ((await c.req.text()).length) throw new ApiError(400, 'VALIDATION_ERROR');
      await next();
    },
    requireSession,
    async (c) => {
      await revokeToken(c.get('user').id, c.get('user').id, c.get('tokenId'));
      return c.body(null, 204);
    },
  );
  app.use('/api/tokens/*', cookieOnly);
  app.get('/api/tokens', async (c) => {
    return c.json(await listTokens(c.get('user').id));
  });
  app.post('/api/tokens', async (c) => {
    const input = await body(c, createTokenSchema);
    return c.json(await getDb().transaction((tx) => createToken(tx, c.get('user').id, input)), 201);
  });
  app.delete('/api/tokens/:id', async (c) => {
    await revokeToken(c.get('user').id, c.get('user').id, routeId(c));
    return c.body(null, 204);
  });
  app.get('/api/users/:id/tokens', cookieOnly, async (c) => {
    requireAdmin(c.get('user'));
    return c.json(await listTokens(routeId(c)));
  });
  // Service identities only: the browser admin is the sole source of their credentials.
  app.post('/api/users/:id/tokens', cookieOnly, async (c) => {
    requireAdmin(c.get('user'));
    const input = await body(c, createTokenSchema);
    return c.json(await issueServiceToken(c.get('user').id, routeId(c), input), 201);
  });
  app.delete('/api/users/:id/tokens/:tokenId', cookieOnly, async (c) => {
    requireAdmin(c.get('user'));
    await revokeToken(c.get('user').id, routeId(c), validate(idSchema, c.req.param('tokenId')));
    return c.body(null, 204);
  });
}
