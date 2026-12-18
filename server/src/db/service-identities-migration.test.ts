import { createHash, randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

// These writes reproduce what code without service-identity awareness (the pre-0039 server,
// the maintenance script, direct SQL) would do. The retained database guards must reject each.
const CHECK_VIOLATION = { code: '23514' };

async function migrated(test: (sql: postgres.Sql) => Promise<void>) {
  await withMigrationSchema('service_identities', async ({ sql, files, apply }) => {
    const target = files.find((name) => name.startsWith('0039_'));
    if (!target) throw new Error('Missing service identities migration');
    for (const file of files.filter((name) => name <= target)) await apply(file);
    await test(sql);
  });
}
async function service(sql: postgres.Sql, status = 'active') {
  const id = randomUUID();
  await sql`insert into users (id, email, name, status, identity_kind)
    values (${id}, ${`service-${id}@agents.invalid`}, 'Agent', ${status}, 'service')`;
  return id;
}
const token = (sql: postgres.Sql, userId: string, expires = sql`now() + interval '90 days'`) =>
  sql`insert into api_tokens (user_id, name, token_hash, prefix, scope, expires_at)
    values (${userId}, 'cli', ${createHash('sha256').update(randomUUID()).digest('hex')}, 'abcdefgh',
      'write', ${expires}) returning id`;

it('creates no private team for a service identity and keeps it for people', () =>
  migrated(async (sql) => {
    const person = randomUUID();
    await sql`insert into users (id, email, status) values (${person}, ${`${person}@m.invalid`}, 'invited')`;
    const agent = await service(sql);
    expect(await sql`select owner_id from teams where owner_id = ${person}`).toHaveLength(1);
    expect(await sql`select 1 from teams where owner_id = ${agent}`).toHaveLength(0);
    expect(await sql`select 1 from team_members where user_id = ${agent}`).toHaveLength(0);
    expect(await sql`select identity_kind from users where id = ${person}`).toEqual([
      { identity_kind: 'person' },
    ]);
  }));

it('rejects service rows created in a credential-bearing or invited state', () =>
  migrated(async (sql) => {
    for (const extra of [
      sql`is_admin = true`,
      sql`password_hash = 'scrypt$x'`,
      sql`google_sub = 'sub'`,
      sql`last_login_at = now()`,
      sql`status = 'invited'`,
      sql`email = 'agent@example.com'`,
    ]) {
      const id = await service(sql);
      await expect(sql`update users set ${extra} where id = ${id}`).rejects.toMatchObject(
        CHECK_VIOLATION,
      );
    }
    await expect(
      sql`insert into users (email, status, identity_kind) values ('x@agents.invalid', 'active', 'service')`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    await expect(
      sql`insert into users (email, status, identity_kind) values ('y@m.invalid', 'active', 'robot')`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
  }));

it('keeps identity kind and the technical email immutable', () =>
  migrated(async (sql) => {
    const agent = await service(sql);
    const person = randomUUID();
    await sql`insert into users (id, email, status) values (${person}, ${`${person}@m.invalid`}, 'active')`;
    await expect(
      sql`update users set identity_kind = 'person' where id = ${agent}`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    await expect(
      sql`update users set identity_kind = 'service' where id = ${person}`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    const other = randomUUID();
    await expect(
      sql`update users set email = ${`service-${other}@agents.invalid`} where id = ${agent}`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    // Ordinary edits still work.
    await sql`update users set name = 'Renamed', updated_at = now() where id = ${agent}`;
    await sql`update users set email = ${`${other}@m.invalid`} where id = ${person}`;
  }));

it('rejects sessions, push subscriptions, device approvals and private teams for services', () =>
  migrated(async (sql) => {
    const agent = await service(sql);
    const person = randomUUID();
    await sql`insert into users (id, email, status) values (${person}, ${`${person}@m.invalid`}, 'active')`;
    await expect(
      sql`insert into sessions (id, user_id, expires_at) values ('s1', ${agent}, now() + interval '1 day')`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    await sql`insert into sessions (id, user_id, expires_at) values ('s2', ${person}, now() + interval '1 day')`;
    await expect(sql`update sessions set user_id = ${agent} where id = 's2'`).rejects.toMatchObject(
      CHECK_VIOLATION,
    );
    await sql`insert into notification_preferences (user_id) values (${agent})`;
    await expect(
      sql`insert into push_subscriptions
        (user_id, origin, endpoint_hash, endpoint, p256dh, auth, key_id, binding_id, expires_at)
        values (${agent}, 'http://localhost:5174', ${'a'.repeat(64)}, 'https://push.example.test/a',
          'p256dh', 'auth', 'vapid-1', ${randomUUID()}, now() + interval '1 day')`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    await sql`insert into cli_device_requests (device_code_hash, user_code, client_name, expires_at)
      values ('hash', 'BCDFGHJK', 'host', now() + interval '10 minutes')`;
    await expect(
      sql`update cli_device_requests set status = 'approved', user_id = ${agent}`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    await expect(
      sql`insert into teams (name, owner_id) values ('__private__', ${agent})`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
  }));

it('bounds service tokens and never restores a revoked or pre-deactivation token', () =>
  migrated(async (sql) => {
    const agent = await service(sql);
    const [live] = await token(sql, agent);
    await expect(token(sql, agent, sql`now() + interval '400 days'`)).rejects.toMatchObject(
      CHECK_VIOLATION,
    );
    await sql`update api_tokens set revoked_at = now() where id = ${live!.id}`;
    await expect(
      sql`update api_tokens set revoked_at = null where id = ${live!.id}`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    const person = randomUUID();
    await sql`insert into users (id, email, status) values (${person}, ${`${person}@m.invalid`}, 'active')`;
    const [personal] = await token(sql, person);
    await expect(
      sql`update api_tokens set user_id = ${agent} where id = ${personal!.id}`,
    ).rejects.toMatchObject(CHECK_VIOLATION);

    // A disable that forgets to revoke cannot be followed by a reactivation that revives the token.
    const [kept] = await token(sql, agent);
    await sql`update users set status = 'disabled' where id = ${agent}`;
    await expect(token(sql, agent)).rejects.toMatchObject(CHECK_VIOLATION);
    await expect(sql`update users set status = 'active' where id = ${agent}`).rejects.toMatchObject(
      CHECK_VIOLATION,
    );
    await sql`update api_tokens set revoked_at = now() where id = ${kept!.id}`;
    await sql`update users set status = 'active' where id = ${agent}`;
    await token(sql, agent);
  }));

it('fails closed for the old disable, re-enable, password and login sequence', () =>
  migrated(async (sql) => {
    const agent = await service(sql);
    await token(sql, agent);
    // Old updateUser disable: status first, then revoke sessions/tokens.
    await sql.begin(async (tx) => {
      await tx`update users set status = 'disabled', updated_at = now() where id = ${agent}`;
      await tx`delete from sessions where user_id = ${agent}`;
      await tx`update api_tokens set revoked_at = now() where user_id = ${agent} and revoked_at is null`;
    });
    // Old re-enable of a never-logged-in user computes `invited`.
    await expect(
      sql`update users set status = 'invited', updated_at = now() where id = ${agent}`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    // Old admin reset and the old maintenance script write a hash.
    await expect(
      sql`update users set password_hash = 'scrypt$salt$hash', updated_at = now() where id = ${agent}`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    // Old startSession: activate, stamp the login, then insert the session.
    await expect(
      sql.begin(async (tx) => {
        await tx`update users set status = 'active', last_login_at = now() where id = ${agent}`;
        await tx`insert into sessions (id, user_id, expires_at) values ('old', ${agent}, now() + interval '1 day')`;
      }),
    ).rejects.toMatchObject(CHECK_VIOLATION);
    await expect(
      sql`insert into sessions (id, user_id, expires_at) values ('old', ${agent}, now() + interval '1 day')`,
    ).rejects.toMatchObject(CHECK_VIOLATION);
    expect(
      await sql`select status, password_hash, last_login_at, google_sub from users where id = ${agent}`,
    ).toEqual([{ status: 'disabled', password_hash: null, last_login_at: null, google_sub: null }]);
    expect(await sql`select 1 from sessions where user_id = ${agent}`).toHaveLength(0);
    expect(
      await sql`select 1 from api_tokens where user_id = ${agent} and revoked_at is null`,
    ).toHaveLength(0);
  }));
