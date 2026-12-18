import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sessions, users } from './auth';
import { notificationType } from './enums';
import { notifications } from './notifications';

/**
 * Push v1 storage (docs/specs/push-notifications-contracts.md, section 9.1).
 * Preferences are account-wide; every subscription and delivery row carries the
 * canonical origin that created it, because two instances may share one database.
 */

/** Delivery progression. `leased` alone owns the lease columns. */
export const PUSH_DELIVERY_STATES = [
  'pending',
  'leased',
  'accepted',
  'cancelled',
  'expired',
  'failed',
] as const;
/** Terminal reason recorded once a delivery stops being retried. */
export const PUSH_DELIVERY_OUTCOMES = [
  'accepted',
  'disabled',
  'unreadable',
  'read',
  'revoked',
  'expired',
  'provider_gone',
  'rate_limited',
  'provider_error',
  'network',
  'invalid_payload',
  'credentials',
] as const;
export const PUSH_MAX_DELIVERY_ATTEMPTS = 5;

const sqlList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(', '));

export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    pushEnabled: boolean('push_enabled').notNull().default(false),
    // Master consent is enabled exactly when this is set; the pair is the cutoff
    // that stops a late enqueue from resurrecting a disabled channel.
    enabledSince: timestamp('enabled_since', { withTimezone: true }),
    generation: uuid('generation').notNull().defaultRandom(),
    revision: integer('revision').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('notification_preferences_revision_range', sql`${t.revision} >= 0`),
    check(
      'notification_preferences_enabled_since_matches_switch',
      sql`${t.pushEnabled} = (${t.enabledSince} is not null)`,
    ),
  ],
);

export const notificationTypePreferences = pgTable(
  'notification_type_preferences',
  {
    userId: uuid('user_id').notNull(),
    type: notificationType('type').notNull(),
    enabled: boolean('enabled').notNull(),
    enabledSince: timestamp('enabled_since', { withTimezone: true }),
    generation: uuid('generation').notNull().defaultRandom(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.type] }),
    // Preferences own their type rows; naming the key keeps it below the 63-byte limit.
    foreignKey({
      name: 'notification_type_preferences_user_fk',
      columns: [t.userId],
      foreignColumns: [notificationPreferences.userId],
    }).onDelete('cascade'),
    check(
      'notification_type_preferences_enabled_since_matches_switch',
      sql`${t.enabled} = (${t.enabledSince} is not null)`,
    ),
  ],
);

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    // Canonical APP_URL origin that enrolled this row. Never request-supplied.
    origin: text('origin').notNull(),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    // Lowercase SHA-256 hex of the canonical endpoint href. Unique across the whole
    // database, so one browser endpoint can never be owned by two users or origins.
    endpointHash: text('endpoint_hash').notNull(),
    endpoint: text('endpoint'),
    p256dh: text('p256dh'),
    auth: text('auth'),
    keyId: text('key_id').notNull(),
    bindingId: uuid('binding_id').notNull(),
    label: text('label'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    enabledSince: timestamp('enabled_since', { withTimezone: true }).notNull().defaultNow(),
    lastConfirmedAt: timestamp('last_confirmed_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'push_subscriptions_user_fk',
      columns: [t.userId],
      foreignColumns: [notificationPreferences.userId],
    }).onDelete('cascade'),
    uniqueIndex('push_subscriptions_endpoint_hash_unique').on(t.endpointHash),
    // Owner-scoped origin uniqueness: referenced by deliveries' composite owner FK.
    unique('push_subscriptions_id_user_id_origin_unique').on(t.id, t.userId, t.origin),
    index('push_subscriptions_user_session_idx').on(t.userId, t.sessionId),
    check('push_subscriptions_endpoint_hash_format', sql`${t.endpointHash} ~ '^[0-9a-f]{64}$'`),
    check('push_subscriptions_origin_length', sql`char_length(${t.origin}) between 1 and 2048`),
    check(
      'push_subscriptions_label_length',
      sql`${t.label} is null or char_length(${t.label}) between 1 and 80`,
    ),
    // Revoked tombstones may drop provider material; live rows must keep it.
    check(
      'push_subscriptions_live_material_required',
      sql`${t.revokedAt} is not null or (${t.endpoint} is not null and ${t.p256dh} is not null and ${t.auth} is not null)`,
    ),
  ],
);

export const pushDeliveries = pgTable(
  'push_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    notificationId: uuid('notification_id').notNull(),
    subscriptionId: uuid('subscription_id').notNull(),
    origin: text('origin').notNull(),
    // Consent snapshot taken at enqueue time; a later generation change invalidates it.
    channelGeneration: uuid('channel_generation').notNull(),
    typeGeneration: uuid('type_generation').notNull(),
    bindingId: uuid('binding_id').notNull(),
    state: text('state').notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    nextAt: timestamp('next_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    outcome: text('outcome'),
  },
  (t) => [
    // One delivery per (notification, device binding): duplicate enqueue is a no-op.
    unique('push_deliveries_notification_binding_unique').on(
      t.notificationId,
      t.subscriptionId,
      t.bindingId,
    ),
    foreignKey({
      name: 'push_deliveries_notification_owner_fk',
      columns: [t.notificationId, t.userId],
      foreignColumns: [notifications.id, notifications.userId],
    }).onDelete('cascade'),
    // Same owner and same origin as the subscription: neither instance may claim
    // or send another origin's work, and cross-user ownership cannot be forged.
    foreignKey({
      name: 'push_deliveries_subscription_owner_fk',
      columns: [t.subscriptionId, t.userId, t.origin],
      foreignColumns: [pushSubscriptions.id, pushSubscriptions.userId, pushSubscriptions.origin],
    }).onDelete('cascade'),
    index('push_deliveries_pending_idx')
      .on(t.nextAt, t.id)
      .where(sql`${t.state} = 'pending'`),
    index('push_deliveries_leased_idx')
      .on(t.leaseUntil, t.id)
      .where(sql`${t.state} = 'leased'`),
    index('push_deliveries_user_notification_idx').on(t.userId, t.notificationId),
    check('push_deliveries_state_allowed', sql`${t.state} in (${sqlList(PUSH_DELIVERY_STATES)})`),
    check(
      'push_deliveries_outcome_allowed',
      sql`${t.outcome} is null or ${t.outcome} in (${sqlList(PUSH_DELIVERY_OUTCOMES)})`,
    ),
    check(
      'push_deliveries_attempts_range',
      sql`${t.attempts} between 0 and ${sql.raw(String(PUSH_MAX_DELIVERY_ATTEMPTS))}`,
    ),
    // A lease is all-or-nothing and belongs to the leased state only.
    check(
      'push_deliveries_lease_matches_state',
      sql`num_nonnulls(${t.leaseToken}, ${t.leaseUntil}) in (0, 2) and (${t.state} = 'leased') = (${t.leaseToken} is not null)`,
    ),
    check('push_deliveries_origin_length', sql`char_length(${t.origin}) between 1 and 2048`),
  ],
);
