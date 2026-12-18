import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it('lifts read grants of private teams to write and leaves other teams alone', () =>
  withMigrationSchema('private_team_write', async ({ sql, files, apply }) => {
    const target = files.find((name) => name.startsWith('0030_'));
    if (!target) throw new Error('Missing private team write level migration');
    for (const file of files.filter((name) => name < target)) await apply(file);
    const owner = randomUUID();
    await sql`insert into users (id, email, status) values (${owner}, ${`${owner}@migration.invalid`}, 'active')`;
    const [own] = await sql`select id from teams where owner_id = ${owner}`;
    const [shared] = await sql`insert into teams (name) values ('Shared') returning id`;
    const [project] = await sql`insert into projects (name) values ('P') returning id`;
    await sql`insert into project_teams (project_id, team_id, level) values (${project!.id}, ${own!.id}, 'read'), (${project!.id}, ${shared!.id}, 'read')`;
    const resource = randomUUID();
    await sql`insert into item_teams (resource_type, resource_id, team_id, level) values ('task', ${resource}, ${own!.id}, 'read'), ('task', ${resource}, ${shared!.id}, 'read')`;
    await apply(target);
    const levels = (rows: { name: string; level: string }[]) =>
      Object.fromEntries(rows.map((row) => [row.name, row.level]));
    expect(
      levels(
        await sql`select t.name, g.level from project_teams g join teams t on t.id = g.team_id`,
      ),
    ).toEqual({ __private__: 'write', Shared: 'read' });
    expect(
      levels(await sql`select t.name, g.level from item_teams g join teams t on t.id = g.team_id`),
    ).toEqual({ __private__: 'write', Shared: 'read' });
  }));
