import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { taskParentOptionsSchema, taskSchema, tasksSchema, type Me } from 'shared';
import { createApp } from '../app';
import { getDb, getSql, one } from '../db/client';
import {
  assets,
  auditLog,
  itemTeams,
  notes,
  notifications,
  projectAssets,
  projects,
  taskSubscribers,
  tasks,
} from '../db/schema';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor } from '../test/http';
import {
  holdRowLock,
  holdTopologyLock,
  holdTransaction,
  waitForWaiters,
  type HeldLock,
} from '../test/locks';
import { seedProjectAccess, seedTeam } from '../test/project-access';

type Actor = { id: string; token: string; me: Me };
const db = getDb();
const app = createApp();
let owner: Actor;
let writer: Actor;
let reader: Actor;
let outsider: Actor;
let admin: Actor;
// Writer: write on A and B, read on C. Reader: read on B. Owner: write everywhere.
let projectA: string;
let projectB: string;
let projectC: string;

const request = (path: string, who: Actor = writer, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data });
const patch = (id: string, data: unknown, who: Actor = writer) =>
  request(`/tasks/${id}`, who, 'PATCH', data);

/** Error bodies of the new paths carry only the code. */
async function expectCode(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: { code } });
}

/** Inserted directly; `hidden` sets an override without grants, so only the owner reads it. */
async function task(
  projectId: string,
  {
    parentId = null,
    hidden = false,
    title = 'Task',
    status = 'todo',
    createdBy = owner.id,
    assigneeId = null,
  }: Partial<{
    parentId: string | null;
    hidden: boolean;
    title: string;
    status: 'todo' | 'doing' | 'blocked' | 'done';
    createdBy: string;
    assigneeId: string | null;
  }> = {},
) {
  return one(
    await db
      .insert(tasks)
      .values({ projectId, title, parentId, status, assigneeId, teamOverride: hidden, createdBy })
      .returning(),
  );
}
const rowOf = async (id: string) => one(await db.select().from(tasks).where(eq(tasks.id, id)));
/** Every column of the given tasks, to prove that nothing was written. */
const snapshot = (ids: string[]) =>
  db.select().from(tasks).where(inArray(tasks.id, ids)).orderBy(tasks.id);
/** A link asset owned by the task. */
async function ownedLink(taskId: string, teamOverride = false) {
  const asset = one(
    await db
      .insert(assets)
      .values({
        kind: 'link',
        status: 'ready',
        name: 'Link',
        url: 'https://example.com',
        uploadedBy: owner.id,
      })
      .returning(),
  );
  return one(
    await db
      .insert(projectAssets)
      .values({ taskId, assetId: asset.id, createdBy: owner.id, teamOverride })
      .returning(),
  );
}
const parentOf = async (id: string) =>
  one(await db.select({ parentId: tasks.parentId }).from(tasks).where(eq(tasks.id, id))).parentId;

/** No task is its own ancestor; the walk stops when it revisits a node. */
async function expectAcyclic() {
  const rows = await db.execute(sql`with recursive walk(start, current, path) as (
      select id, parent_id, array[id] from tasks where parent_id is not null
      union all
      select w.start, t.parent_id, w.path || t.id from walk w join tasks t on t.id = w.current
      where t.parent_id is not null and not (w.current = any(w.path)))
    select start from walk where current = start`);
  expect(rows).toHaveLength(0);
}

/**
 * Holds the topology lock, starts each request only after the previous one waits for it, then
 * releases. The assertions on the outcomes check the order; nothing relies on timing.
 */
async function queued(...starts: (() => Response | Promise<Response>)[]) {
  const held = await holdTopologyLock();
  const pending: (Response | Promise<Response>)[] = [];
  try {
    for (const start of starts) {
      pending.push(start());
      await waitForWaiters(pending.length, 'topology');
    }
  } finally {
    await held.release();
  }
  const responses = await Promise.all(pending);
  // K12: no request fails with a server error.
  for (const response of responses) expect(response.status).toBeLessThan(500);
  return responses;
}

/** Fails instead of hanging when a request that must not wait on a held lock does wait. */
async function unblocked<T>(pending: T | Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Request waited on a held lock')), 3000);
  });
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

beforeAll(assertEmptyDb);
beforeEach(async () => {
  [owner, writer, reader, outsider] = await Promise.all([
    createActor(),
    createActor(),
    createActor(),
    createActor(),
  ]);
  admin = await createActor({ isAdmin: true });
  const rows = await db
    .insert(projects)
    .values([{ name: 'Alpha' }, { name: 'Beta' }, { name: 'Gamma' }])
    .returning();
  [projectA, projectB, projectC] = rows.map((row) => row.id) as [string, string, string];
  await seedProjectAccess(projectA, [owner, writer, { ...admin, level: 'read' }]);
  await seedProjectAccess(projectB, [owner, writer, { ...reader, level: 'read' }]);
  await seedProjectAccess(projectC, [owner, { ...writer, level: 'read' }]);
});
afterEach(async () => {
  await expectAcyclic();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

describe('read and visibility', () => {
  it('V1 names a readable cross-project parent', async () => {
    const parent = await task(projectB, { title: 'Parent' });
    const child = await task(projectA, { parentId: parent.id });
    const response = await request(`/tasks/${child.id}`);
    expect(response.status).toBe(200);
    expect(taskSchema.parse(await response.json()).parent).toEqual({
      id: parent.id,
      title: 'Parent',
      projectName: 'Beta',
    });
  });

  it('V2 hides an unreadable parent completely', async () => {
    const parent = await task(projectB, { hidden: true });
    const child = await task(projectA, { parentId: parent.id });
    const text = await (await request(`/tasks/${child.id}`)).text();
    expect(taskSchema.parse(JSON.parse(text)).parent).toBeNull();
    expect(text).not.toContain(parent.id);
  });

  it('V3 includes parent in every list item', async () => {
    const parent = await task(projectA, { title: 'Parent' });
    const child = await task(projectA, { parentId: parent.id });
    for (const path of [`/projects/${projectA}/tasks`, '/tasks?assignee=all']) {
      const { items } = tasksSchema.parse(await (await request(path)).json());
      expect(items).toHaveLength(2);
      expect(items.find((item) => item.id === child.id)?.parent?.id).toBe(parent.id);
      expect(items.find((item) => item.id === parent.id)?.parent).toBeNull();
    }
  });

  it('V4 V5 lists readable direct children of any project in creation order', async () => {
    const parent = await task(projectA);
    const first = await task(projectB, { parentId: parent.id, title: 'First' });
    const [tieA, tieB] = [
      await task(projectA, { parentId: parent.id }),
      await task(projectC, { parentId: parent.id }),
    ].sort((left, right) => left.id.localeCompare(right.id));
    await task(projectA, { parentId: parent.id, hidden: true });
    await task(projectA, { parentId: first.id });
    const at = new Date('2030-01-01T00:00:00Z');
    await db
      .update(tasks)
      .set({ createdAt: new Date('2029-01-01T00:00:00Z') })
      .where(eq(tasks.id, first.id));
    await db
      .update(tasks)
      .set({ createdAt: at })
      .where(inArray(tasks.id, [tieA!.id, tieB!.id]));
    const response = await request(`/tasks/${parent.id}/subtasks`);
    expect(response.status).toBe(200);
    const { items } = tasksSchema.parse(await response.json());
    expect(items.map((item) => item.id)).toEqual([first.id, tieA!.id, tieB!.id]);
  });

  it('V6 refuses subtasks of an unreadable task', async () => {
    const hidden = await task(projectA, { hidden: true });
    await expectCode(await request(`/tasks/${hidden.id}/subtasks`), 404, 'NOT_FOUND');
    const plain = await task(projectA);
    await expectCode(await request(`/tasks/${plain.id}/subtasks`, outsider), 404, 'NOT_FOUND');
  });

  it('V7 offers every readable task ordered by project name, title and id', async () => {
    const beta = await task(projectB, { title: 'b' });
    const [same1, same2] = [
      await task(projectA, { title: 'a' }),
      await task(projectA, { title: 'a' }),
    ].sort((left, right) => left.id.localeCompare(right.id));
    const late = await task(projectA, { title: 'z' });
    const gamma = await task(projectC, { title: 'c' });
    await task(projectA, { title: 'hidden', hidden: true });
    const options = async (who: Actor) =>
      taskParentOptionsSchema.parse(await (await request('/tasks/parent-options', who)).json())
        .items;
    expect(await options(writer)).toEqual([
      { id: same1!.id, title: 'a', projectName: 'Alpha' },
      { id: same2!.id, title: 'a', projectName: 'Alpha' },
      { id: late.id, title: 'z', projectName: 'Alpha' },
      { id: beta.id, title: 'b', projectName: 'Beta' },
      { id: gamma.id, title: 'c', projectName: 'Gamma' },
    ]);
    expect((await options(reader)).map((item) => item.id)).toEqual([beta.id]);
    expect(await options(outsider)).toEqual([]);
  });

  it('V8 excludes the task and all its descendants, also below a hidden task', async () => {
    const root = await task(projectA);
    const child = await task(projectB, { parentId: root.id });
    const hidden = await task(projectA, { parentId: child.id, hidden: true });
    await task(projectA, { parentId: hidden.id });
    const other = await task(projectA);
    const response = await request(`/tasks/parent-options?taskId=${root.id}`);
    expect(
      taskParentOptionsSchema.parse(await response.json()).items.map((item) => item.id),
    ).toEqual([other.id]);
  });

  it('V9 is not capped', async () => {
    await db.insert(tasks).values(
      Array.from({ length: 250 }, (_, index) => ({
        projectId: projectA,
        title: `Task ${index}`,
        createdBy: owner.id,
      })),
    );
    const response = await request('/tasks/parent-options');
    expect(taskParentOptionsSchema.parse(await response.json()).items).toHaveLength(250);
  });

  it('V10 refuses an unreadable or missing taskId the same way', async () => {
    const hidden = await task(projectA, { hidden: true });
    await expectCode(await request(`/tasks/parent-options?taskId=${hidden.id}`), 404, 'NOT_FOUND');
    await expectCode(
      await request(`/tasks/parent-options?taskId=${randomUUID()}`),
      404,
      'NOT_FOUND',
    );
    expect((await request('/tasks/parent-options?taskId=nope')).status).toBe(400);
  });

  /** Ids of the options the default actor receives, in server order. */
  const optionIds = async (path: string, who: Actor = writer) =>
    taskParentOptionsSchema
      .parse(await (await request(`/tasks/parent-options${path}`, who)).json())
      .items.map((item) => item.id);

  it('V11 scopes to the exact project id, not to a project name', async () => {
    const [twin] = await db.insert(projects).values({ name: 'Alpha' }).returning();
    const twinId = twin!.id;
    await seedProjectAccess(twinId, [owner, { ...writer, level: 'read' }]);
    const inA = await task(projectA, { title: 'Shared' });
    const inTwin = await task(twinId, { title: 'Shared' });
    await task(projectB, { title: 'Shared' });
    expect(await optionIds(`?projectId=${projectA}`)).toEqual([inA.id]);
    expect(await optionIds(`?projectId=${twinId}`)).toEqual([inTwin.id]);
    // No projectId keeps the all-readable-project directory.
    expect(await optionIds('')).toHaveLength(3);
  });

  it('V12 filters inside the query: 250 unrelated readable tasks do not hide the candidates', async () => {
    await task(projectA, { title: 'Candidate' });
    await db.insert(tasks).values(
      Array.from({ length: 250 }, (_, index) => ({
        projectId: projectB,
        title: `Other ${index}`,
        createdBy: owner.id,
      })),
    );
    const items = taskParentOptionsSchema.parse(
      await (await request(`/tasks/parent-options?projectId=${projectA}`)).json(),
    ).items;
    expect(items).toEqual([{ id: expect.any(String), title: 'Candidate', projectName: 'Alpha' }]);
    // The unscoped directory still returns every readable row, uncapped.
    expect(await optionIds('')).toHaveLength(251);
  });

  it('V13 keeps ACL, archived and cycle exclusions inside the scoped project', async () => {
    const root = await task(projectA, { title: 'Root' });
    const child = await task(projectA, { parentId: root.id, title: 'Child' });
    const hiddenIntermediate = await task(projectA, {
      parentId: child.id,
      hidden: true,
      title: 'Hidden',
    });
    const belowHidden = await task(projectA, {
      parentId: hiddenIntermediate.id,
      title: 'Below hidden',
    });
    await task(projectA, { hidden: true, title: 'Hidden leaf' });
    const archived = await task(projectA, { title: 'Archived' });
    await db.update(tasks).set({ status: 'archived' }).where(eq(tasks.id, archived.id));
    const other = await task(projectA, { title: 'Other' });
    expect(await optionIds(`?projectId=${projectA}&taskId=${root.id}`)).toEqual([other.id]);
    // The hidden intermediate and the archived task stay out; its readable child remains.
    expect(await optionIds(`?projectId=${projectA}`)).toEqual([
      belowHidden.id,
      child.id,
      other.id,
      root.id,
    ]);
  });

  it('V14 refuses unreadable, missing and malformed projectId without disclosing candidates', async () => {
    await task(projectA, { title: 'Alpha task' });
    await task(projectC, { title: 'Gamma task' });
    // `reader` reads only Beta.
    const denied = await request(`/tasks/parent-options?projectId=${projectA}`, reader);
    await expectCode(denied, 404, 'NOT_FOUND');
    await expectCode(
      await request(`/tasks/parent-options?projectId=${randomUUID()}`, reader),
      404,
      'NOT_FOUND',
    );
    // An admin outside the project gains no candidate list either.
    const [ungranted] = await db.insert(projects).values({ name: 'Ungranted' }).returning();
    await expectCode(
      await request(`/tasks/parent-options?projectId=${ungranted!.id}`, admin),
      404,
      'NOT_FOUND',
    );
    expect((await request('/tasks/parent-options?projectId=nope')).status).toBe(400);
    expect((await request('/tasks/parent-options?projectId=')).status).toBe(400);
    expect((await request(`/tasks/parent-options?project=${projectA}`)).status).toBe(400);
    await expectCode(await apiRequest(app, '/tasks/parent-options'), 401, 'UNAUTHENTICATED');
  });

  it('V15 keeps taskId exclusions independent from the project scope', async () => {
    const rootB = await task(projectB, { title: 'Root B' });
    await task(projectC, { parentId: rootB.id, title: 'Descendant C' });
    const candidate = await task(projectA, { title: 'Candidate A' });
    const ownProjectTask = await task(projectB, { title: 'Also B' });
    expect(await optionIds(`?projectId=${projectA}&taskId=${rootB.id}`)).toEqual([candidate.id]);
    // The taskId scope does not narrow the directory to that task's project.
    expect(await optionIds(`?projectId=${projectB}&taskId=${rootB.id}`)).toEqual([
      ownProjectTask.id,
    ]);
    // An unreadable taskId is refused before any candidate is disclosed.
    const hidden = await task(projectB, { hidden: true });
    await expectCode(
      await request(`/tasks/parent-options?projectId=${projectA}&taskId=${hidden.id}`),
      404,
      'NOT_FOUND',
    );
  });
});

describe('link, create and unlink', () => {
  const create = (projectId: string, parentId: string) =>
    request(`/projects/${projectId}/tasks`, writer, 'POST', { title: 'Subtask', parentId });

  it('L1 creates a subtask under a parent in another project', async () => {
    const parent = await task(projectB, { title: 'Parent' });
    const response = await create(projectA, parent.id);
    expect(response.status).toBe(201);
    const created = taskSchema.parse(await response.json());
    expect(created.parent).toEqual({ id: parent.id, title: 'Parent', projectName: 'Beta' });
    expect(await parentOf(created.id)).toBe(parent.id);
  });

  it('L2 refuses a missing or unreadable parent identically and inserts nothing', async () => {
    const hidden = await task(projectB, { hidden: true });
    await expectCode(await create(projectA, randomUUID()), 404, 'NOT_FOUND');
    await expectCode(await create(projectA, hidden.id), 404, 'NOT_FOUND');
    expect(await db.select().from(tasks)).toHaveLength(1);
  });

  it('L3 L4 needs only read on the parent', async () => {
    const parent = await task(projectC);
    expect((await create(projectA, parent.id)).status).toBe(201);
    const child = await task(projectA);
    expect((await patch(child.id, { parentId: parent.id })).status).toBe(200);
    expect(await parentOf(child.id)).toBe(parent.id);
  });

  it('L5 needs write on the child', async () => {
    const parent = await task(projectB);
    const child = await task(projectB);
    await expectCode(await patch(child.id, { parentId: parent.id }, reader), 403, 'FORBIDDEN');
    await expectCode(await patch(child.id, { parentId: parent.id }, outsider), 404, 'NOT_FOUND');
    expect(await parentOf(child.id)).toBeNull();
  });

  it('L6 refuses the task itself', async () => {
    const own = await task(projectA);
    await expectCode(await patch(own.id, { parentId: own.id }), 400, 'INVALID_PARENT');
  });

  it('L7 refuses a cycle through five levels', async () => {
    const chain = [await task(projectA)];
    for (let depth = 1; depth <= 5; depth++)
      chain.push(await task(depth % 2 ? projectB : projectA, { parentId: chain[depth - 1]!.id }));
    await expectCode(await patch(chain[0]!.id, { parentId: chain[5]!.id }), 400, 'INVALID_PARENT');
    expect(await parentOf(chain[0]!.id)).toBeNull();
  });

  it('L8 refuses a cycle through an unreadable task', async () => {
    const top = await task(projectA);
    const hidden = await task(projectA, { parentId: top.id, hidden: true });
    const bottom = await task(projectA, { parentId: hidden.id });
    await expectCode(await patch(top.id, { parentId: bottom.id }), 400, 'INVALID_PARENT');
  });

  it('L9 has no depth cap', async () => {
    const chain = [await task(projectA)];
    for (let depth = 1; depth < 50; depth++) {
      const next = await task(projectA);
      expect((await patch(next.id, { parentId: chain[depth - 1]!.id })).status).toBe(200);
      chain.push(next);
    }
    const [row] = await db.execute<{
      depth: number;
    }>(sql`with recursive a(id, parent_id, depth) as (
        select id, parent_id, 1 from tasks where id = ${chain[49]!.id}
        union all select t.id, t.parent_id, a.depth + 1 from tasks t join a on t.id = a.parent_id)
      select max(depth)::int as depth from a`);
    expect(row!.depth).toBe(50);
    // 50 sequential reparents: about 5 s already on main, so the default 5 s timeout was flaky.
  }, 30_000);

  it('L10 clears a hidden parent with write on the child only', async () => {
    const hidden = await task(projectA, { hidden: true });
    const child = await task(projectA, { parentId: hidden.id });
    expect((await patch(child.id, { parentId: null })).status).toBe(200);
    expect(await parentOf(child.id)).toBeNull();
  });

  it('L11 accepts the current parent after it became unreadable', async () => {
    const parent = await task(projectA);
    const child = await task(projectA, { parentId: parent.id });
    await db.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, parent.id));
    const response = await patch(child.id, { parentId: parent.id });
    expect(response.status).toBe(200);
    expect(taskSchema.parse(await response.json()).parent).toBeNull();
    expect(await parentOf(child.id)).toBe(parent.id);
  });

  it('L12 keeps a hidden parent when other fields change', async () => {
    const hidden = await task(projectA, { hidden: true });
    const child = await task(projectA, { parentId: hidden.id });
    const response = await patch(child.id, { title: 'Renamed', status: 'done' });
    expect(response.status).toBe(200);
    expect(await parentOf(child.id)).toBe(hidden.id);
  });
});

describe('delete', () => {
  it('D1 detaches only the direct children of a deleted task', async () => {
    const parent = await task(projectA);
    const readable = await task(projectA, { parentId: parent.id });
    const hidden = await task(projectA, { parentId: parent.id, hidden: true });
    const away = await task(projectB, { parentId: parent.id });
    const grandchild = await task(projectA, { parentId: readable.id });
    expect((await request(`/tasks/${parent.id}`, writer, 'DELETE')).status).toBe(204);
    for (const child of [readable, hidden, away]) expect(await parentOf(child.id)).toBeNull();
    expect(await parentOf(grandchild.id)).toBe(readable.id);
  });

  it('D2 deletes a project and detaches outside subtasks of its tasks', async () => {
    const parent = await task(projectA);
    const inside = await task(projectA, { parentId: parent.id });
    const outside = await task(projectB, { parentId: parent.id });
    const below = await task(projectC, { parentId: inside.id });
    expect((await request(`/projects/${projectA}`, admin, 'DELETE')).status).toBe(204);
    expect(await db.select().from(tasks).where(eq(tasks.projectId, projectA))).toHaveLength(0);
    expect(await parentOf(outside.id)).toBeNull();
    expect(await parentOf(below.id)).toBeNull();
  });
});

describe('concurrency (deterministic)', () => {
  it('K3 delete then link to the deleted parent', async () => {
    const parent = await task(projectA);
    const child = await task(projectA);
    const [deleted, linked] = await queued(
      () => request(`/tasks/${parent.id}`, writer, 'DELETE'),
      () => patch(child.id, { parentId: parent.id }),
    );
    expect(deleted!.status).toBe(204);
    await expectCode(linked!, 404, 'NOT_FOUND');
    expect(await parentOf(child.id)).toBeNull();
  });

  it('K4 link then delete the parent', async () => {
    const parent = await task(projectA);
    const child = await task(projectA);
    const [linked, deleted] = await queued(
      () => patch(child.id, { parentId: parent.id }),
      () => request(`/tasks/${parent.id}`, writer, 'DELETE'),
    );
    expect(linked!.status).toBe(200);
    expect(deleted!.status).toBe(204);
    expect(await parentOf(child.id)).toBeNull();
  });

  it('K5 two opposite links', async () => {
    const [a, b] = [await task(projectA), await task(projectB)];
    const [first, second] = await queued(
      () => patch(a.id, { parentId: b.id }),
      () => patch(b.id, { parentId: a.id }),
    );
    expect(first!.status).toBe(200);
    await expectCode(second!, 400, 'INVALID_PARENT');
  });

  it('K6 a three-task cycle', async () => {
    const [a, b, c] = [await task(projectA), await task(projectA), await task(projectB)];
    const [first, second, third] = await queued(
      () => patch(a.id, { parentId: b.id }),
      () => patch(c.id, { parentId: a.id }),
      () => patch(b.id, { parentId: c.id }),
    );
    expect(first!.status).toBe(200);
    expect(second!.status).toBe(200);
    await expectCode(third!, 400, 'INVALID_PARENT');
  });

  it('K9 delete a project then link under one of its tasks', async () => {
    const parent = await task(projectA);
    const child = await task(projectB);
    const [deleted, linked] = await queued(
      () => request(`/projects/${projectA}`, admin, 'DELETE'),
      () => patch(child.id, { parentId: parent.id }),
    );
    expect(deleted!.status).toBe(204);
    await expectCode(linked!, 404, 'NOT_FOUND');
    expect(await parentOf(child.id)).toBeNull();
  });
});

describe('completion', () => {
  const complete = (id: string, extra: object = {}) => patch(id, { status: 'done', ...extra });

  it('requires confirmation for blocked descendants, completes and notifies them without automatic ancestor changes', async () => {
    const parent = await task(projectA);
    const child = await task(projectB, { parentId: parent.id, status: 'blocked' });
    await db.insert(taskSubscribers).values([
      { taskId: child.id, userId: owner.id },
      { taskId: child.id, userId: writer.id },
    ]);
    const before = await snapshot([parent.id, child.id]);
    await expectCode(await complete(parent.id), 409, 'SUBTASKS_OPEN');
    expect(await snapshot([parent.id, child.id])).toEqual(before);
    expect((await complete(parent.id, { completeSubtasks: true })).status).toBe(200);
    expect((await rowOf(child.id)).status).toBe('done');
    const sent = await db
      .select()
      .from(notifications)
      .where(eq(notifications.resourceId, child.id));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      userId: owner.id,
      type: 'task_status_changed',
      payload: {
        oldStatus: 'blocked',
        newStatus: 'done',
      },
    });
    expect((await patch(child.id, { status: 'blocked' })).status).toBe(200);
    expect((await rowOf(parent.id)).status).toBe('done');
  });

  it('rejects hidden and read-only blocked descendants with generic 403 and no writes', async () => {
    for (const extra of [{ projectId: projectA, hidden: true }, { projectId: projectC }]) {
      const parent = await task(projectA);
      const child = await task(extra.projectId, {
        parentId: parent.id,
        hidden: extra.hidden,
        status: 'blocked',
      });
      const before = await snapshot([parent.id, child.id]);
      await expectCode(
        await complete(parent.id, { completeSubtasks: true }),
        403,
        'SUBTASKS_FORBIDDEN',
      );
      expect(await snapshot([parent.id, child.id])).toEqual(before);
    }
  });

  it('S1 completes without the flag when no descendant is open', async () => {
    const parent = await task(projectA);
    await task(projectA, { parentId: parent.id, status: 'done' });
    expect((await complete(parent.id)).status).toBe(200);
    const leaf = await task(projectA);
    expect((await complete(leaf.id)).status).toBe(200);
    expect((await rowOf(leaf.id)).status).toBe('done');
  });

  it('S2 refuses open descendants without the flag and writes nothing', async () => {
    const parent = await task(projectA, { title: 'Parent' });
    const child = await task(projectA, { parentId: parent.id, status: 'done' });
    const grandchild = await task(projectB, { parentId: child.id });
    const before = await snapshot([parent.id, child.id, grandchild.id]);
    await expectCode(
      await complete(parent.id, { title: 'Renamed', dueDate: '2030-01-01' }),
      409,
      'SUBTASKS_OPEN',
    );
    expect(await snapshot([parent.id, child.id, grandchild.id])).toEqual(before);
  });

  it('S3 completes every open descendant with the flag', async () => {
    const parent = await task(projectA);
    const child = await task(projectB, { parentId: parent.id });
    const grandchild = await task(projectA, { parentId: child.id, status: 'doing' });
    const done = await task(projectA, { parentId: parent.id, status: 'done' });
    const old = new Date('2020-01-01T00:00:00Z');
    await db.update(tasks).set({ updatedAt: old }).where(eq(tasks.id, done.id));
    const response = await complete(parent.id, { completeSubtasks: true });
    expect(response.status).toBe(200);
    expect(taskSchema.parse(await response.json()).status).toBe('done');
    for (const id of [parent.id, child.id, grandchild.id])
      expect((await rowOf(id)).status).toBe('done');
    expect((await rowOf(done.id)).updatedAt).toEqual(old);
  });

  it('S4 refuses a read-only or hidden open descendant generically and writes nothing', async () => {
    for (const blocker of [{ project: projectC }, { project: projectA, hidden: true }]) {
      const parent = await task(projectA);
      const child = await task(projectA, { parentId: parent.id });
      const locked = await task(blocker.project, { parentId: child.id, hidden: blocker.hidden });
      const ids = [parent.id, child.id, locked.id];
      const before = await snapshot(ids);
      await expectCode(
        await complete(parent.id, { completeSubtasks: true }),
        403,
        'SUBTASKS_FORBIDDEN',
      );
      expect(await snapshot(ids)).toEqual(before);
    }
  });

  it('S5 ignores done descendants the caller cannot read', async () => {
    const parent = await task(projectA);
    const hidden = await task(projectA, { parentId: parent.id, hidden: true, status: 'done' });
    const open = await task(projectA, { parentId: parent.id });
    const before = await rowOf(hidden.id);
    expect((await complete(parent.id, { completeSubtasks: true })).status).toBe(200);
    expect(await rowOf(hidden.id)).toEqual(before);
    expect((await rowOf(open.id)).status).toBe('done');
  });

  it('S6 accepts the flag only with status done', async () => {
    const own = await task(projectA);
    for (const data of [{ status: 'doing', completeSubtasks: true }, { completeSubtasks: true }]) {
      const response = await patch(own.id, data);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    }
    expect((await rowOf(own.id)).status).toBe('todo');
  });

  it('S7 couples no other status change', async () => {
    const parent = await task(projectA, { status: 'done' });
    const child = await task(projectA, { parentId: parent.id, status: 'done' });
    expect((await patch(child.id, { status: 'todo' })).status).toBe(200);
    const created = await request(`/projects/${projectB}/tasks`, writer, 'POST', {
      title: 'Open subtask',
      parentId: parent.id,
    });
    expect(created.status).toBe(201);
    expect((await rowOf(parent.id)).status).toBe('done');
  });

  it('S8 notifies once per completed task', async () => {
    const parent = await task(projectA);
    const child = await task(projectA, { parentId: parent.id });
    const grandchild = await task(projectB, { parentId: child.id, status: 'doing' });
    const done = await task(projectA, { parentId: parent.id, status: 'done' });
    await db
      .insert(taskSubscribers)
      .values(
        [parent, child, grandchild, done].map((row) => ({ taskId: row.id, userId: owner.id })),
      );
    expect((await complete(parent.id, { completeSubtasks: true })).status).toBe(200);
    const sent = await db
      .select({ resourceId: notifications.resourceId, payload: notifications.payload })
      .from(notifications)
      .where(
        and(eq(notifications.userId, owner.id), eq(notifications.type, 'task_status_changed')),
      );
    expect(sent.map((row) => row.resourceId).sort()).toEqual(
      [parent.id, child.id, grandchild.id].sort(),
    );
    expect(sent.find((row) => row.resourceId === grandchild.id)?.payload).toMatchObject({
      oldStatus: 'doing',
      newStatus: 'done',
    });
  });
});

describe('move', () => {
  // Assets move with their task only after the previewed inventory is confirmed; a refused
  // preview (the task checks fail first) is sent on unconfirmed to show the same refusal.
  const move = async (id: string, projectId: string, who: Actor = writer) => {
    const preview = await request(`/tasks/${id}/move-preview?projectId=${projectId}`, who);
    const confirmed = preview.ok
      ? { fingerprint: ((await preview.json()) as { fingerprint: string }).fingerprint }
      : {};
    return request(`/tasks/${id}/move`, who, 'POST', { projectId, ...confirmed });
  };

  /** A task-owned note and link, each with a team override, plus an override on the task. */
  async function ownedItems(taskId: string) {
    const team = await seedTeam([owner, writer]);
    const note = one(
      await db
        .insert(notes)
        .values({ taskId, body: 'Note', createdBy: owner.id, teamOverride: true })
        .returning(),
    );
    const link = await ownedLink(taskId, true);
    await db.update(tasks).set({ teamOverride: true }).where(eq(tasks.id, taskId));
    await db.insert(itemTeams).values([
      { resourceType: 'task', resourceId: taskId, teamId: team, level: 'write' },
      { resourceType: 'note', resourceId: note.id, teamId: team, level: 'write' },
      { resourceType: 'asset_link', resourceId: link.id, teamId: team, level: 'write' },
    ]);
    return { note, link };
  }
  const overrides = (ids: string[]) =>
    db.select().from(itemTeams).where(inArray(itemTeams.resourceId, ids));
  const moveAudits = () => db.select().from(auditLog).where(eq(auditLog.action, 'task.move'));

  it('M1 M2 moves the whole subtree with its notes and assets', async () => {
    const above = await task(projectA);
    const root = await task(projectA, { parentId: above.id });
    const child = await task(projectA, { parentId: root.id });
    const far = await task(projectC, { parentId: child.id });
    const items = await ownedItems(far.id);
    const watcher = await createActor();
    await seedProjectAccess(projectC, [{ ...watcher, level: 'read' }]);
    await db.insert(taskSubscribers).values({ taskId: far.id, userId: watcher.id });
    await db.insert(notifications).values({
      userId: watcher.id,
      type: 'task_assigned',
      resourceType: 'task',
      resourceId: far.id,
      projectId: projectC,
      actorId: owner.id,
    });
    const response = await move(root.id, projectB, owner);
    expect(response.status).toBe(200);
    expect(taskSchema.parse(await response.json())).toMatchObject({
      id: root.id,
      projectId: projectB,
    });
    for (const [id, parentId] of [
      [root.id, above.id],
      [child.id, root.id],
      [far.id, child.id],
    ] as const)
      expect(await rowOf(id)).toMatchObject({ projectId: projectB, parentId, teamOverride: false });
    expect((await rowOf(above.id)).projectId).toBe(projectA);
    expect(one(await db.select().from(notes).where(eq(notes.id, items.note.id)))).toMatchObject({
      taskId: far.id,
      projectId: null,
      teamOverride: false,
    });
    expect(
      one(await db.select().from(projectAssets).where(eq(projectAssets.id, items.link.id))),
    ).toMatchObject({ taskId: far.id, projectId: null, teamOverride: false });
    expect(await overrides([far.id, items.note.id, items.link.id])).toEqual([]);
    expect(
      await db.select().from(taskSubscribers).where(eq(taskSubscribers.taskId, far.id)),
    ).toEqual([]);
    expect(
      one(await db.select().from(notifications).where(eq(notifications.resourceId, far.id)))
        .projectId,
    ).toBe(projectB);
    const moves = await moveAudits();
    expect(moves.map((row) => row.resourceId).sort()).toEqual([root.id, child.id, far.id].sort());
    expect(moves.find((row) => row.resourceId === far.id)?.meta).toEqual({
      ids: [projectC, projectB],
    });
  });

  it('M3 leaves descendants already in the target untouched', async () => {
    const root = await task(projectA);
    const there = await task(projectB, { parentId: root.id });
    const items = await ownedItems(there.id);
    const before = await rowOf(there.id);
    expect((await move(root.id, projectB)).status).toBe(200);
    expect(await rowOf(there.id)).toEqual(before);
    expect(await overrides([there.id, items.note.id, items.link.id])).toHaveLength(3);
    expect((await moveAudits()).map((row) => row.resourceId)).toEqual([root.id]);
  });

  it('M4 refuses a blocked descendant generically and changes nothing', async () => {
    const blockers = [
      () => ({ project: projectC }),
      () => ({ project: projectA, hidden: true }),
      // Writable as its creator, but its project is read-only to the caller.
      () => ({ project: projectC, createdBy: writer.id }),
    ];
    for (const blocker of blockers) {
      const { project, ...options } = blocker();
      const root = await task(projectA);
      const child = await task(projectA, { parentId: root.id });
      const locked = await task(project, { parentId: child.id, ...options });
      const items = await ownedItems(child.id);
      await db.insert(taskSubscribers).values({ taskId: child.id, userId: owner.id });
      const ids = [root.id, child.id, locked.id];
      const before = await snapshot(ids);
      const teamsBefore = await overrides([child.id, items.note.id, items.link.id]);
      const text = await (await move(root.id, projectB)).text();
      expect(JSON.parse(text)).toEqual({ error: { code: 'SUBTASKS_FORBIDDEN' } });
      expect(await snapshot(ids)).toEqual(before);
      expect(await overrides([child.id, items.note.id, items.link.id])).toEqual(teamsBefore);
      expect(one(await db.select().from(notes).where(eq(notes.id, items.note.id)))).toEqual(
        items.note,
      );
      expect(
        await db.select().from(taskSubscribers).where(eq(taskSubscribers.taskId, child.id)),
      ).toHaveLength(1);
      expect(await moveAudits()).toEqual([]);
    }
  });

  it('M5 rolls back when a descendant assignee cannot read the target', async () => {
    const onlyA = await createActor();
    await seedProjectAccess(projectA, [onlyA]);
    const root = await task(projectA);
    const child = await task(projectA, { parentId: root.id, assigneeId: onlyA.id });
    const items = await ownedItems(root.id);
    const before = await snapshot([root.id, child.id]);
    await expectCode(await move(root.id, projectB), 409, 'ASSIGNEE_CANNOT_READ');
    expect(await snapshot([root.id, child.id])).toEqual(before);
    expect(await overrides([root.id, items.note.id, items.link.id])).toHaveLength(3);
    expect(await moveAudits()).toEqual([]);
  });

  it('M6 keeps the existing root checks', async () => {
    const root = await task(projectB);
    await expectCode(await move(root.id, projectB), 400, 'INVALID_REFERENCE');
    const [hiddenProject] = await db.insert(projects).values({ name: 'Delta' }).returning();
    await expectCode(await move(root.id, hiddenProject!.id), 404, 'NOT_FOUND');
    await expectCode(await move(root.id, projectA, reader), 403, 'FORBIDDEN');
  });

  it('M7 leaves sibling branches and the parent alone', async () => {
    const parent = await task(projectA);
    const root = await task(projectA, { parentId: parent.id });
    const sibling = await task(projectA, { parentId: parent.id });
    const nephew = await task(projectA, { parentId: sibling.id });
    const before = await snapshot([parent.id, sibling.id, nephew.id]);
    expect((await move(root.id, projectB)).status).toBe(200);
    expect(await snapshot([parent.id, sibling.id, nephew.id])).toEqual(before);
    expect((await rowOf(root.id)).parentId).toBe(parent.id);
  });
});

describe('concurrency of subtree writes (deterministic)', () => {
  const move = (id: string, projectId: string) =>
    request(`/tasks/${id}/move`, writer, 'POST', { projectId });
  // The move preview is a plain read, so it is not delayed by the row lock held below.
  const fingerprintOf = async (id: string, projectId: string) =>
    (
      (await (
        await request(`/tasks/${id}/move-preview?projectId=${projectId}`, writer)
      ).json()) as {
        fingerprint: string;
      }
    ).fingerprint;

  it('K1 link then move: the move takes the new child along', async () => {
    const [parent, child] = [await task(projectA), await task(projectA)];
    const [linked, moved] = await queued(
      () => patch(child.id, { parentId: parent.id }),
      () => move(parent.id, projectB),
    );
    expect(linked!.status).toBe(200);
    expect(moved!.status).toBe(200);
    expect(await rowOf(child.id)).toMatchObject({ projectId: projectB, parentId: parent.id });
  });

  it('K2 move then link: the child joins after the move', async () => {
    const [parent, child] = [await task(projectA), await task(projectA)];
    const [moved, linked] = await queued(
      () => move(parent.id, projectB),
      () => patch(child.id, { parentId: parent.id }),
    );
    expect(moved!.status).toBe(200);
    expect(linked!.status).toBe(200);
    expect((await rowOf(parent.id)).projectId).toBe(projectB);
    expect(await rowOf(child.id)).toMatchObject({ projectId: projectA, parentId: parent.id });
  });

  it('K7 complete then link an open task: it stays open', async () => {
    const parent = await task(projectA);
    const child = await task(projectA, { parentId: parent.id });
    const late = await task(projectA);
    const [completed, linked] = await queued(
      () => patch(parent.id, { status: 'done', completeSubtasks: true }),
      () => patch(late.id, { parentId: child.id }),
    );
    expect(completed!.status).toBe(200);
    expect(linked!.status).toBe(200);
    expect((await rowOf(child.id)).status).toBe('done');
    expect(await rowOf(late.id)).toMatchObject({ status: 'todo', parentId: child.id });
  });

  it('K8 link then complete: the linked task is completed too', async () => {
    const parent = await task(projectA);
    const child = await task(projectA, { parentId: parent.id });
    const late = await task(projectA);
    const [linked, completed] = await queued(
      () => patch(late.id, { parentId: child.id }),
      () => patch(parent.id, { status: 'done', completeSubtasks: true }),
    );
    expect(linked!.status).toBe(200);
    expect(completed!.status).toBe(200);
    expect((await rowOf(late.id)).status).toBe('done');
  });

  /**
   * An ordinary writer holds one row of the moving subtree: the move waits on it while holding G,
   * a link waits on G, and both finish once the row is released, without deadlock or retry.
   */
  async function blockedMove(lock: (child: string) => Promise<HeldLock>) {
    const parent = await task(projectA);
    const child = await task(projectA, { parentId: parent.id });
    const other = await task(projectA);
    const held = await lock(child.id);
    const pending: (Response | Promise<Response>)[] = [];
    try {
      const fingerprint = await fingerprintOf(parent.id, projectB);
      pending.push(
        request(`/tasks/${parent.id}/move`, writer, 'POST', { projectId: projectB, fingerprint }),
      );
      await waitForWaiters(1, 'row', held);
      pending.push(patch(other.id, { parentId: parent.id }));
      await waitForWaiters(1, 'topology');
    } finally {
      await held.release();
    }
    const [moved, linked] = await Promise.all(pending);
    expect(moved!.status).toBe(200);
    expect(linked!.status).toBe(200);
    expect(await rowOf(child.id)).toMatchObject({ projectId: projectB, parentId: parent.id });
    expect(await rowOf(other.id)).toMatchObject({ projectId: projectA, parentId: parent.id });
  }

  it('K10 a task row writer delays the move without deadlock', () =>
    blockedMove((child) => holdRowLock(child, 'update')));

  it('K10 a note writer of a moving task delays the move without deadlock', () =>
    blockedMove(async (child) => {
      const note = one(
        await db
          .insert(notes)
          .values({ taskId: child, body: 'Note', createdBy: owner.id })
          .returning(),
      );
      return holdRowLock(note.id, 'update', 'notes');
    }));

  it('K10 an asset link writer of a moving task delays the move without deadlock', () =>
    blockedMove(async (child) =>
      holdRowLock((await ownedLink(child)).id, 'update', 'project_assets'),
    ));

  it('K11 a key share lock does not block the move', async () => {
    const parent = await task(projectA);
    const child = await task(projectA, { parentId: parent.id });
    const held = await holdRowLock(child.id, 'key share');
    try {
      expect((await unblocked(move(parent.id, projectB))).status).toBe(200);
    } finally {
      await held.release();
    }
    expect((await rowOf(child.id)).projectId).toBe(projectB);
  });

  it('re-reads a descendant completed by a concurrent writer while completion waits', async () => {
    const parent = await task(projectA);
    const child = await task(projectA, { parentId: parent.id });
    const held = await holdTransaction(
      (sql) => sql`update tasks set status = 'done' where id = ${child.id}`,
    );
    let completed: Response | Promise<Response> | undefined;
    try {
      completed = patch(parent.id, { status: 'done' });
      await waitForWaiters(1, 'row', held);
    } finally {
      await held.release();
    }
    // No flag: the only open descendant was completed meanwhile, so nothing is open any more.
    expect((await completed)!.status).toBe(200);
    expect((await rowOf(parent.id)).status).toBe('done');
  });

  it('keeps a descendant reopened by a concurrent writer reopened', async () => {
    const parent = await task(projectA);
    const child = await task(projectA, { parentId: parent.id, status: 'done' });
    const held = await holdTransaction(
      (sql) => sql`update tasks set status = 'todo' where id = ${child.id}`,
    );
    try {
      // The reopen is uncommitted: completion sees the child done and does not wait for it.
      expect((await unblocked(patch(parent.id, { status: 'done' }))).status).toBe(200);
    } finally {
      await held.release();
    }
    expect((await rowOf(parent.id)).status).toBe('done');
    expect((await rowOf(child.id)).status).toBe('todo');
  });
});
