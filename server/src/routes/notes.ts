import type { Hono } from 'hono';
import {
  createNoteSchema,
  moveItemSchema,
  projectNoteFilterOptionsQuerySchema,
  projectNoteListQuerySchema,
  updateNoteSchema,
} from 'shared';
import { requireSession, type AppEnv } from '../lib/session';
import { body, query, routeId } from '../lib/validation';
import {
  createNote,
  deleteNote,
  listNoteFilterOptions,
  listProjectNotes,
  moveNote,
  noteDetail,
  updateNote,
} from '../services/notes';

export function registerNoteRoutes(app: Hono<AppEnv>) {
  app.use('/api/notes/*', requireSession);
  app.get('/api/projects/:id/notes', async (c) => {
    const filter = query(c, projectNoteListQuerySchema);
    return c.json(
      await listProjectNotes(c.get('user'), routeId(c), filter.includeChildren === 'true', {
        ...(filter.q === undefined ? {} : { q: filter.q }),
        ...(filter.author === undefined ? {} : { authorId: filter.author }),
        hideTaskItems: filter.hideTaskItems === 'true',
      }),
    );
  });
  app.get('/api/projects/:id/notes/filter-options', async (c) => {
    const { includeChildren, hideTaskItems } = query(c, projectNoteFilterOptionsQuerySchema);
    return c.json(
      await listNoteFilterOptions(
        c.get('user'),
        routeId(c),
        includeChildren === 'true',
        hideTaskItems === 'true',
      ),
    );
  });
  app.post('/api/projects/:id/notes', async (c) =>
    c.json(await createNote(c.get('user'), routeId(c), await body(c, createNoteSchema)), 201),
  );
  app.get('/api/notes/:id', async (c) => c.json(await noteDetail(c.get('user'), routeId(c))));
  app.patch('/api/notes/:id', async (c) =>
    c.json(await updateNote(c.get('user'), routeId(c), await body(c, updateNoteSchema))),
  );
  app.post('/api/notes/:id/move', async (c) =>
    c.json(await moveNote(c.get('user'), routeId(c), (await body(c, moveItemSchema)).projectId)),
  );
  app.delete('/api/notes/:id', async (c) => {
    await deleteNote(c.get('user'), routeId(c));
    return c.body(null, 204);
  });
}
