import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it('renames only private teams and makes new ones use the reserved name', () =>
  withMigrationSchema('private_team_name', async ({ sql, files, apply }) => {
    const target = files.find((name) => name.startsWith('0029_'));
    if (!target) throw new Error('Missing reserved name migration');
    for (const file of files.filter((name) => name < target)) await apply(file);
    const before = randomUUID();
    const after = randomUUID();
    await sql`insert into users (id, email, status) values (${before}, ${`${before}@migration.invalid`}, 'active')`;
    await sql`insert into teams (name) values ('Private team')`;
    await apply(target);
    await sql`insert into users (id, email, status) values (${after}, ${`${after}@migration.invalid`}, 'active')`;
    expect(await sql`select name from teams where owner_id = ${before}`).toEqual([
      { name: '__private__' },
    ]);
    expect(await sql`select name from teams where owner_id = ${after}`).toEqual([
      { name: '__private__' },
    ]);
    expect(
      await sql`select name from teams where owner_id is null and name = 'Private team'`,
    ).toEqual([{ name: 'Private team' }]);
  }));
