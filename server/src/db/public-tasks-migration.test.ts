import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it(
  'makes former private tasks/links public, removes their shares only, and backfills subscribers',
  () =>
    withMigrationSchema('public_tasks', async ({ sql, files, apply }) => {
      for (const file of files.filter((file) => Number(file.slice(0, 4)) < 14)) await apply(file);
      const creator = randomUUID();
      const assignee = randomUUID();
      const project = randomUUID();
      const task = randomUUID();
      const ownTask = randomUUID();
      const link = randomUUID();
      const asset = randomUUID();
      const note = randomUUID();
      const property = randomUUID();
      await sql`insert into users (id, email, status) values (${creator}, ${`${creator}@migration.invalid`}, 'active'), (${assignee}, ${`${assignee}@migration.invalid`}, 'active')`;
      await sql`insert into projects (id, name) values (${project}, 'Existing project')`;
      await sql`insert into project_members (project_id, user_id, level) values (${project}, ${creator}, 'write'), (${project}, ${assignee}, 'read')`;
      await sql`insert into tasks (id, project_id, title, description, visibility, assignee_id, created_by) values (${task}, ${project}, 'Former private task', 'Keep description', 'private', ${assignee}, ${creator}), (${ownTask}, ${project}, 'Self assigned', null, 'team', ${creator}, ${creator})`;
      await sql`insert into assets (id, kind, status, name, url, uploaded_by) values (${asset}, 'link', 'ready', 'Private document', 'https://example.com', ${creator})`;
      await sql`insert into project_assets (id, project_id, asset_id, visibility, created_by) values (${link}, ${project}, ${asset}, 'private', ${creator})`;
      await sql`insert into task_assets (task_id, link_id) values (${task}, ${link})`;
      await sql`insert into notes (id, project_id, task_id, body, visibility, created_by) values (${note}, ${project}, ${task}, 'Still private', 'private', ${creator})`;
      await sql`insert into properties (id, project_id, key, value, visibility, created_by) values (${property}, ${project}, 'secret', 'Still private', 'private', ${creator})`;
      for (const [type, id] of [
        ['task', task],
        ['asset_link', link],
        ['note', note],
        ['property', property],
      ])
        await sql`insert into shares (resource_type, resource_id, grantee_id, permission, created_by) values (${type!}, ${id!}, ${assignee}, 'read', ${creator})`;
      const beforeTask = await sql`select * from tasks order by id`;
      const beforeLinks = await sql`select * from project_assets order by id`;
      const keptShares =
        await sql`select * from shares where resource_type in ('note', 'property') order by id`;
      await sql`insert into audit_log (actor_id, action, resource_type, resource_id) values (${creator}, 'task.attach', 'task', ${task})`;
      const history = await sql`select * from audit_log`;
      const file = files.find((name) => name.startsWith('0014_'));
      if (!file) throw new Error('Missing public tasks migration');
      await apply(file);
      expect(await sql`select * from tasks order by id`).toEqual(
        beforeTask.map((row) => {
          const result = { ...row };
          delete result.visibility;
          return result;
        }),
      );
      expect(await sql`select * from project_assets order by id`).toEqual(
        beforeLinks.map((row) => {
          const result = { ...row };
          delete result.visibility;
          return result;
        }),
      );
      expect(await sql`select * from shares order by id`).toEqual(keptShares);
      expect(await sql`select * from audit_log`).toEqual(history);
      const subscribers = await sql`select task_id, user_id from task_subscribers`;
      expect(subscribers).toHaveLength(3);
      expect(subscribers).toEqual(
        expect.arrayContaining([
          { task_id: task, user_id: creator },
          { task_id: task, user_id: assignee },
          { task_id: ownTask, user_id: creator },
        ]),
      );
      expect(await sql`select * from task_assets`).toMatchObject([
        { task_id: task, link_id: link },
      ]);
      expect(await sql`select visibility, task_id from notes where id = ${note}`).toMatchObject([
        { visibility: 'private', task_id: task },
      ]);
      await expect(
        sql`insert into shares (resource_type, resource_id, grantee_id, permission, created_by) values ('task', ${task}, ${assignee}, 'read', ${creator})`,
      ).rejects.toThrow();
      await sql`delete from tasks where id = ${task}`;
      expect(await sql`select * from task_subscribers where task_id = ${task}`).toHaveLength(0);
      expect(await sql`select task_id from notes where id = ${note}`).toMatchObject([
        { task_id: null },
      ]);
    }),
  30_000,
);
