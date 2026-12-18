import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  type AnyPgColumn,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { projects } from './core';
import { taskStatus } from './enums';

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    status: taskStatus('status').notNull().default('todo'),
    assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'restrict' }),
    dueDate: date('due_date'),
    durationMinutes: integer('duration_minutes'),
    // A deleted parent frees only its direct subtasks; nesting rules live in the tasks service.
    parentId: uuid('parent_id').references((): AnyPgColumn => tasks.id, { onDelete: 'set null' }),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    teamOverride: boolean('team_override').notNull().default(false),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('tasks_title_length', sql`char_length(${t.title}) between 1 and 200`),
    check('tasks_description_length', sql`char_length(${t.description}) <= 10000`),
    index('tasks_project_idx').on(t.projectId),
    index('tasks_assignee_idx').on(t.assigneeId),
    check('tasks_tags_count', sql`cardinality(${t.tags}) <= 20`),
    check('tasks_duration_range', sql`${t.durationMinutes} between 1 and 100000`),
    check('tasks_not_own_parent', sql`${t.parentId} <> ${t.id}`),
    index('tasks_parent_idx').on(t.parentId),
  ],
);

export const taskSubscribers = pgTable(
  'task_subscribers',
  {
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.userId] })],
);

/** Per-user position of a task among the tasks with the same due date (or undated); unranked tasks sort first. */
export const taskRanks = pgTable(
  'task_ranks',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    rank: integer('rank').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.taskId] }), index('task_ranks_task_idx').on(t.taskId)],
);
