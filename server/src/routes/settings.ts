import type { Hono } from 'hono';
import { uploadSettingsSchema } from 'shared';
import { requireAdmin } from '../authz/users';
import { requireSession, type AppEnv } from '../lib/session';
import { body } from '../lib/validation';
import { updateUploadSettings, uploadSettings } from '../services/settings';

export function registerSettingsRoutes(app: Hono<AppEnv>) {
  app.use('/api/settings/*', requireSession);
  app.get('/api/settings/upload', async (c) => {
    return c.json(await uploadSettings());
  });
  app.put('/api/settings/upload', async (c) => {
    requireAdmin(c.get('user'));
    return c.json(await updateUploadSettings(c.get('user'), await body(c, uploadSettingsSchema)));
  });
}
