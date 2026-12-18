import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getDb, getSql, one } from '../db/client';
import { projects, tasks, users } from '../db/schema';
import { ApiError } from '../lib/errors';
import { assertEmptyDb, resetDb } from '../test/db';
import { holdRowLock, holdTopologyLock, waitForWaiters } from '../test/locks';
import { isRetryableDbError, topologyTransaction } from './task-topology';

const db = getDb();
const failing = (code: string) => Object.assign(new Error('database'), { cause: { code } });

beforeAll(assertEmptyDb);
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('topologyTransaction retries', () => {
  it('Y1 retries deadlocks and resolves on the third attempt', async () => {
    let calls = 0;
    const result = await topologyTransaction(async () => {
      calls += 1;
      if (calls < 3) throw failing('40P01');
      return 'done';
    });
    expect(result).toBe('done');
    expect(calls).toBe(3);
  });

  it('Y2 gives up with CONFLICT after three serialization failures', async () => {
    let calls = 0;
    const result = topologyTransaction(async () => {
      calls += 1;
      throw failing('40001');
    });
    await expect(result).rejects.toBeInstanceOf(ApiError);
    await expect(result).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(calls).toBe(3);
  });

  it('Y3 rethrows any other error after one attempt', async () => {
    let calls = 0;
    const error = failing('23505');
    await expect(
      topologyTransaction(async () => {
        calls += 1;
        throw error;
      }),
    ).rejects.toBe(error);
    expect(calls).toBe(1);
    expect(isRetryableDbError(new Error('plain'))).toBe(false);
    expect(isRetryableDbError({ code: '40P01' })).toBe(true);
  });
});

describe('locks', () => {
  it('Y4 takes the topology lock before running fn', async () => {
    const held = await holdTopologyLock();
    let ran = false;
    try {
      const pending = topologyTransaction(async () => {
        ran = true;
      });
      await waitForWaiters(1, 'topology');
      expect(ran).toBe(false);
      await held.release();
      await pending;
      expect(ran).toBe(true);
    } finally {
      await held.release();
    }
  });

  it('row barriers observe a blocked writer, and key share does not block no key update', async () => {
    const [user] = await db
      .insert(users)
      .values({ email: 'lock@test.invalid', status: 'active' })
      .returning();
    const [project] = await db.insert(projects).values({ name: 'Locks' }).returning();
    const task = one(
      await db
        .insert(tasks)
        .values({ projectId: project!.id, title: 'Locked', createdBy: user!.id })
        .returning(),
    );
    const lockRow = () =>
      db.transaction((tx) =>
        tx.select().from(tasks).where(eq(tasks.id, task.id)).for('no key update'),
      );

    const shared = await holdRowLock(task.id, 'key share');
    try {
      expect(await lockRow()).toHaveLength(1);
    } finally {
      await shared.release();
    }

    const exclusive = await holdRowLock(task.id, 'update');
    try {
      let done = false;
      const pending = lockRow().then(() => (done = true));
      await waitForWaiters(1, 'row', exclusive);
      expect(done).toBe(false);
      await exclusive.release();
      await pending;
      expect(done).toBe(true);
    } finally {
      await exclusive.release();
    }
  });
});
