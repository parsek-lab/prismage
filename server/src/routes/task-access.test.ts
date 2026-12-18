import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiErrorSchema, taskSchema, type Me, type Task } from 'shared';
import { createApp } from '../app';
import { canItem } from '../authz';
import { getDb, getSql, one } from '../db/client';
import {
  auditLog,
  itemTeams,
  notes,
  projectAssets,
  assets,
  projects,
  projectTeams,
  tasks,
  teamMembers,
  users,
} from '../db/schema';
import { ApiError } from '../lib/errors';
import {
  accessToken,
  eligibility,
  levelOf,
  probeLevel,
  type Acl,
  type TokenState,
} from '../services/task-access';
import { createTask, updateTask } from '../services/tasks';
import { replaceTeamMembers } from '../services/teams';
import { meDto, updateUser } from '../services/users';
import { assertEmptyDb, resetDb } from '../test/db';
import { apiRequest, createActor, expectError } from '../test/http';
import { seedTeam } from '../test/project-access';
import { waitForBlocked, waitForWaiters } from '../test/locks';

type Actor = { id: string; token: string; me: Me };
const db = getDb();
const app = createApp();
const request = (path: string, who: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data });

let writer: Actor; // creator of most fixtures, team W (project write)
let writer2: Actor; // team W2 (project write)
let target: Actor; // team R (project read): the read-only assignee
let target2: Actor; // also team R
let W: string;
let W2: string;
let R: string;
let projectId: string;

const PRECONDITION = /^v1:[0-9a-f]{64}$/;
const sortRows = (rows: { teamId: string; level: string }[]) =>
  [...rows].sort((a, b) => a.teamId.localeCompare(b.teamId));
const rowsOf = async (taskId: string) =>
  sortRows(
    await db
      .select({ teamId: itemTeams.teamId, level: itemTeams.level })
      .from(itemTeams)
      .where(and(eq(itemTeams.resourceType, 'task'), eq(itemTeams.resourceId, taskId))),
  );
const level = async (who: Actor, taskId: string) => levelOf(db as never, who.me, taskId);
/** Everything a refused request must leave untouched. */
async function counts() {
  const [row] = await getSql()`select
    (select count(*) from tasks)::int as tasks,
    (select count(*) from item_teams)::int as grants,
    (select count(*) from task_subscribers)::int as subscribers,
    (select count(*) from notifications)::int as notifications,
    (select count(*) from push_deliveries)::int as push,
    (select count(*) from audit_log)::int as audit,
    (select count(*) from project_teams)::int as "projectTeams",
    (select count(*) from team_members)::int as members`;
  return row;
}
/** The stored task row (without timestamps it would not change) plus its grants. */
async function taskState(taskId: string) {
  const [row] = await getSql()`select * from tasks where id = ${taskId}`;
  return { row, rows: await rowsOf(taskId) };
}
const teamAudits = async (taskId: string) =>
  (
    await db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(eq(auditLog.action, 'item.teams'), eq(auditLog.resourceId, taskId)))
  ).length;

async function create(data: Record<string, unknown>, who = writer) {
  return request(`/projects/${projectId}/tasks`, who, 'POST', { title: 'Access task', ...data });
}
async function created(data: Record<string, unknown> = {}, who = writer): Promise<Task> {
  const response = await create(data, who);
  expect(response.status).toBe(201);
  return taskSchema.parse(await response.json());
}
const patch = (taskId: string, data: Record<string, unknown>, who = writer) =>
  request(`/tasks/${taskId}`, who, 'PATCH', data);
/** Expects the gate and returns its parsed details. */
async function gate(response: Response) {
  const body = apiErrorSchema.parse(await expectError(response, 409, 'ASSIGNEE_READ_ONLY'));
  const details = body.error.assigneeAccess!;
  expect(details.precondition).toMatch(PRECONDITION);
  return details;
}
/** A task assigned to `target` whose team R already writes it (S5). */
async function editableForTarget() {
  const details = await gate(await create({ assigneeId: target.id }));
  return created({
    assigneeId: target.id,
    assigneeAccess: 'make-editable',
    accessPrecondition: details.precondition,
  });
}
const yesNo = (decision: 'make-editable' | 'read-only', precondition: string) => ({
  assigneeAccess: decision,
  accessPrecondition: precondition,
});

/** A second connection with an open transaction, for barrier-controlled races. */
async function openTransaction() {
  const sql = postgres(process.env.DATABASE_URL_TEST!, { max: 1 });
  await sql`begin`;
  const [row] = await sql<{ pid: number }[]>`select pg_backend_pid() as pid`;
  return {
    sql,
    pid: row!.pid,
    release: async () => {},
    commit: async () => {
      try {
        await sql`commit`;
      } finally {
        await sql.end();
      }
    },
  };
}

beforeAll(assertEmptyDb);
beforeEach(async () => {
  vi.stubEnv('APP_URL', 'http://localhost:5174');
  writer = await createActor();
  writer2 = await createActor();
  target = await createActor();
  target2 = await createActor();
  W = await seedTeam([writer]);
  W2 = await seedTeam([writer2]);
  R = await seedTeam([target, target2]);
  const [project] = await db.insert(projects).values({ name: 'Access' }).returning();
  projectId = project!.id;
  await db.insert(projectTeams).values([
    { projectId, teamId: W, level: 'write' },
    { projectId, teamId: W2, level: 'write' },
    { projectId, teamId: R, level: 'read' },
  ]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

describe('creation defaults and gate', () => {
  it('S1 unassigned and self-assigned creates: explicit override, normal teams read, private write', async () => {
    const owned = (await db.select().from(users).where(eq(users.id, writer.id)))[0]!;
    const [privateTeam] = await getSql()`select id from teams where owner_id = ${owned.id}`;
    await db.insert(projectTeams).values({ projectId, teamId: privateTeam!.id, level: 'write' });
    for (const data of [{}, { assigneeId: writer.id }]) {
      const task = await created(data);
      expect(task.teamOverride).toBe(true);
      expect(await rowsOf(task.id)).toEqual(
        sortRows([
          { teamId: W, level: 'read' },
          { teamId: W2, level: 'read' },
          { teamId: R, level: 'read' },
          { teamId: privateTeam!.id, level: 'write' },
        ]),
      );
      expect(await level(writer, task.id)).toBe('write');
      expect(await level(writer2, task.id)).toBe('read');
      expect(await teamAudits(task.id)).toBe(1);
    }
  });

  it('S2 another assignee with a project-write team: write teams default to write, no gate', async () => {
    const task = await created({ assigneeId: writer2.id });
    expect(await rowsOf(task.id)).toEqual(
      sortRows([
        { teamId: W, level: 'write' },
        { teamId: W2, level: 'write' },
        { teamId: R, level: 'read' },
      ]),
    );
    expect(await level(writer2, task.id)).toBe('write');
  });

  it('S3 a read-only assignee is gated and nothing is committed', async () => {
    const before = await counts();
    const details = await gate(await create({ assigneeId: target.id }));
    expect(details).toMatchObject({ canMakeEditable: true });
    expect(details.reason).toBeUndefined();
    expect(await counts()).toEqual(before);
  });

  it('S4 No stores the defaults; the assignee reads but cannot write', async () => {
    const details = await gate(await create({ assigneeId: target.id }));
    const task = await created({
      assigneeId: target.id,
      ...yesNo('read-only', details.precondition),
    });
    expect(await rowsOf(task.id)).toEqual(
      sortRows([
        { teamId: W, level: 'write' },
        { teamId: W2, level: 'write' },
        { teamId: R, level: 'read' },
      ]),
    );
    expect(await level(target, task.id)).toBe('read');
  });

  it('S5 Yes raises every associated team to write, project and membership unchanged', async () => {
    const before = await counts();
    const task = await editableForTarget();
    expect(await rowsOf(task.id)).toEqual(
      sortRows([W, W2, R].map((teamId) => ({ teamId, level: 'write' }))),
    );
    expect(await level(target, task.id)).toBe('write');
    expect(await level(target2, task.id)).toBe('write');
    const after = await counts();
    expect(after!.projectTeams).toBe(before!.projectTeams);
    expect(after!.members).toBe(before!.members);
  });

  it('S6/S7 malformed decisions are validation errors', async () => {
    const precondition = `v1:${'0'.repeat(64)}`;
    for (const data of [
      { ...yesNo('read-only', precondition) },
      { assigneeId: null, ...yesNo('read-only', precondition) },
      { assigneeId: target.id, assigneeAccess: 'read-only' },
      { assigneeId: target.id, accessPrecondition: precondition },
      { assigneeId: target.id, ...yesNo('read-only', 'v1:short') },
    ])
      await expectError(await create(data), 400, 'VALIDATION_ERROR');
  });

  it('S8/S9 a decision on a non-gated create or with a wrong token is ACCESS_CHANGED', async () => {
    const before = await counts();
    const details = await gate(await create({ assigneeId: target.id }));
    for (const data of [
      { assigneeId: writer.id, ...yesNo('read-only', details.precondition) },
      { assigneeId: writer2.id, ...yesNo('make-editable', details.precondition) },
      { assigneeId: target.id, ...yesNo('read-only', `v1:${'a'.repeat(64)}`) },
    ])
      await expectError(await create(data), 409, 'ACCESS_CHANGED');
    expect(await counts()).toEqual(before);
  });

  it('S10 inactive or unknown assignees keep ASSIGNEE_CANNOT_READ, never the gate', async () => {
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, target2.id));
    const before = await counts();
    for (const assigneeId of [target2.id, randomUUID()])
      await expectError(await create({ assigneeId }), 409, 'ASSIGNEE_CANNOT_READ');
    expect(await counts()).toEqual(before);
  });

  it('S11 create is not idempotent: a replayed decision creates a second task', async () => {
    const details = await gate(await create({ assigneeId: target.id }));
    const data = { assigneeId: target.id, ...yesNo('read-only', details.precondition) };
    const first = await created(data);
    const second = await created(data);
    expect(first.id).not.toBe(second.id);
  });
});

describe('update gate', () => {
  let task: Task;
  beforeEach(async () => {
    task = await created();
  });

  it('U1 reassigning to a read-only target is gated and leaves everything unchanged', async () => {
    const before = await counts();
    const state = await taskState(task.id);
    await gate(await patch(task.id, { assigneeId: target.id }));
    expect(await taskState(task.id)).toEqual(state);
    expect(await counts()).toEqual(before);
  });

  it('U2/U3 No saves the reassignment with the saved or the pending teams', async () => {
    const saved = await rowsOf(task.id);
    const details = await gate(await patch(task.id, { assigneeId: target.id }));
    const response = await patch(task.id, {
      assigneeId: target.id,
      ...yesNo('read-only', details.precondition),
    });
    expect(response.status).toBe(200);
    expect(await rowsOf(task.id)).toEqual(saved);

    const other = await created();
    const teams = [
      { teamId: W, level: 'write' },
      { teamId: R, level: 'read' },
    ];
    const pending = await gate(await patch(other.id, { assigneeId: target.id, teams }));
    expect(
      (
        await patch(other.id, {
          assigneeId: target.id,
          teams,
          ...yesNo('read-only', pending.precondition),
        })
      ).status,
    ).toBe(200);
    expect(await rowsOf(other.id)).toEqual(sortRows(teams));
    expect(await level(target, other.id)).toBe('read');
  });

  it('U4 Yes on an override task raises the same teams, with one item.teams audit', async () => {
    const audits = await teamAudits(task.id);
    const details = await gate(await patch(task.id, { assigneeId: target.id }));
    const response = await patch(task.id, {
      assigneeId: target.id,
      ...yesNo('make-editable', details.precondition),
    });
    expect(response.status).toBe(200);
    expect(await rowsOf(task.id)).toEqual(
      sortRows([W, W2, R].map((teamId) => ({ teamId, level: 'write' }))),
    );
    expect(await teamAudits(task.id)).toBe(audits + 1);
    expect(await level(target, task.id)).toBe('write');
  });

  it('U5/U6 Yes on an inherited task, or with teams null, writes an all-write override', async () => {
    await db.update(tasks).set({ teamOverride: false }).where(eq(tasks.id, task.id));
    await db.delete(itemTeams).where(eq(itemTeams.resourceId, task.id));
    const details = await gate(await patch(task.id, { assigneeId: target.id }));
    const response = await patch(task.id, {
      assigneeId: target.id,
      ...yesNo('make-editable', details.precondition),
    });
    expect(taskSchema.parse(await response.json()).teamOverride).toBe(true);
    expect(await rowsOf(task.id)).toEqual(
      sortRows([W, W2, R].map((teamId) => ({ teamId, level: 'write' }))),
    );

    const other = await created();
    const nulls = await gate(await patch(other.id, { assigneeId: target.id, teams: null }));
    expect(
      (
        await patch(other.id, {
          assigneeId: target.id,
          teams: null,
          ...yesNo('make-editable', nulls.precondition),
        })
      ).status,
    ).toBe(200);
    expect(await rowsOf(other.id)).toEqual(
      sortRows([W, W2, R].map((teamId) => ({ teamId, level: 'write' }))),
    );
  });

  it('U7 a teams edit that drops the assignee from write to read is gated', async () => {
    const editable = await editableForTarget();
    const teams = [
      { teamId: W, level: 'write' },
      { teamId: R, level: 'read' },
    ];
    const details = await gate(await patch(editable.id, { teams }));
    const no = await patch(editable.id, { teams, ...yesNo('read-only', details.precondition) });
    expect(no.status).toBe(200);
    expect(await rowsOf(editable.id)).toEqual(sortRows(teams));

    const again = await editableForTarget();
    const second = await gate(await patch(again.id, { teams }));
    expect(
      (await patch(again.id, { teams, ...yesNo('make-editable', second.precondition) })).status,
    ).toBe(200);
    expect(await rowsOf(again.id)).toEqual(
      sortRows([W, R].map((teamId) => ({ teamId, level: 'write' }))),
    );
  });

  it('U8 teams edits that keep the assignee read, or writable, are not gated', async () => {
    const details = await gate(await patch(task.id, { assigneeId: target.id }));
    await patch(task.id, { assigneeId: target.id, ...yesNo('read-only', details.precondition) });
    const stillRead = await patch(task.id, {
      teams: [
        { teamId: W2, level: 'write' },
        { teamId: R, level: 'read' },
      ],
    });
    expect(stillRead.status).toBe(200);
    const editable = await editableForTarget();
    const staysWrite = await patch(editable.id, {
      teams: [
        { teamId: W, level: 'read' },
        { teamId: R, level: 'write' },
      ],
    });
    expect(staysWrite.status).toBe(200);
  });

  it('U9 selections that leave the target unable to read are ASSIGNEE_CANNOT_READ with rollback', async () => {
    const state = await taskState(task.id);
    const before = await counts();
    for (const teams of [[], [{ teamId: W, level: 'write' }]])
      await expectError(
        await patch(task.id, { assigneeId: target.id, teams }),
        409,
        'ASSIGNEE_CANNOT_READ',
      );
    expect(await taskState(task.id)).toEqual(state);
    expect(await counts()).toEqual(before);
  });

  it('U10 title, description, due and status saves are not evaluated', async () => {
    const details = await gate(await patch(task.id, { assigneeId: target.id }));
    await patch(task.id, { assigneeId: target.id, ...yesNo('read-only', details.precondition) });
    for (const data of [
      { title: 'Renamed' },
      { description: 'Body' },
      { dueDate: '2030-01-01' },
      { status: 'doing' },
      { assigneeId: target.id },
    ])
      expect((await patch(task.id, data)).status).toBe(200);
  });

  it('U11 writable targets, the creator and clearing the assignee are not gated', async () => {
    for (const assigneeId of [writer.id, null]) {
      const response = await patch(task.id, { assigneeId });
      expect(response.status).toBe(200);
    }
    const assigned = await created({ assigneeId: writer2.id });
    expect((await patch(assigned.id, { assigneeId: writer.id })).status).toBe(200);
    expect((await patch(assigned.id, { assigneeId: writer2.id })).status).toBe(200);
  });

  it('U12 self-assignment that leaves the caller read follows the same gate', async () => {
    const assigned = await created({ assigneeId: writer2.id });
    const teams = [
      { teamId: W, level: 'write' },
      { teamId: W2, level: 'read' },
      { teamId: R, level: 'read' },
    ];
    const reassigned = await patch(assigned.id, { assigneeId: writer.id }, writer2);
    expect(reassigned.status).toBe(200);
    const details = await gate(
      await patch(assigned.id, { assigneeId: writer2.id, teams }, writer2),
    );
    expect(details.canMakeEditable).toBe(true);
  });

  it('U13 a decision without an assignee or teams change is a validation error', async () => {
    const precondition = `v1:${'b'.repeat(64)}`;
    for (const data of [
      yesNo('read-only', precondition),
      { title: 'x', ...yesNo('make-editable', precondition) },
    ])
      await expectError(await patch(task.id, data), 400, 'VALIDATION_ERROR');
  });

  it('U14 a decision with an unchanged assignee and no teams is ACCESS_CHANGED', async () => {
    const details = await gate(await patch(task.id, { assigneeId: target.id }));
    await patch(task.id, { assigneeId: target.id, ...yesNo('read-only', details.precondition) });
    await expectError(
      await patch(task.id, { assigneeId: target.id, ...yesNo('read-only', details.precondition) }),
      409,
      'ACCESS_CHANGED',
    );
  });

  it('U15 archived tasks and callers without write never reach the gate', async () => {
    const details = await gate(await patch(task.id, { assigneeId: target.id }));
    await expectError(
      await patch(
        task.id,
        { assigneeId: target.id, ...yesNo('read-only', details.precondition) },
        writer2,
      ),
      403,
      'FORBIDDEN',
    );
    await db.update(tasks).set({ status: 'archived' }).where(eq(tasks.id, task.id));
    await expectError(
      await patch(task.id, { assigneeId: target.id, ...yesNo('read-only', details.precondition) }),
      409,
      'TASK_ARCHIVED',
    );
  });

  it('U16 the gate runs before the subtask cascade, and the decision completes both', async () => {
    const child = await created({ parentId: task.id });
    await expectError(
      await patch(task.id, { status: 'done', assigneeId: target.id }),
      409,
      'SUBTASKS_OPEN',
    );
    const data = { status: 'done', completeSubtasks: true, assigneeId: target.id };
    const details = await gate(await patch(task.id, data));
    expect((await taskState(child.id)).row!.status).toBe('todo');
    expect(
      (await patch(task.id, { ...data, ...yesNo('read-only', details.precondition) })).status,
    ).toBe(200);
    expect((await taskState(child.id)).row!.status).toBe('done');
  });

  it('U17 a No is not remembered: a later read-only reassignment is gated again', async () => {
    const details = await gate(await patch(task.id, { assigneeId: target.id }));
    await patch(task.id, { assigneeId: target.id, ...yesNo('read-only', details.precondition) });
    expect((await patch(task.id, { assigneeId: null })).status).toBe(200);
    await gate(await patch(task.id, { assigneeId: target.id }));
  });

  it('U18 a service identity in a read team is gated like a person', async () => {
    const id = randomUUID();
    const service = one(
      await db
        .insert(users)
        .values({
          id,
          identityKind: 'service',
          email: `service-${id}@agents.invalid`,
          name: 'Agent',
          status: 'active',
        })
        .returning(),
    );
    await db.insert(teamMembers).values({ teamId: R, userId: service.id });
    const details = await gate(await patch(task.id, { assigneeId: service.id }));
    expect(
      (
        await patch(task.id, {
          assigneeId: service.id,
          ...yesNo('make-editable', details.precondition),
        })
      ).status,
    ).toBe(200);
    expect(await levelOf(db as never, meDto(service), task.id)).toBe('write');
  });

  it('U19 a creator without project read gets no bypass: ASSIGNEE_CANNOT_READ and rollback', async () => {
    const byWriter2 = await created({ assigneeId: writer.id }, writer2);
    await db.delete(projectTeams).where(eq(projectTeams.teamId, W2));
    await db.delete(itemTeams).where(eq(itemTeams.teamId, W2));
    const state = await taskState(byWriter2.id);
    await expectError(
      await patch(byWriter2.id, { assigneeId: writer2.id }),
      409,
      'ASSIGNEE_CANNOT_READ',
    );
    expect(await taskState(byWriter2.id)).toEqual(state);
  });
});

describe('staleness', () => {
  let task: Task;
  let precondition: string;
  beforeEach(async () => {
    task = await created();
    precondition = (await gate(await patch(task.id, { assigneeId: target.id }))).precondition;
  });
  const answerNo = () =>
    patch(task.id, { assigneeId: target.id, ...yesNo('read-only', precondition) });

  it('R1 a concurrent teams save is never overwritten', async () => {
    const teams = [
      { teamId: W, level: 'write' },
      { teamId: R, level: 'read' },
    ];
    expect((await patch(task.id, { teams })).status).toBe(200);
    const state = await taskState(task.id);
    await expectError(await answerNo(), 409, 'ACCESS_CHANGED');
    expect(await taskState(task.id)).toEqual(state);
  });

  it('R2 a concurrent assignee change invalidates the decision', async () => {
    // The creator always writes, so this reassignment is not gated.
    expect((await patch(task.id, { assigneeId: writer.id })).status).toBe(200);
    await expectError(await answerNo(), 409, 'ACCESS_CHANGED');
  });

  it('R3 a concurrent override flag change invalidates the decision', async () => {
    expect((await patch(task.id, { teams: null })).status).toBe(200);
    await expectError(await answerNo(), 409, 'ACCESS_CHANGED');
    const other = await created();
    const token = (await gate(await patch(other.id, { assigneeId: target.id }))).precondition;
    await db.update(tasks).set({ teamOverride: false }).where(eq(tasks.id, other.id));
    await db.delete(itemTeams).where(eq(itemTeams.resourceId, other.id));
    await expectError(
      await patch(other.id, { assigneeId: target.id, ...yesNo('read-only', token) }),
      409,
      'ACCESS_CHANGED',
    );
  });

  it('R4 a decision is refused when the gate disappeared', async () => {
    await db.insert(teamMembers).values({ teamId: W, userId: target.id });
    // Defaults gave W read, so target is still read: make W write on the task instead.
    await db
      .update(itemTeams)
      .set({ level: 'write' })
      .where(and(eq(itemTeams.resourceId, task.id), eq(itemTeams.teamId, W)));
    const state = await taskState(task.id);
    await expectError(await answerNo(), 409, 'ACCESS_CHANGED');
    expect(await taskState(task.id)).toEqual(state);
  });

  it('R5 a replayed No after success is ACCESS_CHANGED', async () => {
    expect((await answerNo()).status).toBe(200);
    await expectError(await answerNo(), 409, 'ACCESS_CHANGED');
  });

  it('R6 a project level change invalidates the decision', async () => {
    await db
      .update(projectTeams)
      .set({ level: 'write' })
      .where(and(eq(projectTeams.projectId, projectId), eq(projectTeams.teamId, R)));
    await expectError(await answerNo(), 409, 'ACCESS_CHANGED');
  });

  it('R7 a token is bound to its task, actor, target and operation', async () => {
    const other = await created();
    await gate(await patch(other.id, { assigneeId: target.id }));
    await expectError(
      await patch(other.id, { assigneeId: target.id, ...yesNo('read-only', precondition) }),
      409,
      'ACCESS_CHANGED',
    );
    const shared = await created({ assigneeId: writer2.id });
    const mine = (await gate(await patch(shared.id, { assigneeId: target.id }))).precondition;
    await expectError(
      await patch(shared.id, { assigneeId: target.id, ...yesNo('read-only', mine) }, writer2),
      409,
      'ACCESS_CHANGED',
    );
    await gate(await patch(task.id, { assigneeId: target2.id }));
    await expectError(
      await patch(task.id, { assigneeId: target2.id, ...yesNo('read-only', precondition) }),
      409,
      'ACCESS_CHANGED',
    );
    await expectError(
      await create({ assigneeId: target.id, ...yesNo('read-only', precondition) }),
      409,
      'ACCESS_CHANGED',
    );
  });

  it('R8 a team leaving the project invalidates the decision or the selection', async () => {
    const X = await seedTeam([]);
    await db.insert(projectTeams).values({ projectId, teamId: X, level: 'read' });
    const other = await created();
    const teams = [
      { teamId: X, level: 'read' },
      { teamId: R, level: 'read' },
    ];
    const token = (await gate(await patch(other.id, { assigneeId: target.id, teams })))
      .precondition;
    const plain = (await gate(await patch(task.id, { assigneeId: target2.id }))).precondition;
    await db.delete(itemTeams).where(eq(itemTeams.teamId, X));
    await db.delete(projectTeams).where(eq(projectTeams.teamId, X));
    await expectError(
      await patch(other.id, { assigneeId: target.id, teams, ...yesNo('read-only', token) }),
      400,
      'INVALID_REFERENCE',
    );
    await expectError(
      await patch(task.id, { assigneeId: target2.id, ...yesNo('read-only', plain) }),
      409,
      'ACCESS_CHANGED',
    );
  });

  it('R17 a teams-only Yes that restores the saved grant can be replayed (no exactly-once)', async () => {
    const editable = await editableForTarget();
    const saved = await rowsOf(editable.id);
    const teams = [
      { teamId: W, level: 'write' },
      { teamId: W2, level: 'write' },
      { teamId: R, level: 'read' },
    ];
    const details = await gate(await patch(editable.id, { teams }));
    const answer = { teams, ...yesNo('make-editable', details.precondition) };
    const audits = await teamAudits(editable.id);
    expect((await patch(editable.id, answer)).status).toBe(200);
    expect(await rowsOf(editable.id)).toEqual(saved);
    // Unchanged state, unchanged token: the replay succeeds, repeats the audit, adds no access.
    expect((await patch(editable.id, answer)).status).toBe(200);
    expect(await rowsOf(editable.id)).toEqual(saved);
    expect(await teamAudits(editable.id)).toBe(audits + 2);
  });
});

describe('locks and races (two connections)', () => {
  let task: Task;
  let precondition: string;
  beforeEach(async () => {
    task = await created();
    precondition = (await gate(await patch(task.id, { assigneeId: target.id }))).precondition;
  });

  it('R9 a membership removal holding the team row delays Yes, which then refuses', async () => {
    const holder = await openTransaction();
    await holder.sql`select id from teams where id = ${R} for update`;
    const answer = patch(task.id, {
      assigneeId: target.id,
      ...yesNo('make-editable', precondition),
    });
    await waitForWaiters(1, 'row', holder);
    await holder.sql`delete from team_members where team_id = ${R} and user_id = ${target.id}`;
    await holder.commit();
    const response = await answer;
    expect(response.status).toBe(409);
    expect(['ACCESS_CHANGED', 'ASSIGNEE_CANNOT_READ']).toContain(
      apiErrorSchema.parse(await response.json()).error.code,
    );
    expect((await taskState(task.id)).row!.assignee_id).toBeNull();
  });

  it('R10 disabling the target while it is locked delays the answer, which then refuses', async () => {
    const holder = await openTransaction();
    await holder.sql`select id from users where id = ${target.id} for update`;
    const answer = patch(task.id, { assigneeId: target.id, ...yesNo('read-only', precondition) });
    await waitForWaiters(1, 'row', holder);
    await holder.sql`update users set status = 'disabled' where id = ${target.id}`;
    await holder.commit();
    const response = await answer;
    expect(response.status).toBe(409);
    expect(['ACCESS_CHANGED', 'ASSIGNEE_CANNOT_READ']).toContain(
      apiErrorSchema.parse(await response.json()).error.code,
    );
    expect((await taskState(task.id)).row!.assignee_id).toBeNull();
  });

  it('R11 a project grant change blocks a reassignment without teams, which then refuses', async () => {
    const holder = await openTransaction();
    await holder.sql`select id from projects where id = ${projectId} for update`;
    const answer = patch(task.id, { assigneeId: target.id, ...yesNo('read-only', precondition) });
    await waitForWaiters(1, 'row', holder);
    await holder.sql`update project_teams set level = 'write' where project_id = ${projectId} and team_id = ${R}`;
    await holder.commit();
    await expectError(await answer, 409, 'ACCESS_CHANGED');
    expect((await taskState(task.id)).row!.assignee_id).toBeNull();
  });

  it('R12 membership and user writers wait for an evaluated save to commit', async () => {
    // Pausing the save after L2-L4: its audit insert needs KEY SHARE on the actor row.
    const pause = await openTransaction();
    await pause.sql`select id from users where id = ${writer.id} for update`;
    const answer = patch(task.id, {
      assigneeId: target.id,
      ...yesNo('make-editable', precondition),
    });
    await waitForWaiters(1, 'row', pause);
    const admin = await createActor({ isAdmin: true });
    let removed = false;
    let disabled = false;
    const removal = replaceTeamMembers(admin.me, R, [target2.id]).then(() => (removed = true));
    const disabling = updateUser(admin.id, target.id, { disabled: true }).then(
      () => (disabled = true),
    );
    // The save waits for the pause; both writers wait for the save.
    await waitForBlocked(3);
    expect(removed).toBe(false);
    expect(disabled).toBe(false);
    await pause.commit();
    expect((await answer).status).toBe(200);
    await removal;
    await disabling;
    // Yes committed with the state it checked; the later writers then applied theirs.
    expect(await rowsOf(task.id)).toEqual(
      sortRows([W, W2, R].map((teamId) => ({ teamId, level: 'write' }))),
    );
    expect(await level(target, task.id)).toBe('none');
  });

  it('R13 the final write assertion refuses and rolls back when Yes did not give write', async () => {
    const sql = getSql();
    const fn = `test_downgrade_${randomUUID().replaceAll('-', '')}`;
    await sql.unsafe(`create function ${fn}() returns trigger language plpgsql as $$
      begin update item_teams set level = 'read' where resource_id = new.resource_id and level = 'write';
      return null; end $$`);
    await sql.unsafe(`create trigger ${fn} after insert on item_teams for each row
      when (new.resource_id = '${task.id}') execute function ${fn}()`);
    try {
      const state = await taskState(task.id);
      // The probe's own inserts are downgraded too, so target stays read and the gate holds.
      const token = (await gate(await patch(task.id, { assigneeId: target.id }))).precondition;
      await expectError(
        await patch(task.id, { assigneeId: target.id, ...yesNo('make-editable', token) }),
        409,
        'ACCESS_CHANGED',
      );
      expect(await taskState(task.id)).toEqual(state);
    } finally {
      await sql.unsafe(`drop trigger ${fn} on item_teams`);
      await sql.unsafe(`drop function ${fn}()`);
    }
  });

  it('R14 a deadlock is retried with a fresh copy of the original request', async () => {
    const parent = await created();
    const moved = await created();
    const child = await created({ parentId: parent.id });
    // Evaluated (new assignee) but not gated: the creator writes.
    const input = { parentId: parent.id, assigneeId: writer.id };
    const original = structuredClone(input);
    const holder = await openTransaction();
    await holder.sql`select id from projects where id = ${projectId} for update`;
    const saving = updateTask(writer.me, child.id, input);
    await waitForWaiters(1, 'row', holder);
    // Closes the cycle: the save holds the task row and waits for the project. PostgreSQL aborts
    // the save (the first waiter); its retry then sees this new saved parent.
    await holder.sql`update tasks set parent_id = ${moved.id} where id = ${child.id}`;
    await holder.commit();
    const saved = await saving;
    expect(input).toEqual(original);
    // The retry re-applied the original parent instead of the one it normalized away.
    expect(saved.parent?.id).toBe(parent.id);
    expect(saved.assignee?.id).toBe(writer.id);
  });
});

/**
 * Test-only trigger raising 40P01 on `tasks` rows matching `when`; a sequence (not rolled back with
 * the attempt) counts the hits. With `once`, only the first hit raises.
 */
async function forcedDeadlock(event: 'insert' | 'update', when: string, once = false) {
  const sql = getSql();
  const name = `test_deadlock_${randomUUID().replaceAll('-', '')}`;
  await sql.unsafe(`create sequence ${name}_seq`);
  await sql.unsafe(`create function ${name}() returns trigger language plpgsql as $$
    declare hit bigint := nextval('${name}_seq');
    begin
      if hit = 1 or not ${once} then
        raise exception 'forced deadlock' using errcode = '40P01';
      end if;
      return new;
    end $$`);
  await sql.unsafe(
    `create trigger ${name} before ${event} on tasks for each row when (${when}) execute function ${name}()`,
  );
  return {
    hits: async () =>
      Number((await sql.unsafe(`select last_value from ${name}_seq`))[0]!.last_value),
    drop: async () => {
      await sql.unsafe(`drop trigger ${name} on tasks`);
      await sql.unsafe(`drop function ${name}()`);
      await sql.unsafe(`drop sequence ${name}_seq`);
    },
  };
}

describe('retry on the non-topology write path', () => {
  it('R18 a real deadlock on an evaluated update without topology is retried, never 500', async () => {
    const task = await created();
    // Evaluated (new assignee) but not gated, and no parent change: the non-topology path.
    const input = { assigneeId: writer.id, title: 'Renamed' };
    const original = structuredClone(input);
    const holder = await openTransaction();
    await holder.sql`select id from projects where id = ${projectId} for update`;
    const saving = updateTask(writer.me, task.id, input);
    await waitForWaiters(1, 'row', holder);
    // The save holds the task row and waits for the project: this closes the cycle.
    await holder.sql`update tasks set description = 'holder' where id = ${task.id}`;
    await holder.commit();
    const saved = await saving;
    expect(input).toEqual(original);
    expect(saved.title).toBe('Renamed');
    expect(saved.assignee?.id).toBe(writer.id);
    expect(saved.description).toBe('holder');
  });

  it('R19 a create retried after 40P01 reapplies the original decision and saves once', async () => {
    const details = await gate(await create({ title: 'Retried create', assigneeId: target.id }));
    const deadlock = await forcedDeadlock('insert', `new.title = 'Retried create'`, true);
    try {
      const before = await counts();
      const request = {
        title: 'Retried create',
        assigneeId: target.id,
        ...yesNo('make-editable', details.precondition),
      };
      const original = structuredClone(request);
      const saved = await createTask(writer.me, projectId, request);
      expect(request).toEqual(original);
      expect(await deadlock.hits()).toBe(2);
      // The decision survived the failed attempt: the assignee's team writes.
      expect(await rowsOf(saved.id)).toEqual(
        sortRows([W, W2, R].map((teamId) => ({ teamId, level: 'write' }))),
      );
      expect(await teamAudits(saved.id)).toBe(1);
      expect((await counts())!.tasks).toBe(before!.tasks + 1);
    } finally {
      await deadlock.drop();
    }
  });

  it('R20 a persistent 40P01 on an update gives 409 CONFLICT after exactly 3 attempts, nothing saved', async () => {
    const task = await created();
    const deadlock = await forcedDeadlock('update', `new.id = '${task.id}'`);
    try {
      const before = await counts();
      const state = await taskState(task.id);
      await expectError(
        // Evaluated but not gated (the creator writes): only the forced deadlock refuses it.
        await patch(task.id, { assigneeId: writer.id, title: 'Never saved' }),
        409,
        'CONFLICT',
      );
      expect(await deadlock.hits()).toBe(3);
      expect(await counts()).toEqual(before);
      expect(await taskState(task.id)).toEqual(state);
    } finally {
      await deadlock.drop();
    }
  });

  it('R21 a persistent 40P01 on a create gives 409 CONFLICT after exactly 3 attempts, no side effect', async () => {
    const details = await gate(await create({ title: 'Never created', assigneeId: target.id }));
    const deadlock = await forcedDeadlock('insert', `new.title = 'Never created'`);
    try {
      const before = await counts();
      await expectError(
        await create({
          title: 'Never created',
          assigneeId: target.id,
          description: `ping <@${writer2.id}>`,
          ...yesNo('make-editable', details.precondition),
        }),
        409,
        'CONFLICT',
      );
      expect(await deadlock.hits()).toBe(3);
      // No task, grant, subscriber, notification, push delivery or audit row.
      expect(await counts()).toEqual(before);
    } finally {
      await deadlock.drop();
    }
  });
});

describe('probe parity and pure helpers', () => {
  it('R15 the probe level equals canItem after a real save, for every case', async () => {
    const task = await created();
    const owned = (await getSql()`select id from teams where owner_id = ${target.id}`)[0]!;
    await db.insert(projectTeams).values({ projectId, teamId: owned.id, level: 'write' });
    const disabled = await createActor({ status: 'disabled' });
    await db.insert(teamMembers).values({ teamId: R, userId: disabled.id });
    const cases: Acl[] = [
      { override: false, rows: [] },
      { override: true, rows: [] },
      { override: true, rows: [{ teamId: R, level: 'read' }] },
      { override: true, rows: [{ teamId: R, level: 'write' }] },
      { override: true, rows: [{ teamId: W, level: 'write' }] },
      { override: true, rows: [{ teamId: owned.id, level: 'write' }] },
    ];
    for (const acl of cases)
      for (const who of [writer, writer2, target, target2, disabled]) {
        const probed = await db.transaction((tx) => probeLevel(tx, task.id, who.me, acl));
        await db.update(tasks).set({ teamOverride: acl.override }).where(eq(tasks.id, task.id));
        await db.delete(itemTeams).where(eq(itemTeams.resourceId, task.id));
        if (acl.rows.length)
          await db.insert(itemTeams).values(
            acl.rows.map((row) => ({
              ...row,
              resourceType: 'task' as const,
              resourceId: task.id,
            })),
          );
        const real = (await canItem(who.me, 'task', task.id, 'write'))
          ? 'write'
          : (await canItem(who.me, 'task', task.id, 'read'))
            ? 'read'
            : 'none';
        expect({ acl, who: who.id, level: probed }).toEqual({ acl, who: who.id, level: real });
      }
  });

  it('R15b the probe leaves no trace', async () => {
    const task = await created();
    const state = await taskState(task.id);
    await db.transaction((tx) => probeLevel(tx, task.id, target.me, { override: false, rows: [] }));
    expect(await taskState(task.id)).toEqual(state);
  });

  it('R16 eligibility reasons', () => {
    expect(eligibility([], false)).toEqual({
      canMakeEditable: false,
      reason: 'NO_ASSOCIATED_TEAMS',
    });
    expect(eligibility([randomUUID()], false)).toEqual({
      canMakeEditable: false,
      reason: 'ASSIGNEE_NOT_IN_ASSOCIATED_TEAMS',
    });
    expect(eligibility([randomUUID()], true)).toEqual({ canMakeEditable: true });
  });

  it('R16b the token covers every component and never a membership list', () => {
    const base: TokenState = {
      op: 'update',
      projectId: randomUUID(),
      taskId: randomUUID(),
      actorId: randomUUID(),
      targetId: randomUUID(),
      saved: { override: true, rows: [{ teamId: 'a', level: 'read' }], assigneeId: null },
      pending: { override: true, rows: [{ teamId: 'a', level: 'read' }] },
      projectTeams: [{ teamId: 'a', level: 'read', private: false }],
      editable: true,
    };
    const token = accessToken(base);
    expect(token).toMatch(PRECONDITION);
    const variants: Partial<TokenState>[] = [
      { op: 'create' },
      { projectId: randomUUID() },
      { taskId: null },
      { actorId: randomUUID() },
      { targetId: randomUUID() },
      { saved: { ...base.saved!, override: false } },
      { saved: { ...base.saved!, rows: [{ teamId: 'a', level: 'write' }] } },
      { saved: { ...base.saved!, assigneeId: randomUUID() } },
      { pending: { override: false, rows: [] } },
      { projectTeams: [{ teamId: 'a', level: 'write', private: false }] },
      { editable: false },
    ];
    for (const variant of variants) expect(accessToken({ ...base, ...variant })).not.toBe(token);
    expect(ApiError).toBeDefined();
  });
});

describe('consequences of explicit creation defaults (ACK-1..4)', () => {
  it('A1 a team added to the project later cannot read the new task', async () => {
    const task = await created();
    const late = await createActor();
    await db
      .insert(projectTeams)
      .values({ projectId, teamId: await seedTeam([late]), level: 'write' });
    expect(await level(late, task.id)).toBe('none');
  });

  it('A2 a moved task inherits the destination project', async () => {
    const task = await created();
    const [destination] = await db.insert(projects).values({ name: 'Destination' }).returning();
    await db.insert(projectTeams).values({ projectId: destination!.id, teamId: W, level: 'write' });
    const response = await request(`/tasks/${task.id}/move`, writer, 'POST', {
      projectId: destination!.id,
    });
    expect(response.status).toBe(200);
    expect(taskSchema.parse(await response.json()).teamOverride).toBe(false);
  });

  it('A3 a read-team member cannot do task-write operations', async () => {
    const task = await created();
    await expectError(await patch(task.id, { status: 'doing' }, writer2), 403, 'FORBIDDEN');
    await expectError(
      await request(`/tasks/${task.id}/subscribers/${target.id}`, writer2, 'PUT'),
      403,
      'FORBIDDEN',
    );
    const [note] = await db
      .insert(notes)
      .values({ projectId: null, taskId: task.id, createdBy: writer.id, body: 'Note' })
      .returning();
    await expectError(
      await request(`/notes/${note!.id}`, writer2, 'PATCH', { body: 'Edited' }),
      403,
      'FORBIDDEN',
    );
    const [asset] = await db
      .insert(assets)
      .values({
        kind: 'link',
        status: 'ready',
        name: 'Link',
        url: 'https://example.invalid/x',
        uploadedBy: writer.id,
      })
      .returning();
    const [link] = await db
      .insert(projectAssets)
      .values({ projectId: null, taskId: task.id, assetId: asset!.id, createdBy: writer.id })
      .returning();
    await expectError(
      await request(`/project-assets/${link!.id}`, writer2, 'DELETE'),
      403,
      'FORBIDDEN',
    );
  });

  it('A4 completing a parent with a read-default subtask the editor cannot write is forbidden', async () => {
    const parent = await created({}, writer2);
    await created({ parentId: parent.id });
    await expectError(
      await patch(parent.id, { status: 'done', completeSubtasks: true }, writer2),
      403,
      'SUBTASKS_FORBIDDEN',
    );
  });
});
