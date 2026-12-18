import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it(
  'seeds Terotero and Robots, grants every project and drops the removed access model',
  () =>
    withMigrationSchema('teams', async ({ sql, namespace, files, apply }) => {
      const file = files.find((name) => name.startsWith('0020_'));
      if (!file) throw new Error('Missing teams migration');
      for (const name of files.filter((name) => name < file)) await apply(name);
      const person = randomUUID();
      const invited = randomUUID();
      const agent = randomUUID();
      const member = randomUUID();
      const orphan = randomUUID();
      const note = randomUUID();
      await sql`insert into users (id, email, status) values (${person}, ${`${person}@migration.invalid`}, 'active'), (${invited}, ${`${invited}@migration.invalid`}, 'invited')`;
      await sql`insert into users (id, email, status, is_agent) values (${agent}, ${`${agent}@agents.invalid`}, 'active', true)`;
      await sql`insert into projects (id, name) values (${member}, 'With members'), (${orphan}, 'No members')`;
      await sql`insert into project_members (project_id, user_id, level) values (${member}, ${agent}, 'read')`;
      await sql`insert into notes (id, project_id, body, visibility, created_by) values (${note}, ${member}, 'Was private', 'private', ${person})`;
      await sql`insert into shares (resource_type, resource_id, grantee_id, permission, created_by) values ('note', ${note}, ${agent}, 'read', ${person})`;
      await sql`insert into audit_log (action, resource_type, meta) values ('project.members', 'project', '{}'), ('share.update', 'note', '{}')`;

      await apply(file);

      const named = await sql`select id, name from teams order by name`;
      expect(named.map((team) => team.name)).toEqual(['Robots', 'Terotero']);
      const [robots, terotero] = named;
      const members = await sql`select team_id, user_id from team_members`;
      expect(
        members
          .filter((row) => row.team_id === terotero!.id)
          .map((row) => row.user_id)
          .sort(),
      ).toEqual([person, invited].sort());
      expect(members.filter((row) => row.team_id === robots!.id).map((row) => row.user_id)).toEqual(
        [agent],
      );
      const grants = await sql`select project_id, team_id, level from project_teams`;
      expect(grants.map((row) => row.project_id).sort()).toEqual([member, orphan].sort());
      expect(grants.every((row) => row.team_id === terotero!.id && row.level === 'write')).toBe(
        true,
      );
      expect(await sql`select body, team_override from notes where id = ${note}`).toEqual([
        { body: 'Was private', team_override: false },
      ]);
      for (const table of ['tasks', 'properties', 'project_assets', 'notes'])
        expect(
          await sql`select 1 from information_schema.columns where table_schema = ${namespace} and table_name = ${table} and column_name = 'team_override'`,
        ).toHaveLength(1);
      expect(
        await sql`select table_name from information_schema.tables where table_schema = ${namespace} and table_name in ('project_members', 'shares')`,
      ).toEqual([]);
      expect(
        await sql`select 1 from information_schema.columns where table_schema = ${namespace} and table_name = 'notes' and column_name = 'visibility'`,
      ).toEqual([]);
      // Historical audit rows survive the enum rebuild.
      expect(
        (await sql`select action from audit_log order by action`).map((row) => row.action),
      ).toEqual(['project.members', 'share.update']);
      await expect(
        sql`insert into item_teams (resource_type, resource_id, team_id, level) values ('project', ${member}, ${terotero!.id}, 'read')`,
      ).rejects.toThrow();
    }),
  30_000,
);
