import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { getBaseEnv } from '../lib/env';
import * as schema from './schema';
import { schemaClient } from './schema-client';

// One bounded pool per function instance, created lazily so importing the app
// never opens a connection. TLS is configured through the URL in hosted
// environments (Neon requires `sslmode=require`).
const POOL_MAX = 5;

let sql: postgres.Sql | undefined;

export function getSql(): postgres.Sql {
  if (!sql) {
    sql = postgres(getBaseEnv().DATABASE_URL, { max: POOL_MAX });
  }
  return sql;
}

export function getDb() {
  return drizzle(schemaClient(getSql()), { schema });
}

/** The single row a statement must have produced; its absence is a server bug. */
export function one<T>(rows: T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error('Expected one row');
  return row;
}

/** Health probe used by `GET /api/health`. */
export async function checkDb(): Promise<void> {
  // A reachable server can still have an unusable search_path or a missing migration.
  // Validate the actual application table/column without reading any user data.
  await getDb()
    .select({ id: schema.users.id, kind: schema.users.identityKind })
    .from(schema.users)
    .limit(0);
}
