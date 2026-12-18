import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it('backfills a private team per user and creates one for each new user', () =>
  withMigrationSchema('private_teams', async ({ sql, files, apply }) => {
    const target = files.find((name) => name.startsWith('0028_'));
    if (!target) throw new Error('Missing private teams migration');
    for (const file of files.filter((name) => name < target)) await apply(file);
    const [active, disabled] = [randomUUID(), randomUUID()];
    await sql`insert into users (id, email, status) values
      (${active}, ${`${active}@migration.invalid`}, 'active'),
      (${disabled}, ${`${disabled}@migration.invalid`}, 'disabled')`;
    const [shared] = await sql`insert into teams (name) values ('Shared') returning id`;
    await sql`insert into team_members (team_id, user_id) values (${shared!.id}, ${active})`;
    await apply(target);

    const owned = async () => sql`select t.name, t.owner_id, m.user_id from teams t
      join team_members m on m.team_id = t.id where t.owner_id is not null order by t.owner_id`;
    const expected = [active, disabled].sort().map((id) => ({
      name: 'Private team',
      owner_id: id,
      user_id: id,
    }));
    expect(await owned()).toEqual(expected);
    expect(await sql`select user_id from team_members where team_id = ${shared!.id}`).toEqual([
      { user_id: active },
    ]);

    const fresh = randomUUID();
    await sql`insert into users (id, email, status) values (${fresh}, ${`${fresh}@migration.invalid`}, 'invited')`;
    expect(await sql`select owner_id from teams where owner_id = ${fresh}`).toHaveLength(1);

    // One private team per user; private names may repeat, normal names may not.
    await expect(
      sql`insert into teams (name, owner_id) values ('Another', ${fresh})`,
    ).rejects.toThrow();
    await expect(sql`insert into teams (name) values ('shared')`).rejects.toThrow();
    await sql`insert into teams (name) values ('Private team')`;
    await expect(sql`insert into teams (name) values ('private team')`).rejects.toThrow();
  }));
