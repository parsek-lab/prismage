import type { Hono } from 'hono';
import {
  changePasswordSchema,
  inviteUserSchema,
  updateProfileSchema,
  updateUserSchema,
} from 'shared';
import { requireAdmin } from '../authz/users';
import { getBaseEnv } from '../lib/env';
import { ApiError } from '../lib/errors';
import { fileStore } from '../lib/files';
import { cookieOnly, requireSession, type AppEnv } from '../lib/session';
import { body, routeId } from '../lib/validation';
import {
  avatarFile,
  changeOwnPassword,
  inviteUser,
  listMentionableUsers,
  listUsers,
  setOwnAvatar,
  updateProfile,
  updateUser,
} from '../services/users';

export function registerUserRoutes(app: Hono<AppEnv>) {
  // The CLI's admin inventory is separate from the active-user picker directory.
  app.use('/api/admin/users', requireSession);
  app.get('/api/admin/users', async (c) => {
    requireAdmin(c.get('user'));
    return c.json(await listUsers(c.get('user')));
  });
  app.use('/api/users/*', requireSession);
  app.get('/api/users', async (c) => {
    return c.json(await listUsers(c.get('user')));
  });
  app.get('/api/users/mentionable', async (c) => c.json(await listMentionableUsers(c.get('user'))));
  app.post('/api/users', async (c) => {
    requireAdmin(c.get('user'));
    return c.json(await inviteUser(c.get('user').id, await body(c, inviteUserSchema)), 201);
  });
  app.patch('/api/users/me', async (c) =>
    c.json(await updateProfile(c.get('user').id, await body(c, updateProfileSchema))),
  );
  // Credentials and profile media are browser-only: API tokens cannot change them.
  // shortcut: temporary password login, remove with it
  app.post('/api/users/me/password', cookieOnly, async (c) => {
    if (!getBaseEnv().PASSWORD_LOGIN_ENABLED) throw new ApiError(404, 'NOT_FOUND');
    const input = await body(c, changePasswordSchema);
    await changeOwnPassword(c.get('user'), c.get('sessionId'), input);
    return c.body(null, 204);
  });
  // The raw image is the body; its type is sniffed from the bytes, not from Content-Type.
  app.put('/api/users/me/avatar', cookieOnly, async (c) =>
    c.json(await setOwnAvatar(c.get('user').id, Buffer.from(await c.req.arrayBuffer()))),
  );
  app.delete('/api/users/me/avatar', cookieOnly, async (c) =>
    c.json(await setOwnAvatar(c.get('user').id, null)),
  );
  app.get('/api/users/:id/avatar/:file', async (c) => {
    const { pathname, type } = await avatarFile(routeId(c), c.req.param('file'));
    const stream = await fileStore.get(pathname, { access: 'private' });
    if (!stream) throw new ApiError(404, 'NOT_FOUND');
    return new Response(stream, {
      headers: {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        // A new upload gets a new URL, so the bytes behind one never change.
        'Cache-Control': 'private, max-age=86400, immutable',
      },
    });
  });
  app.patch('/api/users/:id', async (c) => {
    requireAdmin(c.get('user'));
    return c.json(await updateUser(c.get('user').id, routeId(c), await body(c, updateUserSchema)));
  });
}
