import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/files', async (original) => ({
  ...(await original<typeof import('../lib/files')>()),
  fileStore: { head: vi.fn(), get: vi.fn(), put: vi.fn(), del: vi.fn(), signGet: vi.fn() },
}));
import { createApp } from '../app';
import { canItem } from '../authz';
import { getDb, getSql } from '../db/client';
import { assets, auditLog, itemTeams, projectAssets, projects, tasks, users } from '../db/schema';
import { meDto } from '../services/users';
import { fileStore } from '../lib/files';
import { assertEmptyDb, resetDb } from '../test/db';
import {
  CONTRACT,
  insertAsset,
  insertLink,
  insertProject,
  insertTask,
  snapshot,
} from '../test/assets';
import { apiRequest, createActor, expectError } from '../test/http';
import { seedProjectAccess, seedTeam } from '../test/project-access';

const db = getDb();
const app = createApp();
type Actor = Awaited<ReturnType<typeof createActor>>;
const call = (path: string, who: Actor, method = 'GET', data?: unknown, headers = {}) =>
  apiRequest(app, path, { method, token: who.token, data, headers });
const row = async <T extends { id: unknown }>(query: Promise<T[]>) => (await query)[0]!;

beforeAll(async () => {
  await assertEmptyDb();
});
afterEach(async () => {
  vi.clearAllMocks();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

type Kind = 'person' | 'service';
/** A service identity cannot own a session: it only ever appears as a creator. */
const service = async () => {
  const id = randomUUID();
  const [user] = await db
    .insert(users)
    .values({
      id,
      identityKind: 'service',
      status: 'active',
      email: `service-${id}@agents.invalid`,
    })
    .returning();
  return { ...user!, token: '', cookie: '', me: meDto(user!) } as Actor;
};

/** One project, one task and one task-owned link, with a user for every access class. */
async function world(taskCreatorKind: Kind = 'person') {
  const project = await insertProject();
  const people = {
    linkCreator: await createActor(),
    taskCreator: taskCreatorKind === 'service' ? await service() : await createActor(),
    teamReader: await createActor(),
    teamWriter: await createActor(),
    projectReader: await createActor(),
    projectWriter: await createActor(),
    outsider: await createActor(),
    disabled: await createActor({ status: 'disabled' }),
    admin: await createActor({ isAdmin: true }),
  };
  await seedProjectAccess(project.id, [
    people.linkCreator,
    people.taskCreator,
    { ...people.teamReader, level: 'read' },
    { ...people.teamWriter, level: 'read' },
    { ...people.projectReader, level: 'read' },
    people.projectWriter,
    people.disabled,
  ]);
  return { project, people };
}
type World = Awaited<ReturnType<typeof world>>;

async function taskWithLink(
  w: World,
  state: 'link-override' | 'inherit' | 'task-override',
  fields: { owner?: boolean } = {},
) {
  const task = await insertTask(w.project.id, w.people.taskCreator.id, {
    teamOverride: state === 'task-override',
  });
  const asset = await insertAsset(w.people.linkCreator.id, {
    projectId: fields.owner === false ? null : w.project.id,
  });
  const link = await insertLink({
    taskId: task.id,
    assetId: asset.id,
    createdBy: w.people.linkCreator.id,
    tags: ['keep', 'me'],
    teamOverride: state === 'link-override',
  });
  const readTeam = await seedTeam([w.people.teamReader]);
  const writeTeam = await seedTeam([w.people.teamWriter]);
  const grant = (resourceType: 'asset_link' | 'task', resourceId: string) =>
    db.insert(itemTeams).values([
      { resourceType, resourceId, teamId: readTeam, level: 'read' },
      { resourceType, resourceId, teamId: writeTeam, level: 'write' },
    ]);
  if (state === 'link-override') await grant('asset_link', link.id);
  if (state === 'task-override') {
    await grant('task', task.id);
    // The detaching user needs write on the task itself.
    await db.insert(itemTeams).values({
      resourceType: 'task',
      resourceId: task.id,
      teamId: await seedTeam([w.people.linkCreator]),
      level: 'write',
    });
  }
  return { task, asset, link };
}
async function matrix(w: World, linkId: string) {
  const out: Record<string, boolean[]> = {};
  for (const [name, who] of Object.entries(w.people))
    out[name] = [
      await canItem(who.me, 'asset_link', linkId, 'read'),
      await canItem(who.me, 'asset_link', linkId, 'write'),
    ];
  return out;
}
const detach = (linkId: string, who: Actor, headers = {}) =>
  call(`/project-assets/${linkId}`, who, 'DELETE', undefined, headers);

describe('Remove from task keeps the exact effective access', () => {
  for (const kind of ['person', 'service'] as const)
    for (const state of ['link-override', 'inherit', 'task-override'] as const)
      it(`${state}, task created by a ${kind} identity`, async () => {
        const w = await world(kind);
        const { task, asset, link } = await taskWithLink(w, state);
        const before = await matrix(w, link.id);
        // The matrix must tell the classes apart, or equality would prove nothing.
        const flat = Object.values(before).flat();
        expect(flat).toContain(true);
        expect(flat).toContain(false);
        expect(before.taskCreator).toEqual(
          state === 'link-override' ? [false, false] : [true, true],
        );
        expect(before.outsider).toEqual([false, false]);
        expect(before.disabled).toEqual([false, false]);

        expect((await detach(link.id, w.people.linkCreator)).status).toBe(204);

        const after = await row(
          db.select().from(projectAssets).where(eq(projectAssets.id, link.id)),
        );
        expect(after).toMatchObject({
          id: link.id,
          assetId: asset.id,
          createdBy: link.createdBy,
          tags: ['keep', 'me'],
          projectId: w.project.id,
          taskId: null,
          inheritedCreatorId: state === 'link-override' ? null : task.createdBy,
          teamOverride: state !== 'inherit',
        });
        expect(after.createdAt).toEqual(link.createdAt);
        expect(await matrix(w, link.id)).toEqual(before);
        // The former task no longer matters: edit its teams, then delete it.
        await db
          .update(tasks)
          .set({ teamOverride: state !== 'task-override' })
          .where(eq(tasks.id, task.id));
        await db
          .delete(itemTeams)
          .where(and(eq(itemTeams.resourceType, 'task'), eq(itemTeams.resourceId, task.id)));
        expect(await matrix(w, link.id)).toEqual(before);
        await db.delete(tasks).where(eq(tasks.id, task.id));
        expect(await matrix(w, link.id)).toEqual(before);
        expect(await db.select().from(assets).where(eq(assets.id, asset.id))).toHaveLength(1);
      });

  it('records the owner, audits the detach and never touches storage', async () => {
    const w = await world();
    const { task, asset, link } = await taskWithLink(w, 'inherit', { owner: false });
    expect((await detach(link.id, w.people.linkCreator)).status).toBe(204);
    expect((await row(db.select().from(assets).where(eq(assets.id, asset.id)))).projectId).toBe(
      w.project.id,
    );
    const events = await db.select().from(auditLog).where(eq(auditLog.action, 'asset.unlink'));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      resourceType: 'asset_link',
      resourceId: link.id,
      meta: { ids: [task.id, w.project.id] },
    });
    expect(fileStore.del).not.toHaveBeenCalled();
  });

  it('is not repeatable: the second request finds a project link', async () => {
    const w = await world();
    const { link } = await taskWithLink(w, 'inherit');
    expect((await detach(link.id, w.people.linkCreator)).status).toBe(204);
    await expectError(
      await detach(link.id, w.people.linkCreator, CONTRACT),
      409,
      'ASSET_UNLINK_RETIRED',
    );
    await expectError(await detach(link.id, w.people.linkCreator), 409, 'CONFLICT');
  });

  it('refuses a project link without writing', async () => {
    const w = await world();
    const asset = await insertAsset(w.people.projectWriter.id, { projectId: w.project.id });
    const link = await insertLink({
      projectId: w.project.id,
      assetId: asset.id,
      createdBy: w.people.projectWriter.id,
    });
    const before = await snapshot();
    await expectError(
      await detach(link.id, w.people.projectWriter, CONTRACT),
      409,
      'ASSET_UNLINK_RETIRED',
    );
    await expectError(await detach(link.id, w.people.outsider, CONTRACT), 404, 'NOT_FOUND');
    expect(await snapshot()).toBe(before);
  });
});

describe('detach precedence and refusals leave every row unchanged', () => {
  it('404 unreadable link, 403 no task write, 409 archived task, in that order', async () => {
    const w = await world();
    const { task, link } = await taskWithLink(w, 'inherit');
    const before = await snapshot();
    await expectError(await detach(link.id, w.people.outsider, CONTRACT), 404, 'NOT_FOUND');
    await expectError(await detach(randomUUID(), w.people.linkCreator, CONTRACT), 404, 'NOT_FOUND');
    await expectError(await detach(link.id, w.people.projectReader, CONTRACT), 403, 'FORBIDDEN');
    await db.update(tasks).set({ status: 'archived' }).where(eq(tasks.id, task.id));
    const archived = await snapshot();
    await expectError(await detach(link.id, w.people.linkCreator, CONTRACT), 409, 'TASK_ARCHIVED');
    expect(await snapshot()).toBe(archived);
    expect(before).not.toBe(archived);
  });

  it('fails closed for every other association, hidden ones included', async () => {
    const w = await world();
    const hiddenTo = await createActor();
    const cases: Record<string, (assetId: string, taskId: string) => Promise<unknown>> = {
      'dual project link': (assetId) =>
        insertLink({ projectId: w.project.id, assetId, createdBy: w.people.projectWriter.id }),
      'second task': async (assetId) =>
        insertLink({
          taskId: (await insertTask(w.project.id, hiddenTo.id, { teamOverride: true })).id,
          assetId,
          createdBy: hiddenTo.id,
        }),
      'link in another project': async (assetId) =>
        insertLink({ projectId: (await insertProject()).id, assetId, createdBy: hiddenTo.id }),
    };
    for (const [name, addOther] of Object.entries(cases)) {
      const { task, asset, link } = await taskWithLink(w, 'inherit');
      await addOther(asset.id, task.id);
      const before = await snapshot();
      for (const headers of [CONTRACT, {}]) {
        const response = await detach(link.id, w.people.linkCreator, headers);
        await expectError(
          response,
          409,
          headers === CONTRACT ? 'ASSET_ASSOCIATION_CONFLICT' : 'CONFLICT',
        );
      }
      expect(await snapshot(), name).toBe(before);
    }
  });

  it('refuses an owner that disagrees with the task project', async () => {
    const w = await world();
    const { asset, link } = await taskWithLink(w, 'inherit');
    await db
      .update(assets)
      .set({ projectId: (await insertProject()).id })
      .where(eq(assets.id, asset.id));
    const before = await snapshot();
    await expectError(
      await detach(link.id, w.people.linkCreator, CONTRACT),
      409,
      'ASSET_ASSOCIATION_CONFLICT',
    );
    expect(await snapshot()).toBe(before);
  });

  it('refuses a read-scope token and a request without the CSRF header', async () => {
    const w = await world();
    const { link } = await taskWithLink(w, 'inherit');
    const token = (await (
      await call('/tokens', w.people.linkCreator, 'POST', { name: 'read', scope: 'read' })
    ).json()) as { token: string };
    const before = await snapshot();
    await expectError(
      await apiRequest(app, `/project-assets/${link.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token.token}` },
      }),
      403,
      'INSUFFICIENT_SCOPE',
    );
    expect(
      (
        await apiRequest(app, `/project-assets/${link.id}`, {
          method: 'DELETE',
          token: w.people.linkCreator.token,
          csrf: false,
        })
      ).status,
    ).toBe(403);
    expect(await snapshot()).toBe(before);
  });
});

describe('ordinary move', () => {
  const move = (linkId: string, projectId: string, who: Actor, headers = {}) =>
    call(`/project-assets/${linkId}/move`, who, 'POST', { projectId }, headers);

  async function movable(w: World) {
    const destination = await insertProject();
    await seedProjectAccess(destination.id, [w.people.projectWriter, w.people.linkCreator]);
    const asset = await insertAsset(w.people.projectWriter.id, { projectId: w.project.id });
    const link = await insertLink({
      projectId: w.project.id,
      assetId: asset.id,
      createdBy: w.people.projectWriter.id,
    });
    return { destination, asset, link };
  }

  it('moves the owner and the link together and drops the source overrides', async () => {
    const w = await world();
    const { destination, asset, link } = await movable(w);
    await db.update(projectAssets).set({ teamOverride: true }).where(eq(projectAssets.id, link.id));
    await db.insert(itemTeams).values({
      resourceType: 'asset_link',
      resourceId: link.id,
      teamId: await seedTeam([w.people.teamReader]),
      level: 'read',
    });
    await db.update(projects).set({ coverLinkId: link.id }).where(eq(projects.id, w.project.id));
    expect((await move(link.id, destination.id, w.people.projectWriter, CONTRACT)).status).toBe(
      200,
    );
    expect((await row(db.select().from(assets).where(eq(assets.id, asset.id)))).projectId).toBe(
      destination.id,
    );
    expect(
      await row(db.select().from(projectAssets).where(eq(projectAssets.id, link.id))),
    ).toMatchObject({
      projectId: destination.id,
      teamOverride: false,
      inheritedCreatorId: null,
    });
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, link.id))).toEqual([]);
    expect(
      (await row(db.select().from(projects).where(eq(projects.id, w.project.id)))).coverLinkId,
    ).toBeNull();
  });

  it('refuses a task-linked asset from any of its links, hidden ones included', async () => {
    const w = await world();
    const { destination, asset, link } = await movable(w);
    const hiddenOwner = await createActor();
    const task = await insertTask(w.project.id, hiddenOwner.id, { teamOverride: true });
    await insertLink({ taskId: task.id, assetId: asset.id, createdBy: hiddenOwner.id });
    const before = await snapshot();
    await expectError(
      await move(link.id, destination.id, w.people.projectWriter, CONTRACT),
      409,
      'ASSET_TASK_LINKED',
    );
    await expectError(await move(link.id, destination.id, w.people.projectWriter), 409, 'CONFLICT');
    expect(await snapshot()).toBe(before);
  });

  it('refuses another association, a foreign owner and an unwritable destination', async () => {
    const w = await world();
    const { destination, asset, link } = await movable(w);
    const before = await snapshot();
    await expectError(
      await move(link.id, destination.id, w.people.projectReader, CONTRACT),
      403,
      'FORBIDDEN',
    );
    await expectError(
      await move(link.id, w.project.id, w.people.projectWriter, CONTRACT),
      400,
      'INVALID_REFERENCE',
    );
    await expectError(
      await move(link.id, (await insertProject()).id, w.people.projectWriter, CONTRACT),
      404,
      'NOT_FOUND',
    );
    await db.update(assets).set({ projectId: destination.id }).where(eq(assets.id, asset.id));
    await expectError(
      await move(link.id, destination.id, w.people.projectWriter, CONTRACT),
      409,
      'ASSET_PROJECT_CONFLICT',
    );
    await db.update(assets).set({ projectId: w.project.id }).where(eq(assets.id, asset.id));
    await insertLink({
      projectId: destination.id,
      assetId: asset.id,
      createdBy: w.people.projectWriter.id,
    });
    await expectError(
      await move(link.id, destination.id, w.people.projectWriter, CONTRACT),
      409,
      'ASSET_ASSOCIATION_CONFLICT',
    );
    expect(await snapshot()).not.toBe(before);
    expect(
      (await row(db.select().from(projectAssets).where(eq(projectAssets.id, link.id)))).projectId,
    ).toBe(w.project.id);
  });

  it('records the owner of an agreeing legacy asset and refuses disagreeing ones', async () => {
    const w = await world();
    const { destination, asset, link } = await movable(w);
    await db.update(assets).set({ projectId: null }).where(eq(assets.id, asset.id));
    expect((await move(link.id, destination.id, w.people.projectWriter)).status).toBe(200);
    expect((await row(db.select().from(assets).where(eq(assets.id, asset.id)))).projectId).toBe(
      destination.id,
    );
    // Legacy cross-project association: a null owner with two projects never picks a winner.
    const other = await insertAsset(w.people.projectWriter.id);
    const first = await insertLink({
      projectId: w.project.id,
      assetId: other.id,
      createdBy: w.people.projectWriter.id,
    });
    await insertLink({
      projectId: destination.id,
      assetId: other.id,
      createdBy: w.people.projectWriter.id,
    });
    const before = await snapshot();
    await expectError(
      await move(first.id, destination.id, w.people.projectWriter, CONTRACT),
      409,
      'ASSET_ASSOCIATION_CONFLICT',
    );
    expect(await snapshot()).toBe(before);
  });
});
