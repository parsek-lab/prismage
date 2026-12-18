import type { Hono } from 'hono';
import {
  createTaskSchema,
  idSchema,
  moveTaskRankSchema,
  projectTaskListQuerySchema,
  taskListQuerySchema,
  taskFilterOptionsQuerySchema,
  taskDeleteSchema,
  taskMovePreviewQuerySchema,
  taskMoveSchema,
  taskParentOptionsQuerySchema,
  updateTaskSchema,
} from 'shared';
import { listTaskNotes } from '../services/notes';
import { requireSession, type AppEnv } from '../lib/session';
import { body, optionalBody, query, routeId, validate } from '../lib/validation';
import {
  changeTaskSubscription,
  listTaskSubscribers,
  listTaskAssets,
  listTaskAssignees,
  listTaskFilterOptions,
  listTaskParentOptions,
  listTaskSubtasks,
  getTaskSchedule,
  createTask,
  deleteTask,
  listMyTasks,
  moveTaskRank,
  listProjectTasks,
  moveTask,
  previewTaskDeletion,
  previewTaskMove,
  taskDetail,
  updateTask,
} from '../services/tasks';

export function registerTaskRoutes(app: Hono<AppEnv>) {
  app.get('/api/projects/:id/tasks/assignees', async (c) =>
    c.json(await listTaskAssignees(c.get('user'), routeId(c))),
  );
  app.use('/api/tasks/*', requireSession);
  app.get('/api/tasks', async (c) => {
    const filter = query(c, taskListQuerySchema);
    return c.json(
      await listMyTasks(c.get('user'), {
        ...filter,
        dueSoon: filter.dueSoon === 'true',
        hideDone: filter.hideDone === 'true',
        includeArchived: filter.includeArchived === 'true',
      }),
    );
  });
  app.get('/api/tasks/filter-options', async (c) => {
    const scope = query(c, taskFilterOptionsQuerySchema);
    return c.json(
      await listTaskFilterOptions(c.get('user'), {
        ...scope,
        includeChildren: scope.includeChildren === 'true',
      }),
    );
  });
  app.get('/api/tasks/parent-options', async (c) =>
    c.json(await listTaskParentOptions(c.get('user'), query(c, taskParentOptionsQuerySchema))),
  );
  app.get('/api/projects/:id/tasks', async (c) => {
    const filter = query(c, projectTaskListQuerySchema);
    return c.json(
      await listProjectTasks(
        c.get('user'),
        routeId(c),
        filter.assignee,
        filter.includeChildren === 'true',
        {
          ...filter,
          hideDone: filter.hideDone === 'true',
          includeArchived: filter.includeArchived === 'true',
        },
      ),
    );
  });
  app.post('/api/projects/:id/tasks', async (c) =>
    c.json(await createTask(c.get('user'), routeId(c), await body(c, createTaskSchema)), 201),
  );
  app.get('/api/tasks/:id/subscribers', async (c) =>
    c.json(await listTaskSubscribers(c.get('user'), routeId(c))),
  );
  app.get('/api/tasks/:id/subtasks', async (c) =>
    c.json(await listTaskSubtasks(c.get('user'), routeId(c))),
  );
  app.get('/api/tasks/:id/schedule', async (c) =>
    c.json(await getTaskSchedule(c.get('user'), routeId(c))),
  );
  app.put('/api/tasks/:id/subscribers/:userId', async (c) =>
    c.json(
      await changeTaskSubscription(
        c.get('user'),
        routeId(c),
        validate(idSchema, c.req.param('userId')),
        true,
      ),
    ),
  );
  app.delete('/api/tasks/:id/subscribers/:userId', async (c) => {
    await changeTaskSubscription(
      c.get('user'),
      routeId(c),
      validate(idSchema, c.req.param('userId')),
      false,
    );
    return c.body(null, 204);
  });
  app.get('/api/tasks/:id/notes', async (c) =>
    c.json(await listTaskNotes(c.get('user'), routeId(c))),
  );
  app.get('/api/tasks/:id/assets', async (c) =>
    c.json(await listTaskAssets(c.get('user'), routeId(c))),
  );
  // Read-only previews: the assets a deletion or a move would affect, and a fingerprint binding the confirmation.
  app.get('/api/tasks/:id/deletion-preview', async (c) =>
    c.json(await previewTaskDeletion(c.get('user'), routeId(c))),
  );
  app.get('/api/tasks/:id/move-preview', async (c) =>
    c.json(
      await previewTaskMove(
        c.get('user'),
        routeId(c),
        query(c, taskMovePreviewQuerySchema).projectId,
      ),
    ),
  );
  app.post('/api/tasks/:id/move', async (c) => {
    const input = await body(c, taskMoveSchema);
    return c.json(await moveTask(c.get('user'), routeId(c), input.projectId, input.fingerprint));
  });
  app.put('/api/tasks/:id/rank', async (c) => {
    await moveTaskRank(c.get('user'), routeId(c), (await body(c, moveTaskRankSchema)).beforeId);
    return c.body(null, 204);
  });
  app.get('/api/tasks/:id', async (c) => c.json(await taskDetail(c.get('user'), routeId(c))));
  app.patch('/api/tasks/:id', async (c) =>
    c.json(await updateTask(c.get('user'), routeId(c), await body(c, updateTaskSchema))),
  );
  app.delete('/api/tasks/:id', async (c) => {
    await deleteTask(c.get('user'), routeId(c), await optionalBody(c, taskDeleteSchema));
    return c.body(null, 204);
  });
}
