import { sql } from 'drizzle-orm';
import { boolean, check, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { IDENTITY_KINDS } from 'shared';
import { auditAction, themeSetting, userStatus } from './enums';

const timestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull().unique(),
    googleSub: text('google_sub').unique(),
    // Temporary password login only; never serialized.
    passwordHash: text('password_hash'),
    name: text('name'),
    avatarUrl: text('avatar_url'),
    isAdmin: boolean('is_admin').notNull().default(false),
    status: userStatus('status').notNull(),
    locale: text('locale').notNull().default('en'),
    theme: themeSetting('theme').notNull().default('system'),
    ...timestamps(),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    // Immutable; 'service' rows are agent identities that only authenticate with admin-issued tokens.
    identityKind: text('identity_kind', { enum: IDENTITY_KINDS }).notNull().default('person'),
  },
  (t) => [
    check('users_email_normalized', sql`${t.email} = lower(btrim(${t.email}))`),
    check('users_identity_kind', sql`${t.identityKind} in ('person', 'service')`),
    // Retained guard: no writer, old or new, can give a service identity a login credential.
    check(
      'users_service_identity',
      sql`${t.identityKind} = 'person' or (not ${t.isAdmin} and ${t.passwordHash} is null and ${t.googleSub} is null and ${t.lastLoginAt} is null and ${t.status} <> 'invited' and ${t.email} ~ '^service-[0-9a-f-]{36}@agents\\.invalid$')`,
    ),
  ],
);
export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
});
export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  actorId: uuid('actor_id').references(() => users.id, { onDelete: 'restrict' }),
  action: auditAction('action').notNull(),
  resourceType: text('resource_type').notNull(),
  resourceId: uuid('resource_id'),
  meta: jsonb('meta')
    .$type<{
      ids?: string[];
      fields?: string[];
      tokenId?: string;
      scope?: 'read' | 'write';
      expiresAt?: string;
    }>()
    .notNull()
    .default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
