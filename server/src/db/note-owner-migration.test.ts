import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it('makes notes with a task task-owned and enforces exactly one owner', () =>
  withMigrationSchema('note_owner', async ({ sql, files, apply }) => {
    const target = files.find((name) => name.startsWith('0024_'));
    if (!target) throw new Error('Missing note owner migration');
    for (const file of files.filter((name) => name < target)) await apply(file);
    const user = randomUUID();
    const project = randomUUID();
    const task = randomUUID();
    const owned = randomUUID();
    const plain = randomUUID();
    await sql`insert into users (id, email, status) values (${user}, ${`${user}@migration.invalid`}, 'active')`;
    await sql`insert into projects (id, name) values (${project}, 'Project')`;
    await sql`insert into tasks (id, project_id, title, created_by) values (${task}, ${project}, 'Task', ${user})`;
    await sql`insert into notes (id, project_id, task_id, body, created_by) values
      (${owned}, ${project}, ${task}, 'On the task', ${user}),
      (${plain}, ${project}, null, 'On the project', ${user})`;
    await apply(target);
    expect(await sql`select id, project_id, task_id, body from notes order by body`).toEqual([
      { id: plain, project_id: project, task_id: null, body: 'On the project' },
      { id: owned, project_id: null, task_id: task, body: 'On the task' },
    ]);
    await expect(
      sql`insert into notes (project_id, task_id, body, created_by) values (${project}, ${task}, 'Both', ${user})`,
    ).rejects.toThrow(/notes_one_owner/);
    await expect(
      sql`insert into notes (body, created_by) values ('Neither', ${user})`,
    ).rejects.toThrow(/notes_one_owner/);
    await sql`delete from tasks where id = ${task}`;
    expect(await sql`select id from notes`).toEqual([{ id: plain }]);
  }));
