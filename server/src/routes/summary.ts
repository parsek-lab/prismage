import type { Hono } from 'hono';
import type { Summary } from 'shared';
import { getDb } from '../db/client';
import { requireSession, type AppEnv } from '../lib/session';
import { unreadCount } from '../services/notifications';
import { countMyTasks } from '../services/tasks';

export function registerSummaryRoutes(app: Hono<AppEnv>) {
  app.use('/api/summary', requireSession);
  app.get('/api/summary', async (c) => {
    const actor = c.get('user');
    const db = getDb();
    const [unreadNotifications, taskCounts] = await Promise.all([
      unreadCount(actor, db),
      countMyTasks(actor, db),
    ]);
    return c.json({ unreadNotifications, ...taskCounts } satisfies Summary);
  });
}
