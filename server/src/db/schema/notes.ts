import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth';
import { projects } from './core';
import { tasks } from './tasks';

export const notes = pgTable(
  'notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Exactly one owner: the project, or the task (which then decides access).
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    teamOverride: boolean('team_override').notNull().default(false),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('notes_body_length', sql`char_length(${t.body}) between 1 and 20000`),
    check('notes_one_owner', sql`num_nonnulls(${t.projectId}, ${t.taskId}) = 1`),
    index('notes_project_idx').on(t.projectId),
    index('notes_task_idx').on(t.taskId),
  ],
);
