import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import * as schema from './schema';
import { schemaClient } from './schema-client';
import { checkDb, getSql } from './client';
import { assertEmptyDb, resetDb } from '../test/db';

// Simulate the production pooler's empty backend search_path, on the disposable test DB only.
const raw = postgres(process.env.DATABASE_URL_TEST!, {
  max: 1,
  connection: { search_path: '' },
});
const db = drizzle(schemaClient(raw), { schema });
const person = () => ({ email: `${randomUUID()}@schema.test`, status: 'active' as const });

beforeAll(async () => {
  await assertEmptyDb();
  await raw`select set_config('search_path', '', false)`;
});
afterEach(resetDb);
afterAll(async () => {
  await raw.end();
  await getSql().end();
});

it('runs object queries and Drizzle positional result mapping on an empty search_path', async () => {
  const [before] = await raw`select current_setting('search_path') as path`;
  expect(before!.path).toBe('');
  // Returning and select both exercise Drizzle's values() result mapping.
  const [created] = await db.insert(schema.users).values(person()).returning();
  expect(created!.identityKind).toBe('person');
  expect(await db.select().from(schema.users)).toHaveLength(1);
  const result = await db.execute(sql`select current_setting('search_path') as path`);
  expect(result[0]).toEqual({ path: 'public' });
  const [after] = await raw`select current_setting('search_path') as path`;
  expect(after!.path).toBe(''); // LOCAL never contaminates the pooled backend session.
});

it('keeps the pinned schema through a transaction and nested savepoint rollback', async () => {
  await db.transaction(async (tx) => {
    const [created] = await tx.insert(schema.users).values(person()).returning();
    await expect(
      tx.transaction(async (nested) => {
        await nested.insert(schema.users).values(person());
        throw new Error('rollback savepoint');
      }),
    ).rejects.toThrow('rollback savepoint');
    expect(await tx.select().from(schema.users)).toHaveLength(1);
    await tx.update(schema.users).set({ name: 'Retained' }).where(eq(schema.users.id, created!.id));
  });
  expect(await db.select({ name: schema.users.name }).from(schema.users)).toEqual([
    { name: 'Retained' },
  ]);
});

it('rolls an explicit failed transaction back without leaking its schema setting', async () => {
  await expect(
    db.transaction(async (tx) => {
      await tx.insert(schema.users).values(person());
      throw new Error('rollback transaction');
    }),
  ).rejects.toThrow('rollback transaction');
  expect(await db.select().from(schema.users)).toEqual([]);
  expect((await raw`select current_setting('search_path') as path`)[0]!.path).toBe('');
});

it('preserves explicit transaction isolation and read-only options', async () => {
  await db.transaction(
    async (tx) => {
      const result =
        await tx.execute(sql`select current_setting('transaction_isolation') as isolation,
        current_setting('transaction_read_only') as readonly, current_setting('search_path') as path`);
      expect(result[0]).toEqual({ isolation: 'serializable', readonly: 'on', path: 'public' });
    },
    { isolationLevel: 'serializable', accessMode: 'read only' },
  );
});

it('propagates standalone query failures and releases the connection for the next query', async () => {
  await expect(db.execute(sql`select * from schema_client_missing_table`)).rejects.toThrow();
  expect(await db.select().from(schema.users)).toEqual([]);
  expect((await raw`select current_setting('search_path') as path`)[0]!.path).toBe('');
});

it('health validates application schema without reading or creating user data', async () => {
  await checkDb();
  expect(await db.select().from(schema.users)).toEqual([]);
});
