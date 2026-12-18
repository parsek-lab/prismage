import { sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import type { Db, Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';

// Two-int key space: never collides with `pg_advisory_xact_lock(hashtext(...))` (single bigint) used for ranks.
const TOPOLOGY_LOCK = [20261111, 1] as const;
/** Tests use it to hold or observe the topology lock. */
export const TOPOLOGY_LOCK_KEYS = TOPOLOGY_LOCK;

const ATTEMPTS = 3;
const RETRYABLE = new Set(['40P01', '40001']);

/** Deadlock or serialization failure, read through Drizzle's wrapper. */
export function isRetryableDbError(error: unknown): boolean {
  const cause =
    typeof error === 'object' && error !== null && 'cause' in error && error.cause
      ? error.cause
      : error;
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    typeof cause.code === 'string' &&
    RETRYABLE.has(cause.code)
  );
}

/**
 * Runs `fn` in a transaction, retried on 40P01/40001 (then `409 CONFLICT`). `fn` must have no side
 * effects outside the database and must not mutate state it receives from outside the attempt.
 * With `topology`, the first statement takes the global topology lock.
 */
export async function retryingTransaction<T>(
  topology: boolean,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await getDb().transaction(async (tx) => {
        if (topology)
          await tx.execute(
            sql`select pg_advisory_xact_lock(${TOPOLOGY_LOCK[0]}::int, ${TOPOLOGY_LOCK[1]}::int)`,
          );
        return fn(tx);
      });
    } catch (error) {
      if (!isRetryableDbError(error)) throw error;
      if (attempt >= ATTEMPTS) throw new ApiError(409, 'CONFLICT');
      await new Promise((resolve) => setTimeout(resolve, 10 + Math.random() * 40));
    }
  }
}

/**
 * Serializes every writer of `parent_id`, `project_id` or task existence through the global
 * topology lock; retried like `retryingTransaction`.
 */
export function topologyTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return retryingTransaction(true, fn);
}

/** `id` and all its ancestors, unordered. `UNION` terminates even on corrupt cyclic data. */
export async function ancestorIds(tx: Tx, id: string): Promise<string[]> {
  const rows = await tx.execute<{ id: string }>(sql`with recursive a(id, parent_id) as (
      select id, parent_id from tasks where id = ${id}
      union select t.id, t.parent_id from tasks t join a on t.id = a.parent_id)
    select id from a`);
  return rows.map((row) => row.id);
}

/** All descendants of `id`, excluding it, across every project and regardless of access. */
export async function descendantIds(db: Db | Tx, id: string): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`with recursive d(id) as (
      select id from tasks where parent_id = ${id}
      union select t.id from tasks t join d on t.parent_id = d.id)
    select id from d where id <> ${id}`);
  return rows.map((row) => row.id);
}
