import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it('deletes task links to assets of another project and keeps the assets', () =>
  withMigrationSchema('task_assets_same_project', async ({ sql, files, apply }) => {
    const target = files.find((name) => name.startsWith('0027_'));
    if (!target) throw new Error('Missing task assets migration');
    for (const file of files.filter((name) => name < target)) await apply(file);
    const user = randomUUID();
    const [home, away] = [randomUUID(), randomUUID()];
    const task = randomUUID();
    const [asset, foreignAsset] = [randomUUID(), randomUUID()];
    const [local, foreign] = [randomUUID(), randomUUID()];
    await sql`insert into users (id, email, status) values (${user}, ${`${user}@migration.invalid`}, 'active')`;
    await sql`insert into projects (id, name) values (${home}, 'Home'), (${away}, 'Away')`;
    await sql`insert into tasks (id, project_id, title, created_by) values (${task}, ${home}, 'Task', ${user})`;
    await sql`insert into assets (id, kind, status, name, url, uploaded_by) values
      (${asset}, 'link', 'ready', 'Local', 'https://example.com/a', ${user}),
      (${foreignAsset}, 'link', 'ready', 'Foreign', 'https://example.com/b', ${user})`;
    await sql`insert into project_assets (id, project_id, asset_id, created_by) values
      (${local}, ${home}, ${asset}, ${user}),
      (${foreign}, ${away}, ${foreignAsset}, ${user})`;
    await sql`insert into task_assets (task_id, link_id) values (${task}, ${local}), (${task}, ${foreign})`;
    await apply(target);
    expect(await sql`select task_id, link_id from task_assets`).toEqual([
      { task_id: task, link_id: local },
    ]);
    expect(await sql`select id from project_assets`).toHaveLength(2);
    expect(await sql`select id from assets`).toHaveLength(2);
  }));
