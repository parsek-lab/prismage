import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { projects } from './core';
import { resourceType, teamLevel } from './enums';

export const teams = pgTable(
  'teams',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    // Set only on a user's private team: unique, so one per user. Created by a trigger on `users`.
    ownerId: uuid('owner_id')
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Private teams are all named alike, so only normal teams need unique names.
    uniqueIndex('teams_name_unique')
      .on(sql`lower(${t.name})`)
      .where(sql`${t.ownerId} is null`),
    check('teams_name_length', sql`char_length(${t.name}) between 1 and 100`),
  ],
);

export const teamMembers = pgTable(
  'team_members',
  {
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    index('team_members_user_idx').on(t.userId),
  ],
);

export const projectTeams = pgTable(
  'project_teams',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    level: teamLevel('level').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.teamId] }),
    index('project_teams_team_idx').on(t.teamId),
  ],
);

// Polymorphic, so no foreign key on resource_id: item deletes must clear these rows.
export const itemTeams = pgTable(
  'item_teams',
  {
    resourceType: resourceType('resource_type').notNull(),
    resourceId: uuid('resource_id').notNull(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    level: teamLevel('level').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.resourceType, t.resourceId, t.teamId] }),
    index('item_teams_team_idx').on(t.teamId),
    check('item_teams_items_only', sql`${t.resourceType} <> 'project'`),
  ],
);
