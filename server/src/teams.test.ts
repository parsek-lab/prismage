import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  adminTeamSchema,
  assetDetailSchema,
  notesSchema,
  projectAssetsSchema,
  projectDetailSchema,
  projectTeamsSchema,
  propertiesSchema,
  searchResponseSchema,
  taskSchema,
  tasksSchema,
  taskSubscribersSchema,
  teamsSchema,
  type ItemResourceType,
  type Me,
  PRIVATE_TEAM_NAME,
} from 'shared';

import { createApp } from './app';
import { canItem, canProject, projectLevel } from './authz';
import { getDb, getSql } from './db/client';
import {
  assets,
  auditLog,
  itemTeams,
  notes,
  notifications,
  projectAssets,
  projects,
  projectTeams,
  properties,
  tasks,
  teamMembers,
  teams,
} from './db/schema';
import { seedTeam } from './test/project-access';
import { apiRequest, createActor, expectError } from './test/http';
import { assertEmptyDb, resetDb } from './test/db';

const db = getDb();
const app = createApp();
type Actor = { id: string; token: string; me: Me };
type Level = 'read' | 'write';

const actor = (isAdmin = false): Promise<Actor> => createActor({ isAdmin });
const request = (path: string, who?: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who?.token, data });

let writer: Actor;
let reader: Actor;
let creator: Actor;
let outsider: Actor;
let admin: Actor;
let writers: string;
let readers: string;
let creators: string;
let projectId: string;

async function project(grants: [string, Level][]) {
  const [row] = await db.insert(projects).values({ name: 'Other' }).returning();
  await db
    .insert(projectTeams)
    .values(grants.map(([teamId, level]) => ({ projectId: row!.id, teamId, level })));
  return row!.id;
}
const grant = (teamId: string, level: Level) => ({ teamId, level });
const privateTeam = async (who: { id: string }) =>
  (await db.select().from(teams).where(eq(teams.ownerId, who.id)))[0]!;

/** One fixture per item type, created by `creator` and returned with its update route. */
async function makeItem(type: ItemResourceType, parent = projectId, by = creator) {
  const base = { projectId: parent, createdBy: by.id };
  if (type === 'task') {
    const [row] = await db
      .insert(tasks)
      .values({ ...base, title: 'Task needle' })
      .returning();
    return { id: row!.id, path: `/tasks/${row!.id}` };
  }
  if (type === 'note') {
    const [row] = await db
      .insert(notes)
      .values({ ...base, body: 'Note needle' })
      .returning();
    return { id: row!.id, path: `/notes/${row!.id}` };
  }
  if (type === 'property') {
    const [row] = await db
      .insert(properties)
      .values({ ...base, key: 'needle-key', value: 'Property needle', tags: ['needle-tag'] })
      .returning();
    return { id: row!.id, path: `/properties/${row!.id}` };
  }
  const [asset] = await db
    .insert(assets)
    .values({
      kind: 'link',
      status: 'ready',
      name: 'Asset needle',
      url: 'https://example.invalid/x',
      uploadedBy: by.id,
    })
    .returning();
  const [row] = await db
    .insert(projectAssets)
    .values({ ...base, assetId: asset!.id })
    .returning();
  return { id: row!.id, path: `/project-assets/${row!.id}`, assetId: asset!.id };
}
const ITEM_TYPES = ['task', 'note', 'property', 'asset_link'] as const;

beforeAll(async () => {
  await assertEmptyDb();
});
beforeEach(async () => {
  vi.stubEnv('APP_URL', 'http://localhost:5174');
  writer = await actor();
  reader = await actor();
  creator = await actor();
  outsider = await actor();
  admin = await actor(true);
  writers = await seedTeam([writer]);
  readers = await seedTeam([reader]);
  creators = await seedTeam([creator]);
  projectId = await project([
    [writers, 'write'],
    [readers, 'read'],
    [creators, 'read'],
  ]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

describe('project level', () => {
  it('a user in no team, including an admin, has no access', async () => {
    for (const who of [outsider, admin]) {
      expect(await projectLevel(who.me, projectId)).toBe('none');
      await expectError(await request(`/projects/${projectId}`, who), 404, 'NOT_FOUND');
    }
  });
  it('one team gives its level', async () => {
    expect(await projectLevel(reader.me, projectId)).toBe('read');
    expect(await projectLevel(writer.me, projectId)).toBe('write');
    expect(await canProject(reader.me, projectId, 'write')).toBe(false);
  });
  it('several teams give the highest level', async () => {
    await db.insert(teamMembers).values({ teamId: writers, userId: reader.id });
    expect(await projectLevel(reader.me, projectId)).toBe('write');
    const detail = await request(`/projects/${projectId}`, reader);
    expect(projectDetailSchema.parse(await detail.json()).myLevel).toBe('write');
  });
  it('leaving the team revokes access immediately', async () => {
    await db.delete(teamMembers).where(eq(teamMembers.userId, reader.id));
    expect(await projectLevel(reader.me, projectId)).toBe('none');
  });
});

describe.each(ITEM_TYPES)('item level: %s', (type) => {
  const can = (who: Actor, id: string, action: Level) => canItem(who.me, type, id, action);

  it('inherits the project level by default', async () => {
    const { id } = await makeItem(type);
    expect(await can(writer, id, 'write')).toBe(true);
    expect(await can(reader, id, 'read')).toBe(true);
    expect(await can(reader, id, 'write')).toBe(false);
    expect(await can(outsider, id, 'read')).toBe(false);
    expect(await can(admin, id, 'read')).toBe(false);
  });
  it('an override replaces the project level, up and down', async () => {
    const { id, path } = await makeItem(type);
    const response = await request(path, writer, 'PATCH', {
      teams: [grant(readers, 'write'), grant(writers, 'read')],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ teamOverride: true });
    expect(await can(reader, id, 'write')).toBe(true);
    expect(await can(writer, id, 'read')).toBe(true);
    expect(await can(writer, id, 'write')).toBe(false);
    await expectError(await request(path, writer, 'PATCH', { teams: null }), 403, 'FORBIDDEN');
  });
  it('an override leaves out teams that are not listed (404)', async () => {
    const { id, path } = await makeItem(type);
    await request(path, writer, 'PATCH', { teams: [grant(writers, 'write')] });
    expect(await can(reader, id, 'read')).toBe(false);
    await expectError(await request(path, reader, 'PATCH', { teams: null }), 404, 'NOT_FOUND');
  });
  it('an override with no teams is personal to the creator', async () => {
    const { id, path } = await makeItem(type);
    expect((await request(path, writer, 'PATCH', { teams: [] })).status).toBe(200);
    expect(await can(writer, id, 'read')).toBe(false);
    expect(await can(reader, id, 'read')).toBe(false);
    expect(await can(creator, id, 'write')).toBe(true);
  });
  it('the creator keeps write at project read, and loses it with project access', async () => {
    const { id, path } = await makeItem(type);
    expect(await can(creator, id, 'write')).toBe(true);
    await request(path, writer, 'PATCH', { teams: [] });
    expect(await can(creator, id, 'write')).toBe(true);
    await db.delete(teamMembers).where(eq(teamMembers.userId, creator.id));
    expect(await can(creator, id, 'read')).toBe(false);
    await expectError(await request(path, creator, 'PATCH', { teams: null }), 404, 'NOT_FOUND');
  });
  it('going back to inherit clears the rows and restores the project level', async () => {
    const { id, path } = await makeItem(type);
    await request(path, writer, 'PATCH', { teams: [grant(writers, 'write')] });
    const response = await request(path, writer, 'PATCH', { teams: null });
    expect(await response.json()).toMatchObject({ teamOverride: false, teams: [] });
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, id))).toEqual([]);
    expect(await can(reader, id, 'read')).toBe(true);
  });
  it('rejects read for a private team in an override', async () => {
    const { id, path } = await makeItem(type);
    const own = await privateTeam(writer);
    await db.insert(projectTeams).values({ projectId, teamId: own.id, level: 'write' });
    await expectError(
      await request(path, writer, 'PATCH', { teams: [grant(own.id, 'read')] }),
      400,
      'PRIVATE_TEAM_LEVEL',
    );
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, id))).toEqual([]);
    expect((await request(path, writer, 'PATCH', { teams: [grant(own.id, 'write')] })).status).toBe(
      200,
    );
  });
  it('rejects teams outside the project and duplicates, changing nothing', async () => {
    const { id, path } = await makeItem(type);
    const foreign = await seedTeam([outsider]);
    await expectError(
      await request(path, writer, 'PATCH', { teams: [grant(foreign, 'read')] }),
      400,
      'INVALID_REFERENCE',
    );
    await expectError(
      await request(path, writer, 'PATCH', {
        teams: [grant(readers, 'read'), grant(readers, 'write')],
      }),
      400,
      'VALIDATION_ERROR',
    );
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, id))).toEqual([]);
    expect(await can(reader, id, 'read')).toBe(true);
  });
  it('project read cannot change an inherited item’s teams', async () => {
    const { path } = await makeItem(type);
    await expectError(await request(path, reader, 'PATCH', { teams: [] }), 403, 'FORBIDDEN');
  });
  it('audits changes with ids only', async () => {
    const { id, path } = await makeItem(type);
    await request(path, writer, 'PATCH', { teams: [grant(readers, 'read')] });
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'item.teams'))).toMatchObject(
      [{ resourceId: id, resourceType: type, meta: { ids: [readers] } }],
    );
  });
  it('a team leaving the project loses its override rows in the same request', async () => {
    const { id, path } = await makeItem(type);
    const other = await makeItem(type, await project([[readers, 'read']]));
    await request(path, writer, 'PATCH', {
      teams: [grant(readers, 'read'), grant(writers, 'write')],
    });
    await db
      .insert(itemTeams)
      .values({ resourceType: type, resourceId: other.id, teamId: readers, level: 'read' });
    const response = await request(`/projects/${projectId}/teams`, writer, 'PUT', {
      teams: [grant(writers, 'write'), grant(creators, 'read')],
    });
    expect(response.status).toBe(200);
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, id))).toMatchObject([
      { teamId: writers },
    ]);
    // Rows belonging to the team's other projects stay.
    expect(
      await db.select().from(itemTeams).where(eq(itemTeams.resourceId, other.id)),
    ).toHaveLength(1);
  });
  it('deleting the item or its project clears its override rows', async () => {
    const first = await makeItem(type);
    await request(first.path, writer, 'PATCH', { teams: [grant(writers, 'write')] });
    // A project link cannot be unlinked any more: the asset itself is deleted.
    const removal = 'assetId' in first ? `/assets/${first.assetId}` : first.path;
    // The uploader (the fixture creator) deletes the asset; writing the project is not enough.
    expect((await request(removal, 'assetId' in first ? creator : writer, 'DELETE')).status).toBe(
      204,
    );
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, first.id))).toEqual([]);
    const second = await makeItem(type);
    await request(second.path, writer, 'PATCH', { teams: [grant(writers, 'write')] });
    await db.insert(teamMembers).values({ teamId: writers, userId: admin.id });
    // Assets need the previewed fingerprint and an explicit choice; other items ignore both.
    const preview = (await (
      await request(`/projects/${projectId}/deletion-preview`, admin)
    ).json()) as { fingerprint: string };
    expect(
      (
        await request(`/projects/${projectId}`, admin, 'DELETE', {
          assets: 'delete',
          fingerprint: preview.fingerprint,
        })
      ).status,
    ).toBe(204);
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, second.id))).toEqual(
      [],
    );
  });
});

describe('read paths respect overrides', () => {
  async function hide<T extends { path: string }>(item: T): Promise<T> {
    expect(
      (await request(item.path, writer, 'PATCH', { teams: [grant(writers, 'write')] })).status,
    ).toBe(200);
    return item;
  }
  const search = async (who: Actor) =>
    searchResponseSchema.parse(await (await request('/search?q=needle', who)).json()).items;

  it('search shows hidden items to the override team only', async () => {
    const ids: string[] = [];
    for (const type of ITEM_TYPES) {
      const item = await hide(await makeItem(type));
      ids.push(item.assetId ?? item.id);
    }
    expect((await search(writer)).map((hit) => hit.id).sort()).toEqual([...ids].sort());
    expect(await search(reader)).toEqual([]);
    expect(await search(admin)).toEqual([]);
  });
  it('project lists leave hidden items out', async () => {
    for (const type of ITEM_TYPES) await hide(await makeItem(type));
    const list = async (path: string) => (await request(path, reader)).json();
    expect(tasksSchema.parse(await list(`/projects/${projectId}/tasks`)).items).toEqual([]);
    expect(notesSchema.parse(await list(`/projects/${projectId}/notes`)).items).toEqual([]);
    expect(propertiesSchema.parse(await list(`/projects/${projectId}/properties`)).items).toEqual(
      [],
    );
    expect(projectAssetsSchema.parse(await list(`/projects/${projectId}/assets`)).items).toEqual(
      [],
    );
  });
  it('the cross-project task list used by the dashboard leaves hidden tasks out', async () => {
    const hidden = await hide(await makeItem('task'));
    const visible = await makeItem('task');
    const items = tasksSchema.parse(
      await (await request('/tasks?assignee=all', reader)).json(),
    ).items;
    expect(items.map((task) => task.id)).toEqual([visible.id]);
    expect(items.map((task) => task.id)).not.toContain(hidden.id);
  });
  it('suggestions and the asset picker leave hidden items out', async () => {
    const link = await hide(await makeItem('asset_link'));
    await hide(await makeItem('property'));
    expect(await (await request('/suggestions/keys', reader)).json()).toEqual({ items: [] });
    expect(await (await request('/suggestions/tags', reader)).json()).toEqual({ items: [] });
    expect(await (await request('/assets', reader)).json()).toEqual({ items: [] });
    await expectError(await request(`/assets/${link.assetId}`, reader), 404, 'NOT_FOUND');
    await expectError(await request(`/assets/${link.assetId}/download`, reader), 404, 'NOT_FOUND');
  });
  it('an asset detail lists only projects whose link the caller can read', async () => {
    const link = await makeItem('asset_link');
    const second = await project([[readers, 'read']]);
    await db
      .insert(projectAssets)
      .values({ projectId: second, assetId: link.assetId!, createdBy: creator.id });
    await hide(link);
    const detail = await request(`/assets/${link.assetId}`, reader);
    expect(assetDetailSchema.parse(await detail.json()).linkedProjectIds).toEqual([second]);
  });
  it('a hidden cover is no cover for that reader and cannot be chosen', async () => {
    const [asset] = await db
      .insert(assets)
      .values({
        kind: 'file',
        status: 'ready',
        name: 'cover.png',
        blobPathname: `assets/${randomUUID()}/cover.png`,
        contentType: 'image/png',
        sizeBytes: 1,
        uploadedBy: creator.id,
      })
      .returning();
    const [link] = await db
      .insert(projectAssets)
      .values({ projectId, assetId: asset!.id, createdBy: creator.id })
      .returning();
    const path = `/project-assets/${link!.id}`;
    await db.update(projects).set({ coverLinkId: link!.id }).where(eq(projects.id, projectId));
    await request(path, writer, 'PATCH', { teams: [grant(readers, 'read')] });
    const detail = (who: Actor) => request(`/projects/${projectId}`, who);
    expect(projectDetailSchema.parse(await (await detail(reader)).json()).cover).not.toBeNull();
    expect(projectDetailSchema.parse(await (await detail(writer)).json()).cover).toBeNull();
    await expectError(
      await request(`/projects/${projectId}`, writer, 'PATCH', { coverLinkId: link!.id }),
      400,
      'INVALID_COVER',
    );
  });
  it('task-owned links follow the task and their own override in counts and lists', async () => {
    const task = await makeItem('task');
    const link = await makeItem('asset_link');
    await db
      .update(projectAssets)
      .set({ projectId: null, taskId: task.id })
      .where(eq(projectAssets.id, link.id));
    await request(link.path, writer, 'PATCH', { teams: [grant(readers, 'read')] });
    const counted = taskSchema.parse(await (await request(task.path, writer)).json());
    expect(counted.assetCount).toBe(0);
    expect(await (await request(`${task.path}/assets`, writer)).json()).toEqual({ items: [] });
    await expectError(await request(link.path, writer, 'DELETE'), 404, 'NOT_FOUND');
    const seen = taskSchema.parse(await (await request(task.path, reader)).json());
    expect(seen.assetCount).toBe(1);
  });
  it('a task-owned link hides a task the caller cannot read and needs task write to remove', async () => {
    const task = await hide(await makeItem('task', projectId, writer));
    const link = await makeItem('asset_link');
    await db
      .update(projectAssets)
      .set({ projectId: null, taskId: task.id })
      .where(eq(projectAssets.id, link.id));
    await request(link.path, creator, 'PATCH', { teams: [grant(readers, 'read')] });
    const rows = projectAssetsSchema.parse(
      await (await request(`/projects/${projectId}/assets`, reader)).json(),
    ).items;
    expect(rows[0]).toMatchObject({ projectId, taskOwned: true, task: null, canRemove: false });
    await expectError(await request(link.path, reader, 'DELETE'), 404, 'NOT_FOUND');
  });
  it('task note counts and task notes follow note overrides', async () => {
    const task = await makeItem('task');
    const [note] = await db
      .insert(notes)
      .values({ taskId: task.id, body: 'Secret', createdBy: creator.id })
      .returning();
    await request(`/notes/${note!.id}`, writer, 'PATCH', { teams: [grant(writers, 'read')] });
    const counted = taskSchema.parse(await (await request(task.path, reader)).json());
    expect(counted.noteCount).toBe(0);
    expect(await (await request(`${task.path}/notes`, reader)).json()).toEqual({ items: [] });
  });
});

describe('notifications respect overrides', () => {
  const list = async (who: Actor) =>
    (await (await request('/notifications', who)).json()) as {
      items: { type: string }[];
      unreadCount: number;
    };
  it('existing rows disappear when an override hides the item', async () => {
    const task = await makeItem('task');
    const note = await makeItem('note');
    await db.insert(notifications).values([
      {
        userId: reader.id,
        type: 'task_assigned',
        resourceType: 'task',
        resourceId: task.id,
        projectId,
      },
      {
        userId: reader.id,
        type: 'note_mentioned',
        resourceType: 'note',
        resourceId: note.id,
        projectId,
      },
    ]);
    expect((await list(reader)).unreadCount).toBe(2);
    await request(task.path, writer, 'PATCH', { teams: [grant(writers, 'write')] });
    await request(note.path, writer, 'PATCH', { teams: [grant(writers, 'write')] });
    expect(await list(reader)).toMatchObject({ items: [], unreadCount: 0 });
  });
  it('mentions reach only users who can read the note', async () => {
    await seedTeam([writer, reader, outsider]);
    const note = await makeItem('note');
    await request(note.path, writer, 'PATCH', { teams: [grant(writers, 'write')] });
    await db.update(notes).set({ body: 'x' }).where(eq(notes.id, note.id));
    const created = await request(`/projects/${projectId}/notes`, writer, 'POST', {
      body: `Hi @${reader.me.email} and @${outsider.me.email}`,
    });
    expect(created.status).toBe(201);
    expect((await db.select().from(notifications)).map((row) => row.userId)).toEqual([reader.id]);
  });
  it('status changes reach only subscribers who can still read the task', async () => {
    const task = await makeItem('task');
    await request(`${task.path}/subscribers/${reader.id}`, reader, 'PUT');
    await request(`${task.path}/subscribers/${writer.id}`, writer, 'PUT');
    await request(task.path, writer, 'PATCH', { teams: [grant(writers, 'write')] });
    await request(task.path, creator, 'PATCH', { status: 'doing' });
    expect((await db.select().from(notifications)).map((row) => row.userId)).toEqual([writer.id]);
    const subscribers = await request(`${task.path}/subscribers`, writer);
    expect(
      taskSubscribersSchema.parse(await subscribers.json()).items.map((row) => row.userId),
    ).toEqual([writer.id]);
  });
  it('subscribing someone needs item write and a target who can read the task', async () => {
    const task = await makeItem('task');
    await request(task.path, writer, 'PATCH', { teams: [grant(writers, 'write')] });
    await expectError(
      await request(`${task.path}/subscribers/${reader.id}`, writer, 'PUT'),
      400,
      'INVALID_REFERENCE',
    );
    await request(task.path, writer, 'PATCH', { teams: [grant(writers, 'read')] });
    await expectError(
      await request(`${task.path}/subscribers/${creator.id}`, writer, 'PUT'),
      403,
      'FORBIDDEN',
    );
  });
  it('the assignee must be able to read the task', async () => {
    const task = await makeItem('task');
    await expectError(
      await request(task.path, writer, 'PATCH', { assigneeId: outsider.id }),
      409,
      'ASSIGNEE_CANNOT_READ',
    );
    // A reader assignee is asked about first (agent-task-default-access); No keeps the read level.
    const asked = await request(task.path, writer, 'PATCH', { assigneeId: reader.id });
    expect(asked.status).toBe(409);
    const { error } = (await asked.json()) as {
      error: { code: string; assigneeAccess: { precondition: string } };
    };
    expect(error.code).toBe('ASSIGNEE_READ_ONLY');
    const answered = await request(task.path, writer, 'PATCH', {
      assigneeId: reader.id,
      assigneeAccess: 'read-only',
      accessPrecondition: error.assigneeAccess.precondition,
    });
    expect(answered.status).toBe(200);
    await expectError(
      await request(task.path, writer, 'PATCH', { teams: [grant(writers, 'write')] }),
      409,
      'ASSIGNEE_CANNOT_READ',
    );
    expect(await db.select().from(itemTeams).where(eq(itemTeams.resourceId, task.id))).toEqual([]);
  });
});

describe('creating projects', () => {
  const create = (who: Actor, input: object = {}) =>
    request('/projects', who, 'POST', { name: 'New', ...input });
  it('a user left with no team gets 403', async () => {
    await db.delete(teamMembers).where(eq(teamMembers.userId, outsider.id));
    await expectError(await create(outsider), 403, 'FORBIDDEN');
  });
  it('the private team counts as one of the user’s own teams', async () => {
    const own = await privateTeam(outsider);
    const response = await create(outsider);
    expect(response.status).toBe(201);
    const { id } = projectDetailSchema.parse(await response.json());
    const rows = await db.select().from(projectTeams).where(eq(projectTeams.projectId, id));
    expect(rows.map((row) => [row.teamId, row.level])).toEqual([[own.id, 'write']]);
  });
  it('only the owner can pick a private team, but a project can keep one it has', async () => {
    const other = await privateTeam(reader);
    await expectError(
      await create(writer, { teams: [{ teamId: writers }, { teamId: other.id }] }),
      400,
      'INVALID_REFERENCE',
    );
    const shared = await project([
      [writers, 'write'],
      [other.id, 'read'],
    ]);
    const keep = await request(`/projects/${shared}/teams`, writer, 'PUT', {
      teams: [grant(writers, 'write'), grant(other.id, 'write')],
    });
    expect(keep.status).toBe(200);
    await expectError(
      await request(`/projects/${projectId}/teams`, writer, 'PUT', {
        teams: [grant(writers, 'write'), grant(other.id, 'read')],
      }),
      400,
      'INVALID_REFERENCE',
    );
  });
  it('rejects read for a private team on create and replace', async () => {
    const own = await privateTeam(writer);
    await expectError(
      await create(writer, { teams: [{ teamId: own.id, level: 'read' }] }),
      400,
      'PRIVATE_TEAM_LEVEL',
    );
    await expectError(
      await request(`/projects/${projectId}/teams`, writer, 'PUT', {
        teams: [grant(writers, 'write'), grant(own.id, 'read')],
      }),
      400,
      'PRIVATE_TEAM_LEVEL',
    );
    const ok = await create(writer, { teams: [{ teamId: own.id, level: 'write' }] });
    expect(ok.status).toBe(201);
  });
  it('defaults to all of the user’s teams at write', async () => {
    await db.insert(teamMembers).values({ teamId: readers, userId: writer.id });
    const response = await create(writer);
    expect(response.status).toBe(201);
    const { id, myLevel } = projectDetailSchema.parse(await response.json());
    expect(myLevel).toBe('write');
    const rows = await db.select().from(projectTeams).where(eq(projectTeams.projectId, id));
    expect(rows.map((row) => [row.teamId, row.level]).sort()).toEqual(
      [
        [writers, 'write'],
        [readers, 'write'],
        [(await privateTeam(writer)).id, 'write'],
      ].sort(),
    );
  });
  it('accepts a chosen subset of own teams with levels', async () => {
    await db.insert(teamMembers).values({ teamId: readers, userId: writer.id });
    const response = await create(writer, {
      teams: [{ teamId: writers }, grant(readers, 'read')],
    });
    const { id } = projectDetailSchema.parse(await response.json());
    expect(await projectLevel(reader.me, id)).toBe('read');
  });
  it('accepts other teams next to one of the user’s own', async () => {
    const response = await create(writer, { teams: [{ teamId: writers }, grant(readers, 'read')] });
    expect(response.status).toBe(201);
    const { id } = projectDetailSchema.parse(await response.json());
    expect(await projectLevel(reader.me, id)).toBe('read');
  });
  it('rejects an empty list, no own team and unknown teams', async () => {
    await expectError(await create(writer, { teams: [] }), 400, 'VALIDATION_ERROR');
    await expectError(
      await create(writer, { teams: [{ teamId: readers }] }),
      400,
      'INVALID_REFERENCE',
    );
    await expectError(
      await create(writer, { teams: [{ teamId: writers }, { teamId: randomUUID() }] }),
      400,
      'INVALID_REFERENCE',
    );
  });
});

describe('team administration', () => {
  it('every admin route needs the flag and a session', async () => {
    const id = randomUUID();
    const routes: [string, string, unknown?][] = [
      ['/admin/teams', 'GET'],
      ['/admin/teams', 'POST', { name: 'Denied' }],
      [`/admin/teams/${id}`, 'PATCH', { name: 'Denied' }],
      [`/admin/teams/${id}`, 'DELETE'],
      [`/admin/teams/${id}/members`, 'PUT', { userIds: [] }],
      [`/admin/projects/${projectId}/teams`, 'PUT', { teams: [{ teamId: writers }] }],
    ];
    for (const [path, method, data] of routes) {
      await expectError(await request(path, writer, method, data), 403, 'FORBIDDEN');
      await expectError(await request(path, undefined, method, data), 401, 'UNAUTHENTICATED');
    }
  });
  it('creates, renames and replaces members, with audit', async () => {
    const created = adminTeamSchema.parse(
      await (await request('/admin/teams', admin, 'POST', { name: 'Alpha' })).json(),
    );
    await expectError(
      await request('/admin/teams', admin, 'POST', { name: 'alpha' }),
      409,
      'CONFLICT',
    );
    await expectError(
      await request('/admin/teams', admin, 'POST', { name: 'x'.repeat(101) }),
      400,
      'VALIDATION_ERROR',
    );
    const renamed = await request(`/admin/teams/${created.id}`, admin, 'PATCH', { name: 'Beta' });
    expect(adminTeamSchema.parse(await renamed.json()).name).toBe('Beta');
    const members = await request(`/admin/teams/${created.id}/members`, admin, 'PUT', {
      userIds: [reader.id, outsider.id],
    });
    expect(
      adminTeamSchema
        .parse(await members.json())
        .members.map((user) => user.id)
        .sort(),
    ).toEqual([reader.id, outsider.id].sort());
    await expectError(
      await request(`/admin/teams/${created.id}/members`, admin, 'PUT', {
        userIds: [randomUUID()],
      }),
      400,
      'INVALID_REFERENCE',
    );
    expect((await request(`/admin/teams/${created.id}`, admin, 'DELETE')).status).toBe(204);
    const actions = (await db.select().from(auditLog)).map((row) => row.action).sort();
    expect(actions).toEqual(['team.create', 'team.delete', 'team.members', 'team.update']);
  });
  it('a team used by a project cannot be deleted; an unused one can', async () => {
    await expectError(await request(`/admin/teams/${writers}`, admin, 'DELETE'), 409, 'CONFLICT');
    const unused = await seedTeam([outsider]);
    expect((await request(`/admin/teams/${unused}`, admin, 'DELETE')).status).toBe(204);
    expect(await db.select().from(teamMembers).where(eq(teamMembers.teamId, unused))).toEqual([]);
    await expectError(await request(`/admin/teams/${unused}`, admin, 'DELETE'), 404, 'NOT_FOUND');
  });
  it('the picker gives any user ids and names; `mine` narrows it', async () => {
    const all = teamsSchema.parse(await (await request('/teams', outsider)).json()).items;
    expect(all.map((team) => team.id)).toEqual(expect.arrayContaining([writers, readers]));
    expect(Object.keys(all[0]!).sort()).toEqual(['id', 'name', 'ownerName']);
    // A normal team has no owner, so the display-only field is explicitly null.
    expect(all.find((team) => team.id === writers)!.ownerName).toBeNull();
    expect(all.find((team) => team.id === writers)!.name).not.toBe(PRIVATE_TEAM_NAME);
    const mine = teamsSchema.parse(await (await request('/teams?mine=true', reader)).json()).items;
    expect(mine.map((team) => team.id).sort()).toEqual(
      [readers, (await privateTeam(reader)).id].sort(),
    );
  });
  it('names the owner of the caller’s own private team only', async () => {
    const named = await createActor({ values: { name: 'Ada Lovelace' } });
    const other = await createActor({ values: { name: 'Grace Hopper' } });
    const own = await privateTeam(named);
    for (const mine of [false, true]) {
      const seen = teamsSchema.parse(
        await (await request(`/teams${mine ? '?mine=true' : ''}`, named)).json(),
      ).items;
      const row = seen.find((team) => team.id === own.id);
      // The stored name stays the sentinel; the owner name is a separate display field.
      expect(row?.name).toBe(PRIVATE_TEAM_NAME);
      expect(row?.ownerName).toBe('Ada Lovelace');
    }
    const foreign = await privateTeam(other);
    for (const who of [named, admin]) {
      const listed = teamsSchema.parse(await (await request('/teams', who)).json()).items;
      expect(listed.map((team) => team.id)).not.toContain(foreign.id);
      expect(listed.some((team) => team.ownerName === 'Grace Hopper')).toBe(false);
    }
  });
  it('reports a missing or blank owner name as null, never an email', async () => {
    const [blank, unnamed] = [
      await createActor({ values: { name: '   ' } }),
      await createActor({ values: { name: null, email: 'owner@test.invalid' } }),
    ];
    const ownerNames = await Promise.all(
      [blank, unnamed].map(async (who) => {
        const own = await privateTeam(who);
        const seen = teamsSchema.parse(await (await request('/teams?mine=true', who)).json()).items;
        return seen.find((team) => team.id === own.id)?.ownerName;
      }),
    );
    expect(ownerNames).toEqual([null, null]);
    const adminList = adminTeamSchema
      .array()
      .parse(((await (await request('/admin/teams', admin)).json()) as { items: unknown[] }).items);
    for (const who of [blank, unnamed]) {
      const own = await privateTeam(who);
      const found = adminList.find((team) => team.id === own.id);
      expect(found?.ownerName).toBeNull();
      expect(found?.name).toBe(PRIVATE_TEAM_NAME);
      // The display-only field never falls back to the owner's email.
      expect(found?.ownerName).not.toBe(who.email);
    }
  });
  it('a readable project names the owner of a private team it already has', async () => {
    const colleague = await createActor({ values: { name: 'Ada Lovelace' } });
    const foreign = await privateTeam(colleague);
    await db.insert(projectTeams).values({ projectId, teamId: foreign.id, level: 'write' });
    const items = projectTeamsSchema.parse(
      await (await request(`/projects/${projectId}/teams`, reader)).json(),
    ).items;
    const row = items.find((team) => team.id === foreign.id);
    expect(row?.name).toBe(PRIVATE_TEAM_NAME);
    expect(row?.ownerName).toBe('Ada Lovelace');
    expect(row?.level).toBe('write');
    expect(items.find((team) => team.id === writers)!.ownerName).toBeNull();
    // The same private team stays out of the ordinary directory, admins included.
    for (const who of [reader, admin]) {
      const ids = teamsSchema
        .parse(await (await request('/teams', who)).json())
        .items.map((team) => team.id);
      expect(ids).not.toContain(foreign.id);
    }
  });
  it('the picker hides other users’ private teams, for admins too', async () => {
    const [mine, theirs] = [await privateTeam(outsider), await privateTeam(reader)];
    for (const who of [outsider, admin]) {
      const ids = teamsSchema
        .parse(await (await request('/teams', who)).json())
        .items.map((team) => team.id);
      expect(ids).not.toContain(theirs.id);
    }
    const seen = teamsSchema.parse(await (await request('/teams', outsider)).json()).items;
    expect(seen.find((team) => team.id === mine.id)?.name).toBe(PRIVATE_TEAM_NAME);
  });
  it('every user has a private team of which they are the only member', async () => {
    const own = await privateTeam(writer);
    expect(own.name).toBe(PRIVATE_TEAM_NAME);
    const members = await db.select().from(teamMembers).where(eq(teamMembers.teamId, own.id));
    expect(members.map((row) => row.userId)).toEqual([writer.id]);
  });
  it('the admin list names the owner; private teams cannot be changed or deleted', async () => {
    const named = await createActor({ values: { name: 'Ada Lovelace' } });
    const own = await privateTeam(named);
    const listed = await request('/admin/teams', admin);
    const found = adminTeamSchema
      .array()
      .parse(((await listed.json()) as { items: unknown[] }).items)
      .find((team) => team.id === own.id);
    expect(found?.owner?.id).toBe(named.id);
    expect(found?.ownerName).toBe('Ada Lovelace');
    expect(found?.name).toBe(PRIVATE_TEAM_NAME);
    expect(found?.members.map((user) => user.id)).toEqual([named.id]);
    await expectError(
      await request(`/admin/teams/${own.id}`, admin, 'PATCH', { name: 'Mine' }),
      403,
      'FORBIDDEN',
    );
    await expectError(await request(`/admin/teams/${own.id}`, admin, 'DELETE'), 403, 'FORBIDDEN');
    await expectError(
      await request(`/admin/teams/${own.id}/members`, admin, 'PUT', { userIds: [] }),
      403,
      'FORBIDDEN',
    );
    expect((await db.select().from(teams).where(eq(teams.id, own.id))).length).toBe(1);
  });
  it('names stay unique among normal teams only', async () => {
    const normal = await db
      .select()
      .from(teams)
      .where(and(isNull(teams.ownerId), eq(teams.name, PRIVATE_TEAM_NAME)));
    expect(normal).toEqual([]);
    expect((await privateTeam(writer)).name).toBe((await privateTeam(reader)).name);
    for (const name of [PRIVATE_TEAM_NAME, '__PRIVATE__'])
      expect((await request('/admin/teams', admin, 'POST', { name })).status).toBe(400);
    expect((await request('/admin/teams', admin, 'POST', { name: 'Dup' })).status).toBe(201);
    await expectError(
      await request('/admin/teams', admin, 'POST', { name: 'dup' }),
      409,
      'CONFLICT',
    );
  });
  it('an admin can recover a project without being in its teams, but gains no access', async () => {
    const recovered = await seedTeam([outsider]);
    const response = await request(`/admin/projects/${projectId}/teams`, admin, 'PUT', {
      teams: [{ teamId: recovered }],
    });
    expect(response.status).toBe(200);
    expect(await projectLevel(outsider.me, projectId)).toBe('write');
    expect(await projectLevel(admin.me, projectId)).toBe('none');
    await expectError(
      await request(`/admin/projects/${projectId}/teams`, admin, 'PUT', { teams: [] }),
      400,
      'VALIDATION_ERROR',
    );
  });
});
