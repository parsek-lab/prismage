import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

const ORIGIN_A = 'https://prismage.example.test';
const ORIGIN_B = 'https://terotero.example.test';
const endpointHash = (seed: string) => createHash('sha256').update(seed).digest('hex');

/**
 * Push v1 storage: additive tables, account-wide preferences, origin-scoped
 * subscriptions/deliveries and the constraints the outbox relies on.
 * Section 9.1 of docs/specs/push-notifications-contracts.md is normative here.
 */
it('adds origin-scoped push tables without touching existing rows', () =>
  withMigrationSchema('push_w1', async ({ sql, namespace, files, apply }) => {
    const target = files.find((name) => name.startsWith('0037_'));
    if (!target) throw new Error('Missing push migration');
    for (const file of files.filter((name) => name < target)) await apply(file);

    const owner = randomUUID();
    const other = randomUUID();
    const project = randomUUID();
    const notification = randomUUID();
    const session = randomUUID();
    await sql`insert into users (id, email, status) values
      (${owner}, ${`${owner}@migration.invalid`}, 'active'),
      (${other}, ${`${other}@migration.invalid`}, 'active')`;
    await sql`insert into projects (id, name) values (${project}, 'Home')`;
    await sql`insert into sessions (id, user_id, expires_at) values
      (${session}, ${owner}, now() + interval '30 days')`;
    await sql`insert into notifications (id, user_id, type, resource_type, resource_id, project_id)
      values (${notification}, ${owner}, 'task_assigned', 'task', ${randomUUID()}, ${project})`;

    await apply(target);

    // Additive only: pre-existing rows survive and nothing is backfilled.
    expect(await sql`select id, user_id from notifications`).toEqual([
      { id: notification, user_id: owner },
    ]);
    expect(await sql`select count(*)::int as count from notification_preferences`).toEqual([
      { count: 0 },
    ]);
    expect(await sql`select count(*)::int as count from notification_type_preferences`).toEqual([
      { count: 0 },
    ]);

    // Preferences default to consent off, revision 0 and a generated channel generation.
    await sql`insert into notification_preferences (user_id) values (${owner})`;
    const [preferences] = await sql`
      select push_enabled, revision, generation, enabled_since from notification_preferences`;
    expect(preferences).toMatchObject({ push_enabled: false, revision: 0, enabled_since: null });
    expect(preferences!.generation).toMatch(/^[0-9a-f-]{36}$/);
    await expect(
      sql`update notification_preferences set revision = -1 where user_id = ${owner}`,
    ).rejects.toMatchObject({ constraint_name: 'notification_preferences_revision_range' });
    await expect(
      sql`update notification_preferences set push_enabled = true where user_id = ${owner}`,
    ).rejects.toMatchObject({
      constraint_name: 'notification_preferences_enabled_since_matches_switch',
    });
    await sql`update notification_preferences set push_enabled = true, enabled_since = now()
      where user_id = ${owner}`;

    // Type preferences: one row per (user, type), switch and timestamp kept consistent.
    await sql`insert into notification_type_preferences (user_id, type, enabled, enabled_since)
      values (${owner}, 'task_assigned', true, now())`;
    await expect(
      sql`insert into notification_type_preferences (user_id, type, enabled) values
        (${owner}, 'task_assigned', false)`,
    ).rejects.toMatchObject({ constraint_name: 'notification_type_preferences_user_id_type_pk' });
    await expect(
      sql`insert into notification_type_preferences (user_id, type, enabled, enabled_since)
        values (${owner}, 'project_shared', true, null)`,
    ).rejects.toMatchObject({
      constraint_name: 'notification_type_preferences_enabled_since_matches_switch',
    });
    await expect(
      sql`insert into notification_type_preferences (user_id, type, enabled, enabled_since)
        values (${randomUUID()}, 'project_shared', true, now())`,
    ).rejects.toMatchObject({
      constraint_name: 'notification_type_preferences_user_fk',
    });

    await sql`insert into notification_preferences (user_id) values (${other})`;
    const subscription = randomUUID();
    const binding = randomUUID();
    const liveSubscription = (id: string, userId: string, origin: string, seed: string) => sql`
      insert into push_subscriptions
        (id, user_id, origin, session_id, endpoint_hash, endpoint, p256dh, auth, key_id, binding_id, expires_at)
      values (${id}, ${userId}, ${origin}, ${session}, ${endpointHash(seed)},
        ${`https://push.example.test/${seed}`}, 'p256dh', 'auth', 'vapid-1', ${binding},
        now() + interval '30 days')`;
    await liveSubscription(subscription, owner, ORIGIN_A, 'one');
    const [live] = await sql`
      select origin, revoked_at, enabled_since, last_confirmed_at from push_subscriptions`;
    expect(live).toMatchObject({ origin: ORIGIN_A, revoked_at: null });

    // One endpoint hash per database: no ownership transfer between users or origins.
    await liveSubscription(randomUUID(), other, ORIGIN_B, 'two');
    // Same endpoint, another owner or origin: rejected, never transferred.
    await expect(liveSubscription(randomUUID(), other, ORIGIN_B, 'one')).rejects.toMatchObject({
      constraint_name: 'push_subscriptions_endpoint_hash_unique',
    });
    expect(
      await sql`select indexname from pg_indexes
        where schemaname = ${namespace} and indexname = 'push_subscriptions_id_user_id_origin_unique'`,
    ).toHaveLength(1);
    await expect(
      sql`insert into push_subscriptions
        (user_id, origin, endpoint_hash, endpoint, p256dh, auth, key_id, binding_id, expires_at)
        values (${owner}, ${ORIGIN_A}, 'not-a-hash', 'https://push.example.test/x', 'p256dh', 'auth',
          'vapid-1', ${randomUUID()}, now())`,
    ).rejects.toMatchObject({ constraint_name: 'push_subscriptions_endpoint_hash_format' });
    // Revoked tombstones may drop provider material; live rows may not.
    await expect(
      sql`insert into push_subscriptions
        (user_id, origin, endpoint_hash, key_id, binding_id, expires_at)
        values (${owner}, ${ORIGIN_A}, ${endpointHash('empty')}, 'vapid-1', ${randomUUID()}, now())`,
    ).rejects.toMatchObject({ constraint_name: 'push_subscriptions_live_material_required' });
    await sql`insert into push_subscriptions
      (user_id, origin, endpoint_hash, key_id, binding_id, expires_at, revoked_at)
      values (${owner}, ${ORIGIN_A}, ${endpointHash('tombstone')}, 'vapid-1', ${randomUUID()},
        now(), now())`;
    await expect(
      sql`insert into push_subscriptions
        (user_id, origin, endpoint_hash, endpoint, p256dh, auth, key_id, binding_id, label, expires_at)
        values (${owner}, ${ORIGIN_A}, ${endpointHash('label')}, 'https://push.example.test/label',
          'p256dh', 'auth', 'vapid-1', ${randomUUID()}, ${'x'.repeat(81)}, now())`,
    ).rejects.toMatchObject({ constraint_name: 'push_subscriptions_label_length' });
    // A lost session fails closed by nulling the reference instead of revoking the row.
    await sql`delete from sessions where id = ${session}`;
    expect(await sql`select session_id from push_subscriptions where id = ${subscription}`).toEqual(
      [{ session_id: null }],
    );

    const delivery = randomUUID();
    const insertDelivery = (
      id: string,
      userId: string,
      origin: string,
      notificationId = notification,
      subscriptionId = subscription,
      notificationBinding = binding,
    ) => sql`
      insert into push_deliveries
        (id, user_id, notification_id, subscription_id, origin, channel_generation,
         type_generation, binding_id, expires_at)
      select ${id}, ${userId}, ${notificationId}, ${subscriptionId}, ${origin},
        preferences.generation, type_preferences.generation, ${notificationBinding},
        now() + interval '1 hour'
      from notification_preferences as preferences
      join notification_type_preferences as type_preferences
        on type_preferences.user_id = preferences.user_id and type_preferences.type = 'task_assigned'
      where preferences.user_id = ${owner}`;
    await insertDelivery(delivery, owner, ORIGIN_A);
    expect(await sql`select state, attempts, outcome from push_deliveries`).toEqual([
      { state: 'pending', attempts: 0, outcome: null },
    ]);

    // Ownership FKs: a delivery may not name another user's notification or origin's device.
    await expect(
      insertDelivery(randomUUID(), other, ORIGIN_A, notification, subscription, randomUUID()),
    ).rejects.toMatchObject({ constraint_name: 'push_deliveries_notification_owner_fk' });
    await expect(
      insertDelivery(randomUUID(), owner, ORIGIN_B, notification, subscription, randomUUID()),
    ).rejects.toMatchObject({
      constraint_name: 'push_deliveries_subscription_owner_fk',
    });
    await expect(insertDelivery(randomUUID(), owner, ORIGIN_A)).rejects.toMatchObject({
      constraint_name: 'push_deliveries_notification_binding_unique',
    });

    // State machine, attempt budget and lease pairing.
    await expect(
      sql`update push_deliveries set state = 'sending' where id = ${delivery}`,
    ).rejects.toMatchObject({ constraint_name: 'push_deliveries_state_allowed' });
    await expect(
      sql`update push_deliveries set attempts = 6 where id = ${delivery}`,
    ).rejects.toMatchObject({ constraint_name: 'push_deliveries_attempts_range' });
    await expect(
      sql`update push_deliveries set state = 'leased' where id = ${delivery}`,
    ).rejects.toMatchObject({ constraint_name: 'push_deliveries_lease_matches_state' });
    await expect(
      sql`update push_deliveries set lease_token = ${randomUUID()} where id = ${delivery}`,
    ).rejects.toMatchObject({ constraint_name: 'push_deliveries_lease_matches_state' });
    await sql`update push_deliveries
      set state = 'leased', attempts = 1, lease_token = ${randomUUID()},
        lease_until = now() + interval '45 seconds'
      where id = ${delivery}`;
    await expect(
      sql`update push_deliveries set outcome = 'ok' where id = ${delivery}`,
    ).rejects.toMatchObject({ constraint_name: 'push_deliveries_outcome_allowed' });
    await sql`update push_deliveries
      set state = 'accepted', outcome = 'accepted', accepted_at = now(),
        finished_at = now(), lease_token = null, lease_until = null
      where id = ${delivery}`;

    // Claim and cleanup scans are partial indexes on the state they serve.
    const indexes = await sql`select indexname, indexdef from pg_indexes
      where schemaname = ${namespace}
        and indexname in ('push_deliveries_pending_idx', 'push_deliveries_leased_idx',
          'push_deliveries_user_notification_idx', 'push_subscriptions_user_session_idx')`;
    const definitions = Object.fromEntries(
      indexes.map((row) => [row.indexname as string, row.indexdef as string]),
    );
    expect(Object.keys(definitions).sort()).toEqual([
      'push_deliveries_leased_idx',
      'push_deliveries_pending_idx',
      'push_deliveries_user_notification_idx',
      'push_subscriptions_user_session_idx',
    ]);
    expect(definitions.push_deliveries_pending_idx).toContain("WHERE (state = 'pending'");
    expect(definitions.push_deliveries_leased_idx).toContain("WHERE (state = 'leased'");
    // Ownership FK target for notifications, added by this migration only.
    expect(
      await sql`select conname from pg_constraint
        where conname = 'notifications_id_user_id_unique' and connamespace = ${namespace}::regnamespace`,
    ).toHaveLength(1);
  }));
