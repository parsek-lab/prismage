import type { Hono } from 'hono';
import {
  createProjectSchema,
  projectDeleteSchema,
  projectListQuerySchema,
  replaceProjectTeamsSchema,
  updateProjectSchema,
} from 'shared';
import { requireProject, requireProjectAdmin } from '../authz';
import { requireAdmin } from '../authz/users';
import { requireSession, type AppEnv } from '../lib/session';
import { body, optionalBody, query, routeId } from '../lib/validation';
import {
  createProject,
  deleteProject,
  listProjects,
  previewProjectDeletion,
  projectDetail,
  updateProject,
  listProjectTeams,
  replaceProjectTeams,
  listAdminProjects,
  replaceAdminProjectTeams,
} from '../services/projects';

export function registerProjectRoutes(app: Hono<AppEnv>) {
  app.use('/api/admin/projects/*', requireSession);
  app.get('/api/admin/projects', async (c) => {
    requireAdmin(c.get('user'));
    return c.json(await listAdminProjects(c.get('user')));
  });
  app.put('/api/admin/projects/:id/teams', async (c) => {
    requireAdmin(c.get('user'));
    return c.json(
      await replaceAdminProjectTeams(
        c.get('user'),
        routeId(c),
        (await body(c, replaceProjectTeamsSchema)).teams,
      ),
    );
  });
  app.use('/api/projects/*', requireSession);
  app.get('/api/projects', async (c) => {
    const filter = query(c, projectListQuerySchema);
    return c.json(
      await listProjects(c.get('user'), {
        hasOpenTasks: filter.hasOpenTasks === 'true',
        hasTodoTasks: filter.hasTodoTasks === 'true',
        hasMyTodoTasks: filter.hasMyTodoTasks === 'true',
        ...(filter.status === undefined ? {} : { status: filter.status }),
        ...(filter.q === undefined ? {} : { q: filter.q }),
      }),
    );
  });
  app.post('/api/projects', async (c) => {
    const user = c.get('user');
    return c.json(await createProject(user, await body(c, createProjectSchema)), 201);
  });
  app.get('/api/projects/:id', async (c) => {
    const user = c.get('user');
    const id = routeId(c);
    await requireProject(user, id, 'read');
    return c.json(await projectDetail(user, id));
  });
  app.get('/api/projects/:id/teams', async (c) => {
    return c.json(await listProjectTeams(c.get('user'), routeId(c)));
  });
  app.put('/api/projects/:id/teams', async (c) => {
    const user = c.get('user');
    const id = routeId(c);
    await requireProject(user, id, 'write');
    return c.json(
      await replaceProjectTeams(user, id, (await body(c, replaceProjectTeamsSchema)).teams),
    );
  });
  app.patch('/api/projects/:id', async (c) => {
    const user = c.get('user');
    const id = routeId(c);
    await requireProject(user, id, 'write');
    return c.json(await updateProject(user, id, await body(c, updateProjectSchema)));
  });
  // Read-only: the assets a deletion would affect, and a fingerprint binding the confirmation.
  app.get('/api/projects/:id/deletion-preview', async (c) =>
    c.json(await previewProjectDeletion(c.get('user'), routeId(c))),
  );
  app.delete('/api/projects/:id', async (c) => {
    const user = c.get('user');
    const id = routeId(c);
    const choice = await optionalBody(c, projectDeleteSchema);
    await requireProjectAdmin(user, id);
    await deleteProject(user, id, choice);
    return c.body(null, 204);
  });
}
