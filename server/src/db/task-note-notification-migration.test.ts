import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { NOTIFICATION_TYPES } from 'shared';
import { withMigrationSchema } from '../test/db';

it('adds only the task-note enum value, preserving old notifications and consent without backfill', () =>
  withMigrationSchema('task_note_event', async ({ sql, namespace, files, apply }) => {
    const target = files.find((name) => name === '0038_task_note_added.sql');
    if (!target) throw new Error('Missing task note notification migration');
    for (const file of files.filter((name) => name < target)) await apply(file);
    const userId = randomUUID();
    const projectId = randomUUID();
    const noteId = randomUUID();
    await sql`insert into users (id, email, status) values (${userId}, ${`${userId}@migration.invalid`}, 'active')`;
    await sql`insert into projects (id, name) values (${projectId}, 'Migration fixture')`;
    await sql`insert into notes (id, project_id, body, created_by) values (${noteId}, ${projectId}, 'Existing note', ${userId})`;
    await sql`insert into notifications (user_id, type, resource_type, resource_id, project_id) values (${userId}, 'note_mentioned', 'note', ${noteId}, ${projectId})`;
    await sql`insert into notification_preferences (user_id) values (${userId})`;
    await sql`insert into notification_type_preferences (user_id, type, enabled, enabled_since) values (${userId}, 'note_mentioned', true, clock_timestamp())`;
    const before = await sql`select * from notifications`;
    const account = await sql`select * from notification_preferences`;
    const preferences = await sql`select * from notification_type_preferences`;
    await apply(target);
    expect(await sql`select * from notifications`).toEqual(before);
    expect(await sql`select * from notification_preferences`).toEqual(account);
    expect(await sql`select * from notification_type_preferences`).toEqual(preferences);
    const labels =
      await sql`select e.enumlabel from pg_enum e join pg_type t on t.oid=e.enumtypid join pg_namespace n on n.oid=t.typnamespace where n.nspname=${namespace} and t.typname='notification_type' order by e.enumsortorder`;
    expect(labels.map((row) => row.enumlabel)).toEqual([...NOTIFICATION_TYPES]);
    await sql`insert into notifications (user_id, type, resource_type, resource_id, project_id) values (${userId}, 'task_note_added', 'note', ${noteId}, ${projectId})`;
    await sql`insert into notification_type_preferences (user_id, type, enabled) values (${userId}, 'task_note_added', false)`;
    expect(
      await sql`select enabled, enabled_since from notification_type_preferences where type='task_note_added'`,
    ).toEqual([{ enabled: false, enabled_since: null }]);
  }));
