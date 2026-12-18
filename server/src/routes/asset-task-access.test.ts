import { randomBytes, randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/files', async (original) => ({
  ...(await original<typeof import('../lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), put: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
import {
  apiErrorSchema,
  projectAssetsV2Schema,
  projectAssetV2Schema,
  taskDeletionPreviewSchema,
  taskSchema,
  type Me,
} from 'shared';
import { createApp } from '../app';
import { canItem } from '../authz';
import { getDb, getSql, one } from '../db/client';
import {
  apiTokens,
  itemTeams,
  projectAssets,
  projects,
  projectTeams,
  tasks,
  users,
} from '../db/schema';
import { fileStore } from '../lib/files';
import { hashToken } from '../lib/session';
import { meDto } from '../services/users';
import { assertEmptyDb, resetDb } from '../test/db';
import { CONTRACT, snapshot } from '../test/assets';
import { apiRequest, createActor, expectError } from '../test/http';
import { seedTeam } from '../test/project-access';

// Cross-feature: tasks created through the API carry the task-access creation defaults (explicit
// override; private teams write, normal teams read unless the task is assigned to someone else
// who writes the project). The asset contract must hold on exactly those tasks: detach keeps the
// effective access (contract 3.3, row ¬L.ov ∧ T.ov), capabilities follow task write, and lifecycle
// operations by a read-default team member write nothing.
const db = getDb();
const app = createApp();
type Caller = { id: string; me: Me; headers: Record<string, string> };
const call = (path: string, who: Caller, method = 'GET', data?: unknown, contract = true) =>
  apiRequest(app, path, {
    method,
    data,
    headers: { ...who.headers, ...(contract ? CONTRACT : {}) },
  });

async function person() {
  const actor = await createActor();
  return { id: actor.id, me: actor.me, headers: { Cookie: actor.cookie } };
}
/** A service identity authenticates only with an admin-issued token. */
async function service() {
  const id = randomUUID();
  const user = one(
    await db
      .insert(users)
      .values({
        id,
        identityKind: 'service',
        status: 'active',
        email: `service-${id}@agents.invalid`,
      })
      .returning(),
  );
  const raw = `pmg_${randomBytes(32).toString('base64url')}`;
  await db.insert(apiTokens).values({
    userId: user.id,
    name: 'agent',
    prefix: raw.slice(0, 12),
    tokenHash: hashToken(raw),
    scope: 'write',
    expiresAt: new Date(Date.now() + 3600_000),
  });
  return { id: user.id, me: meDto(user), headers: { Authorization: `Bearer ${raw}` } };
}

let creator: Caller; // team C (project write) and its own private team (write)
let agent: Caller; // service identity, team S (project write)
let member: Caller; // team M (project write): read-only on new tasks by default
let assignee: Caller; // team A (project write)
let reader: Caller; // team R (project read)
let outsider: Caller;
let projectId: string;
let destinationId: string;

beforeAll(assertEmptyDb);
beforeEach(async () => {
  vi.stubEnv('APP_URL', 'http://localhost:5174');
  [creator, agent, member, assignee, reader, outsider] = [
    await person(),
    await service(),
    await person(),
    await person(),
    await person(),
    await person(),
  ];
  const [C, S, M, A, R] = [
    await seedTeam([creator]),
    await seedTeam([agent]),
    await seedTeam([member]),
    await seedTeam([assignee]),
    await seedTeam([reader]),
  ];
  const [privateTeam] = await getSql()`select id from teams where owner_id = ${creator.id}`;
  [projectId, destinationId] = [
    one(await db.insert(projects).values({ name: 'Source' }).returning()).id,
    one(await db.insert(projects).values({ name: 'Destination' }).returning()).id,
  ];
  await db.insert(projectTeams).values([
    { projectId, teamId: C, level: 'write' },
    { projectId, teamId: privateTeam!.id as string, level: 'write' },
    { projectId, teamId: S, level: 'write' },
    { projectId, teamId: M, level: 'write' },
    { projectId, teamId: A, level: 'write' },
    { projectId, teamId: R, level: 'read' },
    { projectId: destinationId, teamId: C, level: 'write' },
    { projectId: destinationId, teamId: M, level: 'write' },
  ]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.mocked(fileStore.del).mockClear();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

/** Sends a task write; a read-only assignee question is answered "keep read-only". */
async function answered(path: string, who: Caller, method: string, body: Record<string, unknown>) {
  const response = await call(path, who, method, body);
  if (response.status !== 409) return response;
  const { error } = apiErrorSchema.parse(await response.json());
  expect(error.code).toBe('ASSIGNEE_READ_ONLY');
  return call(path, who, method, {
    ...body,
    assigneeAccess: 'read-only',
    accessPrecondition: error.assigneeAccess!.precondition,
  });
}
async function createTask(who: Caller, data: Record<string, unknown> = {}) {
  const response = await answered(`/projects/${projectId}/tasks`, who, 'POST', {
    title: 'Cross-feature task',
    ...data,
  });
  expect(response.status).toBe(201);
  return taskSchema.parse(await response.json());
}
async function createLink(who: Caller, taskId: string) {
  const response = await call(`/projects/${projectId}/assets`, who, 'POST', {
    kind: 'link',
    name: 'Spec',
    url: 'https://example.com/spec',
    taskId,
  });
  expect(response.status).toBe(201);
  return projectAssetV2Schema.parse(await response.json());
}
const grantsOf = async (resourceType: 'task' | 'asset_link', id: string) =>
  (
    await db
      .select({ teamId: itemTeams.teamId, level: itemTeams.level })
      .from(itemTeams)
      .where(and(eq(itemTeams.resourceType, resourceType), eq(itemTeams.resourceId, id)))
      .orderBy(asc(itemTeams.teamId))
  ).map(({ teamId, level }) => `${teamId}:${level}`);
const everyone = () => ({ creator, agent, member, assignee, reader, outsider });
async function linkAccess(linkId: string) {
  const out: Record<string, [boolean, boolean]> = {};
  for (const [name, who] of Object.entries(everyone()))
    out[name] = [
      await canItem(who.me, 'asset_link', linkId, 'read'),
      await canItem(who.me, 'asset_link', linkId, 'write'),
    ];
  return out;
}
/** The member's view of the link, with the opt-in capabilities. */
async function memberRow(linkId: string) {
  const response = await call(`/projects/${projectId}/assets`, member);
  expect(response.status).toBe(200);
  return projectAssetsV2Schema.parse(await response.json()).items.find((row) => row.id === linkId);
}

const variants = [
  { name: 'unassigned, person creator', who: () => creator, data: () => ({}) },
  { name: 'self-assigned', who: () => creator, data: () => ({ assigneeId: creator.id }) },
  {
    name: 'assigned to another project writer',
    who: () => creator,
    data: () => ({ assigneeId: assignee.id }),
  },
  {
    name: 'assigned to a project reader (kept read-only)',
    who: () => creator,
    data: () => ({ assigneeId: reader.id }),
  },
  { name: 'unassigned, service-identity creator', who: () => agent, data: () => ({}) },
];

describe('detach on API-created tasks keeps the exact effective access', () => {
  for (const variant of variants)
    it(variant.name, async () => {
      const who = variant.who();
      const task = await createTask(who, variant.data());
      expect(task.teamOverride).toBe(true);
      const taskGrants = await grantsOf('task', task.id);
      expect(taskGrants.length).toBeGreaterThan(0);
      const link = await createLink(who, task.id);
      expect(link.taskOwned).toBe(true);
      const before = await linkAccess(link.id);

      // Capabilities are hints that follow the server rules for the member's actual access.
      const memberWritesTask = await canItem(member.me, 'task', task.id, 'write');
      // Normal write teams write only a task assigned to someone other than its creator.
      expect(memberWritesTask).toBe(variant.name.startsWith('assigned to'));
      const row = await memberRow(link.id);
      expect(row).toMatchObject({
        canDetach: memberWritesTask,
        canMove: false,
        asset: { canRename: before.member![1] },
      });
      if (!memberWritesTask) {
        const unchanged = await snapshot();
        await expectError(
          await call(`/project-assets/${link.id}`, member, 'DELETE'),
          403,
          'FORBIDDEN',
        );
        expect(await snapshot()).toBe(unchanged);
      }

      expect((await call(`/project-assets/${link.id}`, who, 'DELETE')).status).toBe(204);
      const [stored] = await db.select().from(projectAssets).where(eq(projectAssets.id, link.id));
      expect(stored).toMatchObject({
        projectId,
        taskId: null,
        teamOverride: true,
        inheritedCreatorId: who.id,
      });
      expect(await grantsOf('asset_link', link.id)).toEqual(taskGrants);
      expect(await linkAccess(link.id)).toEqual(before);
      expect(fileStore.del).not.toHaveBeenCalled();

      // The former task's own override no longer affects the detached asset.
      const reset = await answered(`/tasks/${task.id}`, who, 'PATCH', { teams: null });
      expect(reset.status).toBe(200);
      expect(await linkAccess(link.id)).toEqual(before);
    });
});

describe('lifecycle operations on an API-created task', () => {
  it('a read-default team member can neither delete nor move it; the creator can', async () => {
    const task = await createTask(creator);
    const link = await createLink(creator, task.id);
    expect(await canItem(member.me, 'task', task.id, 'read')).toBe(true);
    expect(await canItem(member.me, 'task', task.id, 'write')).toBe(false);
    const preview = taskDeletionPreviewSchema.parse(
      await (await call(`/tasks/${task.id}/deletion-preview`, creator)).json(),
    );
    expect(preview.assets.map(({ id }) => id)).toEqual([link.asset.id]);
    const move = await call(`/tasks/${task.id}/move-preview?projectId=${destinationId}`, creator);
    const { fingerprint: moveFingerprint } = taskDeletionPreviewSchema.parse(await move.json());

    const unchanged = await snapshot();
    for (const response of [
      await call(`/tasks/${task.id}/deletion-preview`, member),
      await call(`/tasks/${task.id}/move-preview?projectId=${destinationId}`, member),
      await call(`/tasks/${task.id}`, member, 'DELETE', {
        assets: 'leave',
        fingerprint: preview.fingerprint,
      }),
      await call(`/tasks/${task.id}`, member, 'DELETE', {
        assets: 'delete',
        fingerprint: preview.fingerprint,
      }),
      await call(`/tasks/${task.id}/move`, member, 'POST', {
        projectId: destinationId,
        fingerprint: moveFingerprint,
      }),
    ])
      await expectError(response, 403, 'FORBIDDEN');
    expect(await snapshot()).toBe(unchanged);
    expect(fileStore.del).not.toHaveBeenCalled();

    // The creator's confirmed move resets the task and its link to inherited (contract 3.4).
    const moved = await call(`/tasks/${task.id}/move`, creator, 'POST', {
      projectId: destinationId,
      fingerprint: moveFingerprint,
    });
    expect(moved.status).toBe(200);
    expect(await db.select().from(tasks).where(eq(tasks.id, task.id))).toMatchObject([
      { projectId: destinationId, teamOverride: false },
    ]);
    expect(await grantsOf('task', task.id)).toEqual([]);
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)),
    ).toMatchObject([
      { taskId: task.id, projectId: null, teamOverride: false, inheritedCreatorId: null },
    ]);
    expect(await grantsOf('asset_link', link.id)).toEqual([]);
    // Inherited from the destination, where the member writes.
    expect(await canItem(member.me, 'task', task.id, 'write')).toBe(true);
    expect(await canItem(reader.me, 'task', task.id, 'read')).toBe(false);

    const left = taskDeletionPreviewSchema.parse(
      await (await call(`/tasks/${task.id}/deletion-preview`, creator)).json(),
    );
    const deleted = await call(`/tasks/${task.id}`, creator, 'DELETE', {
      assets: 'leave',
      fingerprint: left.fingerprint,
    });
    expect(deleted.status).toBe(204);
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)),
    ).toMatchObject([{ taskId: null, projectId: destinationId }]);
    expect(fileStore.del).not.toHaveBeenCalled();
  });
});

describe('combined error contract', () => {
  it('the assignee question and the asset refusals pass through errorResponse unchanged', async () => {
    const task = await createTask(creator);
    await createLink(creator, task.id);
    const projectLink = await call(`/projects/${projectId}/assets`, creator, 'POST', {
      kind: 'link',
      name: 'Board',
      url: 'https://example.com/board',
    });
    const { id: projectLinkId } = projectAssetV2Schema.parse(await projectLink.json());
    const unchanged = await snapshot();

    // The read-only-assignee question keeps its code and details, with or without the opt-in.
    for (const contract of [true, false]) {
      const response = await call(
        `/tasks/${task.id}`,
        creator,
        'PATCH',
        { assigneeId: reader.id },
        contract,
      );
      const body = apiErrorSchema.parse(await expectError(response, 409, 'ASSIGNEE_READ_ONLY'));
      expect(body.error.assigneeAccess?.precondition).toMatch(/^v1:[0-9a-f]{64}$/);
    }
    // Asset refusals: the specific code only for opted-in clients, `CONFLICT` otherwise.
    for (const [contract, code] of [
      [true, 'ASSETS_CONFIRMATION_REQUIRED'],
      [false, 'CONFLICT'],
    ] as const)
      await expectError(
        await call(
          `/tasks/${task.id}/move`,
          creator,
          'POST',
          { projectId: destinationId },
          contract,
        ),
        409,
        code,
      );
    for (const [contract, code] of [
      [true, 'ASSET_UNLINK_RETIRED'],
      [false, 'CONFLICT'],
    ] as const)
      await expectError(
        await call(`/project-assets/${projectLinkId}`, creator, 'DELETE', undefined, contract),
        409,
        code,
      );
    expect(await snapshot()).toBe(unchanged);
  });
});
