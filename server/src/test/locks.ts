import postgres from 'postgres';
import { TOPOLOGY_LOCK_KEYS } from '../services/task-topology';

/** A lock held by a dedicated connection, outside the app pool. */
export type HeldLock = { pid: number; release: () => Promise<void> };

const connect = () => postgres(process.env.DATABASE_URL_TEST!, { max: 1 });

/** Runs `lock` in a transaction left open until `release()`, which commits it. */
export async function holdTransaction(
  lock: (sql: postgres.Sql) => Promise<unknown>,
): Promise<HeldLock> {
  const sql = connect();
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    try {
      await sql`commit`;
    } finally {
      await sql.end();
    }
  };
  try {
    // One connection, so `begin` and the lock share a session.
    await sql`begin`;
    await lock(sql);
    const [row] = await sql<{ pid: number }[]>`select pg_backend_pid() as pid`;
    return { pid: row!.pid, release };
  } catch (error) {
    await release().catch(() => undefined);
    throw error;
  }
}

/** Holds the global topology lock until `release()`. */
export const holdTopologyLock = () =>
  holdTransaction(
    (sql) =>
      sql`select pg_advisory_xact_lock(${TOPOLOGY_LOCK_KEYS[0]}::int, ${TOPOLOGY_LOCK_KEYS[1]}::int)`,
  );

/**
 * Holds one row lock; `key share` stands for foreign key inserts, `update` for a single-row writer.
 * `table` defaults to tasks; notes and project_assets stand for note and asset-link writers.
 */
export const holdRowLock = (
  id: string,
  strength: 'update' | 'key share',
  table: 'tasks' | 'notes' | 'project_assets' = 'tasks',
) =>
  holdTransaction(async (sql) => {
    const rows =
      strength === 'update'
        ? await sql`select id from ${sql(table)} where id = ${id} for update`
        : await sql`select id from ${sql(table)} where id = ${id} for key share`;
    if (rows.length !== 1) throw new Error('Missing locked row');
  });

/** Waits until at least `n` backends of this database are blocked by another backend. Fails after 5 s. */
export async function waitForBlocked(n: number) {
  const sql = connect();
  try {
    const deadline = Date.now() + 5000;
    for (;;) {
      const [row] = await sql<
        { count: number }[]
      >`select count(*)::int as count from pg_stat_activity
        where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`;
      if (row!.count >= n) return;
      if (Date.now() > deadline)
        throw new Error(`Expected ${n} blocked backends, saw ${row!.count}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    await sql.end();
  }
}

/**
 * Waits until at least `n` backends wait for the topology lock (matched by its advisory key), or for
 * a row lock (matched as backends blocked by `held`'s pid). Fails after 5 s, so a test never hangs.
 */
export async function waitForWaiters(n: number, kind: 'topology'): Promise<void>;
export async function waitForWaiters(n: number, kind: 'row', held: HeldLock): Promise<void>;
export async function waitForWaiters(n: number, kind: 'topology' | 'row', held?: HeldLock) {
  const sql = connect();
  try {
    const deadline = Date.now() + 5000;
    for (;;) {
      const [row] =
        kind === 'topology'
          ? await sql<{ count: number }[]>`select count(*)::int as count from pg_locks
              where locktype = 'advisory' and not granted
                and database = (select oid from pg_database where datname = current_database())
                and classid::bigint = ${TOPOLOGY_LOCK_KEYS[0]} and objid::bigint = ${TOPOLOGY_LOCK_KEYS[1]}
                and objsubid = 2`
          : await sql<{ count: number }[]>`select count(*)::int as count from pg_stat_activity
              where ${held!.pid}::int = any(pg_blocking_pids(pid))`;
      if (row!.count >= n) return;
      if (Date.now() > deadline)
        throw new Error(`Expected ${n} ${kind} lock waiters, saw ${row!.count}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    await sql.end();
  }
}
