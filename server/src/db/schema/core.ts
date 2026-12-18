import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { projectAssets } from './assets';
import { projectStatus } from './enums';

const timestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    description: text('description'),
    status: projectStatus('status').notNull().default('planned'),
    // One level only, enforced in `updateProject`; a deleted parent frees its children.
    parentId: uuid('parent_id').references((): AnyPgColumn => projects.id, {
      onDelete: 'set null',
    }),
    coverLinkId: uuid('cover_link_id').references((): AnyPgColumn => projectAssets.id, {
      onDelete: 'set null',
    }),
    ...timestamps(),
  },
  (t) => [
    check('projects_name_length', sql`char_length(${t.name}) between 1 and 200`),
    check('projects_description_length', sql`char_length(${t.description}) <= 5000`),
    check('projects_not_own_parent', sql`${t.parentId} <> ${t.id}`),
    index('projects_parent_idx').on(t.parentId),
  ],
);
