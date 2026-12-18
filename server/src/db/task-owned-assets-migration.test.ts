import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it('makes assets added from a task task-owned and keeps the rest on their project', () =>
  withMigrationSchema('task_owned_assets', async ({ sql, files, apply }) => {
    const target = files.find((name) => name.startsWith('0032_'));
    if (!target) throw new Error('Missing task-owned assets migration');
    for (const file of files.filter((name) => name < target)) await apply(file);
    const [user, other] = [randomUUID(), randomUUID()];
    const project = randomUUID();
    const [task, secondTask] = [randomUUID(), randomUUID()];
    await sql`insert into users (id, email, status) values
      (${user}, ${`${user}@migration.invalid`}, 'active'),
      (${other}, ${`${other}@migration.invalid`}, 'active')`;
    await sql`insert into projects (id, name) values (${project}, 'Home')`;
    await sql`insert into tasks (id, project_id, title, created_by) values
      (${task}, ${project}, 'Task', ${user}), (${secondTask}, ${project}, 'Second', ${user})`;
    const names = ['added', 'attachedLater', 'twoTasks', 'cover', 'otherActor', 'unattached'];
    const links = Object.fromEntries(names.map((name) => [name, randomUUID()]));
    for (const name of names) {
      const asset = randomUUID();
      await sql`insert into assets (id, kind, status, name, url, uploaded_by) values
        (${asset}, 'link', 'ready', ${name}, 'https://example.com', ${user})`;
      await sql`insert into project_assets (id, project_id, asset_id, created_by) values
        (${links[name]!}, ${project}, ${asset}, ${user})`;
    }
    await sql`update projects set cover_link_id = ${links.cover!} where id = ${project}`;
    const attach = async (name: string, taskId: string, seconds: number, actor: string = user) => {
      await sql`insert into task_assets (task_id, link_id) values (${taskId}, ${links[name]!})`;
      await sql`insert into audit_log (actor_id, action, resource_type, resource_id, meta, created_at) values
        (${actor}, 'task.attach', 'task', ${taskId}, ${sql.json({ ids: [links[name]!] })},
         '2026-01-01T00:00:00Z'::timestamptz + make_interval(secs => ${seconds}))`;
    };
    for (const name of names)
      await sql`insert into audit_log (actor_id, action, resource_type, resource_id, created_at) values
        (${user}, 'asset.link', 'asset_link', ${links[name]!}, '2026-01-01T00:00:00Z')`;
    await attach('added', task, 2);
    await attach('attachedLater', task, 3600);
    await attach('twoTasks', task, 2);
    await attach('twoTasks', secondTask, 2);
    await attach('cover', task, 2);
    await attach('otherActor', task, 2, other);
    await apply(target);
    const rows = await sql`select id, project_id, task_id from project_assets`;
    expect(rows.find((row) => row.id === links.added)).toEqual({
      id: links.added,
      project_id: null,
      task_id: task,
    });
    for (const name of names.filter((entry) => entry !== 'added'))
      expect(rows.find((row) => row.id === links[name])).toEqual({
        id: links[name],
        project_id: project,
        task_id: null,
      });
    expect(await sql`select to_regclass('task_assets') as name`).toEqual([{ name: null }]);
    await expect(
      sql`update project_assets set project_id = ${project} where id = ${links.added!}`,
    ).rejects.toThrow(/project_assets_one_owner/);
  }));
