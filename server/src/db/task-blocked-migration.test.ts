import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

const folder = new URL('../../../drizzle/', import.meta.url);

it('generates only the blocked enum addition with strictly increasing journal indices and timestamps', async () => {
  const journal = JSON.parse(await readFile(new URL('meta/_journal.json', folder), 'utf8')) as {
    entries: { idx: number; when: number; tag: string }[];
  };
  for (let i = 1; i < journal.entries.length; i++) {
    expect(journal.entries[i]!.idx).toBe(journal.entries[i - 1]!.idx + 1);
    expect(journal.entries[i]!.when).toBeGreaterThan(journal.entries[i - 1]!.when);
  }
  // The blocked migration is a fixed journal entry, not the repository tail: later migrations may follow it.
  const blocked = journal.entries.find((entry) => entry.tag === '0040_flashy_sharon_carter')!;
  expect(blocked.idx).toBe(40);
  expect((await readFile(new URL(`${blocked.tag}.sql`, folder), 'utf8')).trim()).toBe(
    `ALTER TYPE "public"."task_status" ADD VALUE 'blocked' BEFORE 'done';`,
  );
  const previous = JSON.parse(await readFile(new URL('meta/0039_snapshot.json', folder), 'utf8'));
  const current = JSON.parse(await readFile(new URL('meta/0040_snapshot.json', folder), 'utf8'));
  expect(current.prevId).toBe(previous.id);
  expect(current.enums['public.task_status'].values).toEqual([
    'todo',
    'doing',
    'blocked',
    'done',
    'archived',
  ]);
  // Generated identifiers and the one enum value are the only snapshot differences.
  const expected = structuredClone(previous);
  expected.enums['public.task_status'].values.splice(2, 0, 'blocked');
  expect({ ...current, id: previous.id, prevId: previous.prevId }).toEqual(expected);
});

it('preserves existing rows and adds blocked in catalog order, usable after migration commit', () =>
  withMigrationSchema('task_blocked', async ({ sql, namespace, files, apply }) => {
    const target = files.find((file) => file === '0040_flashy_sharon_carter.sql');
    if (!target) throw new Error('Missing blocked migration');
    for (const file of files.filter((file) => file < target)) await apply(file);
    const user = randomUUID();
    const project = randomUUID();
    await sql`insert into users (id, email, status) values (${user}, ${`${user}@migration.invalid`}, 'active')`;
    await sql`insert into projects (id, name) values (${project}, 'Before blocked')`;
    for (const status of ['todo', 'doing', 'done', 'archived'])
      await sql`insert into tasks (project_id, title, status, created_by) values (${project}, ${status}, ${status}, ${user})`;
    const before = await sql`select * from tasks order by id`;
    // Match the real migrator's transaction boundary: the new label is used only after commit.
    await sql.begin(async (tx) => {
      const source = (await readFile(new URL(target, folder), 'utf8')).replaceAll(
        '"public".',
        `"${namespace}".`,
      );
      await tx.unsafe(source);
    });
    expect(await sql`select * from tasks order by id`).toEqual(before);
    await sql`insert into tasks (project_id, title, status, created_by) values (${project}, 'New blocked', 'blocked', ${user})`;
    expect(await sql`select status from tasks where title = 'New blocked'`).toEqual([
      { status: 'blocked' },
    ]);
    expect(
      (
        await sql`select e.enumlabel from pg_enum e join pg_type t on e.enumtypid = t.oid
          join pg_namespace n on n.oid = t.typnamespace
          where n.nspname = ${namespace} and t.typname = 'task_status' order by e.enumsortorder`
      ).map((row) => row.enumlabel),
    ).toEqual(['todo', 'doing', 'blocked', 'done', 'archived']);
  }));
