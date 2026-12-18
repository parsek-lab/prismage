import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it('adds a nullable task parent that frees only direct children on delete', () =>
  withMigrationSchema('task_parent', async ({ sql, namespace, files, apply }) => {
    const target = files.find((name) => name.startsWith('0034_'));
    if (!target) throw new Error('Missing task parent migration');
    for (const file of files.filter((name) => name < target)) await apply(file);
    const user = randomUUID();
    const project = randomUUID();
    const [root, child, grandchild] = [randomUUID(), randomUUID(), randomUUID()];
    await sql`insert into users (id, email, status) values (${user}, ${`${user}@migration.invalid`}, 'active')`;
    await sql`insert into projects (id, name) values (${project}, 'Home')`;
    await sql`insert into tasks (id, project_id, title, created_by) values (${root}, ${project}, 'Root', ${user})`;
    await apply(target);

    expect(await sql`select parent_id from tasks`).toEqual([{ parent_id: null }]);
    await expect(sql`update tasks set parent_id = id where id = ${root}`).rejects.toMatchObject({
      constraint_name: 'tasks_not_own_parent',
    });
    await sql`insert into tasks (id, project_id, title, created_by, parent_id) values
      (${child}, ${project}, 'Child', ${user}, ${root})`;
    await sql`insert into tasks (id, project_id, title, created_by, parent_id) values
      (${grandchild}, ${project}, 'Grandchild', ${user}, ${child})`;
    await sql`delete from tasks where id = ${root}`;
    expect(await sql`select id, parent_id from tasks order by title`).toEqual([
      { id: child, parent_id: null },
      { id: grandchild, parent_id: child },
    ]);
    expect(
      await sql`select indexname from pg_indexes
        where schemaname = ${namespace} and indexname = 'tasks_parent_idx'`,
    ).toHaveLength(1);
  }));
