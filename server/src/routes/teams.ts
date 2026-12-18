import type { Hono } from 'hono';
import { replaceTeamMembersSchema, teamInputSchema, teamListQuerySchema } from 'shared';
import { requireAdmin } from '../authz/users';
import { requireSession, type AppEnv } from '../lib/session';
import { body, query, routeId } from '../lib/validation';
import {
  createTeam,
  deleteTeam,
  listAdminTeams,
  listTeams,
  renameTeam,
  replaceTeamMembers,
} from '../services/teams';

export function registerTeamRoutes(app: Hono<AppEnv>) {
  app.use('/api/teams', requireSession);
  app.get('/api/teams', async (c) =>
    c.json(await listTeams(c.get('user'), query(c, teamListQuerySchema).mine === 'true')),
  );
  app.use('/api/admin/teams/*', requireSession);
  app.use('/api/admin/teams/*', async (c, next) => {
    requireAdmin(c.get('user'));
    await next();
  });
  app.get('/api/admin/teams', async (c) => c.json(await listAdminTeams()));
  app.post('/api/admin/teams', async (c) =>
    c.json(await createTeam(c.get('user'), (await body(c, teamInputSchema)).name), 201),
  );
  app.patch('/api/admin/teams/:id', async (c) =>
    c.json(await renameTeam(c.get('user'), routeId(c), (await body(c, teamInputSchema)).name)),
  );
  app.delete('/api/admin/teams/:id', async (c) => {
    await deleteTeam(c.get('user'), routeId(c));
    return c.body(null, 204);
  });
  app.put('/api/admin/teams/:id/members', async (c) =>
    c.json(
      await replaceTeamMembers(
        c.get('user'),
        routeId(c),
        (await body(c, replaceTeamMembersSchema)).userIds,
      ),
    ),
  );
}
