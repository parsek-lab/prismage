import { index, jsonb, pgTable, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { TaskStatusChangePayload } from 'shared';
import { users } from './auth';
import { projects } from './core';
import { notificationType, resourceType } from './enums';

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: notificationType('type').notNull(),
    resourceType: resourceType('resource_type').notNull(),
    resourceId: uuid('resource_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'restrict' }),
    payload: jsonb('payload').$type<TaskStatusChangePayload>(),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('notifications_user_idx').on(t.userId, t.createdAt),
    // Referenced by push_deliveries' owner FK: a delivery cannot name another user's notification.
    unique('notifications_id_user_id_unique').on(t.id, t.userId),
  ],
);
