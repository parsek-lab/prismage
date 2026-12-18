import type { Hono } from 'hono';
import { auditQuerySchema, searchQuerySchema } from 'shared';
import { requireAdmin } from '../authz/users';
import { requireSession, type AppEnv } from '../lib/session';
import { query } from '../lib/validation';
import { listAudit } from '../services/audit';
import { search } from '../services/search';

export function registerSearchRoutes(app: Hono<AppEnv>) {
  app.use('/api/search', requireSession);
  app.use('/api/audit', requireSession);
  app.get('/api/search', async (c) =>
    c.json({ items: await search(c.get('user'), query(c, searchQuerySchema).q) }),
  );
  app.get('/api/audit', async (c) => {
    requireAdmin(c.get('user'));
    return c.json({ items: await listAudit(query(c, auditQuerySchema)) });
  });
}
