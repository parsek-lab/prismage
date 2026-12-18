import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it(
  'deletes agent users with their data, keeps every person row and drops is_agent',
  () =>
    withMigrationSchema('agents', async ({ sql, namespace, files, apply }) => {
      const id = () => randomUUID();
      const count = async (table: string, where = sql`true`) =>
        Number((await sql`select count(*) from ${sql(table)} where ${where}`)[0]!.count);
      const file = files.find((name) => name.startsWith('0021_'));
      if (!file) throw new Error('Missing remove-agents migration');
      for (const name of files.filter((name) => name < file)) await apply(name);

      const [person, admin, agent] = [id(), id(), id()];
      const [project, otherProject] = [id(), id()];
      const [agentTask, personTask, assignedTask, agentAttachedTask] = [id(), id(), id(), id()];
      const [agentNote, personNote, agentProperty, personProperty] = [id(), id(), id(), id()];
      const [agentFile, personAsset, agentLinkedAsset] = [id(), id(), id()];
      const [agentOwnLink, personLinkToAgentFile, personLink, coverLink] = [id(), id(), id(), id()];
      // Historical fixtures: clients still existed when migration 0021 ran.
      const [agentClient, personClient] = [id(), id()];
      const [team] = await sql`select id from teams where name = 'Robots'`;

      await sql`insert into users (id, email, status) values (${person}, ${`${person}@m.invalid`}, 'active'), (${admin}, ${`${admin}@m.invalid`}, 'active')`;
      await sql`update users set is_admin = true where id = ${admin}`;
      await sql`insert into users (id, email, status, is_agent) values (${agent}, ${`${agent}@agents.invalid`}, 'active', true)`;
      await sql`insert into projects (id, name) values (${project}, 'P'), (${otherProject}, 'Q')`;
      await sql`insert into assets (id, kind, status, name, blob_pathname, uploaded_by) values (${agentFile}, 'file', 'ready', 'agent.txt', ${`b/${agentFile}`}, ${agent}), (${agentLinkedAsset}, 'file', 'ready', 'also-agent.txt', ${`b/${agentLinkedAsset}`}, ${agent})`;
      await sql`insert into assets (id, kind, status, name, url, uploaded_by) values (${personAsset}, 'link', 'ready', 'person', 'https://example.test', ${person})`;
      await sql`insert into project_assets (id, project_id, asset_id, created_by) values
      (${agentOwnLink}, ${project}, ${personAsset}, ${agent}),
      (${personLinkToAgentFile}, ${project}, ${agentFile}, ${person}),
      (${coverLink}, ${otherProject}, ${agentLinkedAsset}, ${agent}),
      (${personLink}, ${otherProject}, ${personAsset}, ${person})`;
      await sql`update projects set cover_link_id = ${coverLink} where id = ${otherProject}`;
      await sql`insert into tasks (id, project_id, title, created_by, assignee_id) values
      (${agentTask}, ${project}, 'agent task', ${agent}, null),
      (${personTask}, ${project}, 'person task', ${person}, null),
      (${assignedTask}, ${project}, 'assigned to agent', ${person}, ${agent}),
      (${agentAttachedTask}, ${project}, 'attaches agent file', ${person}, null)`;
      await sql`insert into task_subscribers (task_id, user_id) values (${agentTask}, ${person}), (${personTask}, ${agent})`;
      await sql`insert into task_assets (task_id, link_id) values (${agentAttachedTask}, ${personLinkToAgentFile}), (${personTask}, ${personLink})`;
      await sql`insert into notes (id, project_id, task_id, body, created_by) values (${agentNote}, ${project}, null, 'agent note', ${agent}), (${personNote}, ${project}, ${agentTask}, 'person note', ${person})`;
      await sql`insert into properties (id, project_id, key, value, created_by) values (${agentProperty}, ${project}, 'k', 'v', ${agent}), (${personProperty}, ${project}, 'k', 'v', ${person})`;
      await sql`insert into item_teams (resource_type, resource_id, team_id, level) values
      ('task', ${agentTask}, ${team!.id}, 'read'), ('note', ${agentNote}, ${team!.id}, 'read'),
      ('property', ${agentProperty}, ${team!.id}, 'read'), ('asset_link', ${personLinkToAgentFile}, ${team!.id}, 'read'),
      ('task', ${personTask}, ${team!.id}, 'read')`;
      await sql`insert into clients (id, name, created_by) values (${agentClient}, 'Agent client', ${agent}), (${personClient}, 'Person client', ${person})`;
      await sql`insert into project_clients (project_id, client_id) values (${project}, ${agentClient}), (${project}, ${personClient})`;
      await sql`insert into audit_log (actor_id, action, resource_type, resource_id) values
      (${agent}, 'asset.upload', 'asset', ${agentNote}), (${admin}, 'user.invite', 'user', ${agent}), (${admin}, 'auth.token_create', 'user', ${agent})`;
      await sql`insert into notifications (user_id, type, resource_type, resource_id, project_id, actor_id) values
      (${person}, 'task_assigned', 'task', ${agentTask}, ${project}, ${agent}),
      (${agent}, 'task_assigned', 'task', ${personTask}, ${project}, ${person}),
      (${person}, 'task_assigned', 'task', ${personTask}, ${project}, ${admin})`;
      await sql`insert into sessions (id, user_id, expires_at) values (${id()}, ${agent}, now() + interval '1 day')`;
      await sql`insert into api_tokens (user_id, name, token_hash, prefix, scope, expires_at) values (${agent}, 'CLI', ${id()}, 'xxxxxxxx', 'write', now() + interval '1 day')`;
      await sql`insert into cli_device_requests (device_code_hash, user_code, client_name, user_id, expires_at) values (${id()}, ${id().slice(0, 8)}, 'cli', ${agent}, now() + interval '1 day')`;
      const [assignedBefore] = await sql`select updated_at from tasks where id = ${assignedTask}`;

      await apply(file);

      expect(await count('users', sql`id = ${agent}`)).toBe(0);
      expect(await count('users')).toBe(2);
      expect(
        await sql`select 1 from information_schema.columns where table_schema = ${namespace} and table_name = 'users' and column_name = 'is_agent'`,
      ).toEqual([]);
      expect(
        await sql`select 1 from pg_constraint where connamespace = current_schema()::regnamespace and conname = 'users_agent_not_admin'`,
      ).toEqual([]);
      // Agent-owned rows are gone; person rows with an agent reference are rewritten or removed with their link.
      expect((await sql`select id from tasks order by title`).map((r) => r.id).sort()).toEqual(
        [personTask, assignedTask, agentAttachedTask].sort(),
      );
      expect(
        await sql`select assignee_id, updated_at from tasks where id = ${assignedTask}`,
      ).toEqual([{ assignee_id: null, updated_at: assignedBefore!.updated_at }]);
      expect(await sql`select task_id from notes where id = ${personNote}`).toEqual([
        { task_id: null },
      ]);
      expect(await count('notes')).toBe(1);
      expect(await count('properties')).toBe(1);
      expect(await sql`select id from properties`).toEqual([{ id: personProperty }]);
      expect((await sql`select id from assets`).map((r) => r.id)).toEqual([personAsset]);
      expect((await sql`select id from project_assets`).map((r) => r.id)).toEqual([personLink]);
      expect(await sql`select cover_link_id from projects where id = ${otherProject}`).toEqual([
        { cover_link_id: null },
      ]);
      expect(await sql`select task_id, link_id from task_assets`).toEqual([
        { task_id: personTask, link_id: personLink },
      ]);
      expect(await sql`select task_id from task_subscribers`).toEqual([]);
      expect(await sql`select resource_id from item_teams`).toEqual([{ resource_id: personTask }]);
      expect(await sql`select id from clients`).toEqual([{ id: personClient }]);
      expect(await sql`select client_id from project_clients`).toEqual([
        { client_id: personClient },
      ]);
      expect(
        (await sql`select action from audit_log order by action`).map((r) => r.action),
      ).toEqual(['auth.token_create', 'user.invite']);
      expect(await sql`select actor_id from notifications`).toEqual([{ actor_id: admin }]);
      for (const table of ['sessions', 'api_tokens', 'cli_device_requests'])
        expect(await count(table)).toBe(0);
      expect(await count('team_members', sql`user_id = ${agent}`)).toBe(0);
      // The Robots team is kept.
      expect(await count('teams', sql`name = 'Robots'`)).toBe(1);

      // The surviving historical client rows must not block the later table removal.
      for (const name of files.filter((name) => name > file)) await apply(name);
      expect(
        await sql`select tablename from pg_tables where schemaname = ${namespace} and tablename in ('clients', 'project_clients')`,
      ).toEqual([]);
      expect(await count('users')).toBe(2);
      expect(await count('projects')).toBe(2);
    }),
  30_000,
);
