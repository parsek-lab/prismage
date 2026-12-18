import type { Hono } from 'hono';
import { notificationListQuerySchema, STALE_READ_DAYS, staleReadQuerySchema } from 'shared';
import { requireSession, type AppEnv } from '../lib/session';
import { query, routeId } from '../lib/validation';
import {
  deleteNotification,
  deleteStaleReadNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  readableNotification,
} from '../services/notifications';

export function registerNotificationRoutes(app: Hono<AppEnv>) {
  app.use('/api/notifications/*', requireSession);
  app.get('/api/notifications', async (c) =>
    c.json(
      await listNotifications(c.get('user'), {
        unread: query(c, notificationListQuerySchema).unread === 'true',
      }),
    ),
  );
  // Registered before `/:id` so the literal segment is never parsed as a notification ID.
  app.delete('/api/notifications/stale-read', async (c) =>
    c.json(
      await deleteStaleReadNotifications(
        c.get('user'),
        query(c, staleReadQuerySchema).olderThanDays ?? STALE_READ_DAYS,
      ),
    ),
  );
  app.get('/api/notifications/:id', async (c) =>
    c.json(await readableNotification(c.get('user'), routeId(c))),
  );
  app.post('/api/notifications/read-all', async (c) =>
    c.json(await markAllNotificationsRead(c.get('user'))),
  );
  app.post('/api/notifications/:id/read', async (c) =>
    c.json(await markNotificationRead(c.get('user'), routeId(c))),
  );
  app.delete('/api/notifications/:id', async (c) =>
    c.json(await deleteNotification(c.get('user'), routeId(c))),
  );
}
