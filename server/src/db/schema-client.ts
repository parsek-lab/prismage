import type postgres from 'postgres';

const SET_SCHEMA = 'set local search_path = public';

/**
 * Drizzle uses only unsafe() and begin() to execute postgres-js queries. Pin their schema
 * inside the SAME transaction as the query: session/startup settings are not reliable on
 * transaction poolers. Raw getSql() remains available for maintenance and connection cleanup.
 */
export function schemaClient(client: postgres.Sql): postgres.Sql {
  return new Proxy(client, {
    get(target, property, receiver) {
      if (property === 'begin') {
        return (callback: (tx: postgres.TransactionSql) => Promise<unknown>) =>
          target.begin(async (tx) => {
            await tx.unsafe(SET_SCHEMA);
            // Native transaction client preserves Drizzle savepoints and transaction options.
            return callback(tx);
          });
      }
      if (property === 'unsafe') {
        return (...args: Parameters<postgres.Sql['unsafe']>) => {
          let pending: Promise<unknown> | undefined;
          const execute = (arrays = false) => {
            pending ??= target.begin(async (tx) => {
              await tx.unsafe(SET_SCHEMA);
              const query = tx.unsafe(...args);
              return arrays ? query.values() : query;
            });
            return pending;
          };
          // Preserve the lazy thenable and values() interface used by Drizzle. A query runs
          // exactly once, whether Drizzle asks for object rows or positional value arrays.
          return {
            then: (...handlers: Parameters<Promise<unknown>['then']>) =>
              execute().then(...handlers),
            catch: (...handlers: Parameters<Promise<unknown>['catch']>) =>
              execute().catch(...handlers),
            finally: (...handlers: Parameters<Promise<unknown>['finally']>) =>
              execute().finally(...handlers),
            values: () => execute(true),
          };
        };
      }
      return Reflect.get(target, property, receiver);
    },
  });
}
