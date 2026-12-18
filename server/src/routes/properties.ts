import type { Hono } from 'hono';
import {
  createPropertySchema,
  filterOptionsQuerySchema,
  movePropertySchema,
  propertyListQuerySchema,
  suggestionQuerySchema,
  tagSuggestionQuerySchema,
  updatePropertySchema,
} from 'shared';
import { requireSession, type AppEnv } from '../lib/session';
import { body, query, routeId } from '../lib/validation';
import {
  createProperty,
  deleteProperty,
  getProperty,
  listProperties,
  listPropertyFilterOptions,
  moveProperty,
  suggestKeys,
  suggestTags,
  updateProperty,
} from '../services/properties';

export function registerPropertyRoutes(app: Hono<AppEnv>) {
  app.use('/api/properties/*', requireSession);
  app.use('/api/suggestions/*', requireSession);
  app.get('/api/projects/:id/properties', async (c) => {
    const filter = query(c, propertyListQuerySchema);
    return c.json(
      await listProperties(c.get('user'), routeId(c), {
        ...(filter.key === undefined ? {} : { key: filter.key }),
        ...(filter.tag === undefined ? {} : { tag: filter.tag }),
        ...(filter.q === undefined ? {} : { q: filter.q }),
        includeChildren: filter.includeChildren === 'true',
      }),
    );
  });
  app.get('/api/projects/:id/properties/filter-options', async (c) => {
    const { includeChildren } = query(c, filterOptionsQuerySchema);
    return c.json(
      await listPropertyFilterOptions(c.get('user'), routeId(c), includeChildren === 'true'),
    );
  });
  app.post('/api/projects/:id/properties', async (c) => {
    const input = await body(c, createPropertySchema);
    return c.json(await createProperty(c.get('user'), routeId(c), input), 201);
  });
  app.get('/api/properties/:id', async (c) => c.json(await getProperty(c.get('user'), routeId(c))));
  app.patch('/api/properties/:id', async (c) =>
    c.json(await updateProperty(c.get('user'), routeId(c), await body(c, updatePropertySchema))),
  );
  app.post('/api/properties/:id/move', async (c) =>
    c.json(await moveProperty(c.get('user'), routeId(c), await body(c, movePropertySchema))),
  );
  app.delete('/api/properties/:id', async (c) => {
    await deleteProperty(c.get('user'), routeId(c));
    return c.body(null, 204);
  });
  app.get('/api/suggestions/keys', async (c) => {
    const { q } = query(c, suggestionQuerySchema);
    return c.json(await suggestKeys(c.get('user'), q));
  });
  app.get('/api/suggestions/tags', async (c) => {
    const { q, projectId, includeChildren } = query(c, tagSuggestionQuerySchema);
    return c.json(await suggestTags(c.get('user'), q, projectId, includeChildren === 'true'));
  });
}
