import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it(
  'drops client tables safely while preserving projects, users and historical audit rows',
  () =>
    withMigrationSchema('remove_clients', async ({ sql, files, apply }) => {
      const file = files.find((name) => name.startsWith('0033_'));
      if (!file) throw new Error('Missing remove-clients migration');
      for (const name of files.filter((name) => name < file)) await apply(name);
      const user = randomUUID();
      const project = randomUUID();
      const client = randomUUID();
      await sql`insert into users (id, email, status) values (${user}, ${`${user}@migration.invalid`}, 'active')`;
      await sql`insert into projects (id, name) values (${project}, 'Keep project')`;
      await sql`insert into clients (id, name, created_by) values (${client}, 'Removed client', ${user})`;
      await sql`insert into project_clients (project_id, client_id) values (${project}, ${client})`;
      await sql`insert into audit_log (actor_id, action, resource_type, resource_id, meta) values
        (${user}, 'project.create', 'project', ${project}, ${sql.json({ ids: [client], fields: ['name', 'clientIds'] })}),
        (${user}, 'project.update', 'client', ${client}, ${sql.json({ fields: ['name'] })})`;
      const users = await sql`select * from users order by id`;
      const projects = await sql`select * from projects order by id`;
      const history = await sql`select * from audit_log order by id`;
      const tables = async () =>
        (
          await sql`select tablename from pg_tables where schemaname = current_schema() order by tablename`
        ).map((row) => row.tablename);
      const before = await tables();

      await apply(file);
      // Retrying the drop statements is safe even after both tables are gone.
      await apply(file);

      expect(await tables()).toEqual(
        before.filter((table) => table !== 'clients' && table !== 'project_clients'),
      );
      expect(await sql`select * from users order by id`).toEqual(users);
      expect(await sql`select * from projects order by id`).toEqual(projects);
      expect(await sql`select * from audit_log order by id`).toEqual(history);
    }),
  30_000,
);
