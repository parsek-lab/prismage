import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { projects } from './core';
import { assetKind, assetStatus } from './enums';
import { tasks } from './tasks';

export const assets = pgTable(
  'assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: assetKind('kind').notNull(),
    status: assetStatus('status').notNull(),
    name: text('name').notNull(),
    blobPathname: text('blob_pathname').unique(),
    url: text('url'),
    contentType: text('content_type'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    // Owning project. Nullable only as an M1 compatibility state: no writer records it yet.
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('assets_name_length', sql`char_length(${t.name}) between 1 and 255`),
    check('assets_url_length', sql`char_length(${t.url}) <= 2048`),
    check(
      'assets_kind_fields',
      sql`(${t.kind} = 'file' and ${t.blobPathname} is not null and ${t.url} is null) or (${t.kind} = 'link' and ${t.url} is not null and ${t.blobPathname} is null and ${t.status} = 'ready')`,
    ),
    check('assets_size_nonnegative', sql`${t.sizeBytes} >= 0`),
    index('assets_uploaded_by_idx').on(t.uploadedBy),
    index('assets_project_idx').on(t.projectId),
  ],
);
export const projectAssets = pgTable(
  'project_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Exactly one owner: the project, or the task (which then decides access).
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'cascade' }),
    // Creator exception inherited from a task on detach; only meaningful on a project link.
    inheritedCreatorId: uuid('inherited_creator_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    // Tags belong to the link: one asset linked to two projects has separate tags.
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    teamOverride: boolean('team_override').notNull().default(false),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('project_assets_project_asset_unique').on(t.projectId, t.assetId),
    uniqueIndex('project_assets_task_asset_unique').on(t.taskId, t.assetId),
    index('project_assets_asset_idx').on(t.assetId),
    index('project_assets_tags_idx').using('gin', t.tags),
    check('project_assets_tags_count', sql`cardinality(${t.tags}) <= 20`),
    check('project_assets_one_owner', sql`num_nonnulls(${t.projectId}, ${t.taskId}) = 1`),
    check(
      'project_assets_inherited_creator_project_only',
      sql`${t.inheritedCreatorId} is null or ${t.taskId} is null`,
    ),
  ],
);
