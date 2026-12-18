import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it(
  'makes former private properties public, removes their shares only, and restricts shares to notes',
  () =>
    withMigrationSchema('public_props', async ({ sql, files, apply }) => {
      const file = files.find((name) => name.startsWith('0015_'));
      if (!file) throw new Error('Missing public properties migration');
      for (const name of files.filter((name) => name < file)) await apply(name);
      const creator = randomUUID();
      const grantee = randomUUID();
      const project = randomUUID();
      const note = randomUUID();
      const property = randomUUID();
      await sql`insert into users (id, email, status) values (${creator}, ${`${creator}@migration.invalid`}, 'active'), (${grantee}, ${`${grantee}@migration.invalid`}, 'active')`;
      await sql`insert into projects (id, name) values (${project}, 'Existing project')`;
      await sql`insert into notes (id, project_id, body, visibility, created_by) values (${note}, ${project}, 'Still private', 'private', ${creator})`;
      await sql`insert into properties (id, project_id, key, value, visibility, created_by) values (${property}, ${project}, 'secret', 'Now public', 'private', ${creator})`;
      for (const [type, id] of [
        ['note', note],
        ['property', property],
      ])
        await sql`insert into shares (resource_type, resource_id, grantee_id, permission, created_by) values (${type!}, ${id!}, ${grantee}, 'read', ${creator})`;
      const keptShares = await sql`select * from shares where resource_type = 'note'`;
      await apply(file);
      expect(await sql`select * from shares`).toEqual(keptShares);
      expect(await sql`select * from properties`).toMatchObject([
        { id: property, key: 'secret', value: 'Now public' },
      ]);
      expect(await sql`select visibility from notes where id = ${note}`).toEqual([
        { visibility: 'private' },
      ]);
      await expect(
        sql`insert into shares (resource_type, resource_id, grantee_id, permission, created_by) values ('property', ${property}, ${grantee}, 'read', ${creator})`,
      ).rejects.toThrow();
    }),
  30_000,
);
