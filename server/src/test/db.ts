import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { getSql } from '../db/client';

let ownsDatabase = false;

/** Refuses to delete pre-existing data: `resetDb` only runs once this has passed. */
export async function assertEmptyDb() {
  const [row] = await getSql()`select
    (select count(*) from users) + (select count(*) from audit_log) +
    (select count(*) from projects) + (select count(*) from assets) as count`;
  if (Number(row!.count)) throw new Error('Test database must be empty');
  ownsDatabase = true;
}

/** Empties every table except `settings`, whose defaults come from a migration. */
export async function resetDb() {
  if (!ownsDatabase) return;
  const tables = await getSql()`select tablename from pg_tables
    where schemaname = 'public' and tablename <> 'settings'`;
  const names = tables.map((table) => `"${String(table.tablename)}"`).join(', ');
  await getSql().unsafe(`truncate ${names} cascade`);
}

type MigrationSchema = {
  sql: postgres.Sql;
  namespace: string;
  files: string[];
  apply: (file: string) => Promise<void>;
};

/** Runs `test` in a throwaway schema where migrations can be replayed one by one. */
export async function withMigrationSchema(
  prefix: string,
  test: (schema: MigrationSchema) => Promise<void>,
) {
  const namespace = `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const sql = postgres(process.env.DATABASE_URL_TEST!, {
    max: 1,
    connection: { search_path: namespace },
  });
  const folder = fileURLToPath(new URL('../../../drizzle/', import.meta.url));
  const files = (await readdir(folder)).filter((name) => /^\d{4}.*\.sql$/.test(name)).sort();
  const apply = async (file: string) => {
    const source = (await readFile(`${folder}${file}`, 'utf8')).replaceAll(
      '"public".',
      `"${namespace}".`,
    );
    for (const statement of source.split('--> statement-breakpoint'))
      if (statement.trim()) await sql.unsafe(statement);
  };
  try {
    await sql.unsafe(`CREATE SCHEMA "${namespace}"`);
    await test({ sql, namespace, files, apply });
  } finally {
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
    await sql.end();
  }
}
