import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  noteSchema,
  projectAssetSchema,
  projectAssetsSchema,
  propertySchema,
  taskSchema,
} from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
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
  taskSubscribers,
} from '../db/schema';
import { seedProjectAccess } from '../test/project-access';
import { apiRequest, createActor, expectError } from '../test/http';
import { assertEmptyDb, resetDb } from '../test/db';

type Actor = Awaited<ReturnType<typeof createActor>>;
const db = getDb();
const app = createApp();
const request = (path: string, who: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data });

let writer: Actor;
let sourceOnly: Actor;
let source: string;
let destination: string;
let sourceTeam: string;

async function project(name: string, people: Parameters<typeof seedProjectAccess>[1]) {
  const [row] = await db.insert(projects).values({ name }).returning();
  await seedProjectAccess(row!.id, people);
  return row!.id;
}
const move = (kind: string, id: string, who = writer, projectId = destination) =>
  request(`/${kind}/${id}/move`, who, 'POST', { projectId });
const audited = (action: 'task.move' | 'note.move' | 'property.move' | 'asset.move', id: string) =>
  db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.action, action), eq(auditLog.resourceId, id)));
async function override(type: 'task' | 'note' | 'property' | 'asset_link', id: string) {
  await db
    .insert(itemTeams)
    .values({ resourceType: type, resourceId: id, teamId: sourceTeam, level: 'read' });
}
const overrides = (id: string) => db.select().from(itemTeams).where(eq(itemTeams.resourceId, id));

async function makeTask(fields: { assigneeId?: string; teamOverride?: boolean } = {}) {
  const [task] = await db
    .insert(tasks)
    .values({ projectId: source, title: 'Move me', createdBy: writer.id, ...fields })
    .returning();
  return task!;
}
async function makeLink(parent = source, name = 'Report') {
  const [asset] = await db
    .insert(assets)
    .values({
      kind: 'link',
      status: 'ready',
      name,
      uploadedBy: writer.id,
      url: 'https://example.com',
    })
    .returning();
  const [link] = await db
    .insert(projectAssets)
    .values({ projectId: parent, assetId: asset!.id, createdBy: writer.id })
    .returning();
  return link!;
}

beforeAll(assertEmptyDb);
beforeEach(async () => {
  writer = await createActor();
  sourceOnly = await createActor();
  source = await project('Source', [writer, sourceOnly]);
  destination = await project('Destination', [writer]);
  const [team] = await db.select().from(projectTeams).where(eq(projectTeams.projectId, source));
  sourceTeam = team!.teamId;
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('moving a task', () => {
  it('needs write on both projects', async () => {
    const task = await makeTask();
    await expectError(await move('tasks', task.id, sourceOnly), 404, 'NOT_FOUND');
    const readerAtDestination = await createActor();
    await seedProjectAccess(source, [readerAtDestination]);
    await seedProjectAccess(destination, [{ ...readerAtDestination, level: 'read' }]);
    await expectError(await move('tasks', task.id, readerAtDestination), 403, 'FORBIDDEN');
    await expectError(await move('tasks', task.id, writer, source), 400, 'INVALID_REFERENCE');
  });

  it('takes notes and task-owned assets along, clears overrides and audits', async () => {
    const task = await makeTask({ teamOverride: true });
    await override('task', task.id);
    const [note] = await db
      .insert(notes)
      .values({ taskId: task.id, body: 'On task', createdBy: writer.id, teamOverride: true })
      .returning();
    await override('note', note!.id);
    const link = await makeLink();
    await db
      .update(projectAssets)
      .set({ projectId: null, taskId: task.id, teamOverride: true })
      .where(eq(projectAssets.id, link.id));
    await override('asset_link', link.id);
    await db.insert(notifications).values({
      userId: writer.id,
      type: 'note_mentioned',
      resourceType: 'note',
      resourceId: note!.id,
      projectId: source,
    });
    // Moving the owning task also moves its assets, once the exact inventory is confirmed.
    await expectError(await move('tasks', task.id), 409, 'CONFLICT');
    const preview = (await (
      await request(`/tasks/${task.id}/move-preview?projectId=${destination}`, writer)
    ).json()) as { fingerprint: string; assets: { id: string }[] };
    expect(preview.assets).toHaveLength(1);
    const response = await request(`/tasks/${task.id}/move`, writer, 'POST', {
      projectId: destination,
      fingerprint: preview.fingerprint,
    });
    expect(response.status).toBe(200);
    expect(taskSchema.parse(await response.json())).toMatchObject({
      projectId: destination,
      teamOverride: false,
    });
    expect(
      (await db.select().from(assets).where(eq(assets.id, preview.assets[0]!.id)))[0]?.projectId,
    ).toBe(destination);
    const [stored] = await db.select().from(notes).where(eq(notes.id, note!.id));
    expect(stored).toMatchObject({ taskId: task.id, projectId: null, teamOverride: false });
    expect(await overrides(task.id)).toEqual([]);
    expect(await overrides(note!.id)).toEqual([]);
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)),
    ).toMatchObject([{ projectId: null, taskId: task.id, teamOverride: false }]);
    expect(await overrides(link.id)).toEqual([]);
    const moved = projectAssetsSchema.parse(
      await (await request(`/projects/${destination}/assets`, writer)).json(),
    );
    expect(moved.items.map((row) => row.id)).toEqual([link.id]);
    const [notification] = await db.select().from(notifications);
    expect(notification?.projectId).toBe(destination);
    const [event] = await audited('task.move', task.id);
    expect(event?.meta).toEqual({ ids: [source, destination] });
  });

  it('refuses an assignee who cannot read the destination', async () => {
    const task = await makeTask({ assigneeId: sourceOnly.id });
    await expectError(await move('tasks', task.id), 409, 'ASSIGNEE_CANNOT_READ');
    const [stored] = await db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(stored?.projectId).toBe(source);
  });

  it('removes subscribers who lose access', async () => {
    const task = await makeTask();
    await db.insert(taskSubscribers).values([
      { taskId: task.id, userId: writer.id },
      { taskId: task.id, userId: sourceOnly.id },
    ]);
    expect((await move('tasks', task.id)).status).toBe(200);
    expect(
      (await db.select().from(taskSubscribers).where(eq(taskSubscribers.taskId, task.id))).map(
        (row) => row.userId,
      ),
    ).toEqual([writer.id]);
  });
});

describe('moving a note', () => {
  it('makes a task-owned note a plain note of the destination', async () => {
    const task = await makeTask();
    const [note] = await db
      .insert(notes)
      .values({ taskId: task.id, body: 'On task', createdBy: writer.id, teamOverride: true })
      .returning();
    await override('note', note!.id);
    const response = await move('notes', note!.id);
    expect(response.status).toBe(200);
    expect(noteSchema.parse(await response.json())).toMatchObject({
      projectId: destination,
      taskId: null,
      teamOverride: false,
    });
    const [stored] = await db.select().from(notes).where(eq(notes.id, note!.id));
    expect(stored).toMatchObject({ projectId: destination, taskId: null });
    expect(await overrides(note!.id)).toEqual([]);
    expect(await audited('note.move', note!.id)).toHaveLength(1);
  });
});

describe('moving a property', () => {
  async function makeProperty(parent: string, key = 'url') {
    const [row] = await db
      .insert(properties)
      .values({
        projectId: parent,
        key,
        value: 'x',
        createdBy: writer.id,
        teamOverride: parent === source,
      })
      .returning();
    return row!;
  }

  it('moves and clears overrides', async () => {
    const property = await makeProperty(source);
    await override('property', property.id);
    const response = await move('properties', property.id);
    expect(response.status).toBe(200);
    expect(propertySchema.parse(await response.json())).toMatchObject({
      projectId: destination,
      teamOverride: false,
    });
    expect(await overrides(property.id)).toEqual([]);
    expect(await audited('property.move', property.id)).toHaveLength(1);
  });

  it('repeats the key only with the explicit flag', async () => {
    const property = await makeProperty(source);
    await makeProperty(destination);
    const response = await request(`/properties/${property.id}/move`, writer, 'POST', {
      projectId: destination,
      allowDuplicateKey: true,
    });
    expect(response.status).toBe(200);
    expect(
      await db.select().from(properties).where(eq(properties.projectId, destination)),
    ).toHaveLength(2);
  });

  it('stops when the destination already has the key', async () => {
    const property = await makeProperty(source);
    await makeProperty(destination);
    await expectError(await move('properties', property.id), 409, 'CONFLICT');
    const [stored] = await db.select().from(properties).where(eq(properties.id, property.id));
    expect(stored?.projectId).toBe(source);
  });
});

describe('moving an asset link', () => {
  it('clears the source cover and audits', async () => {
    const link = await makeLink();
    await db.update(projectAssets).set({ teamOverride: true }).where(eq(projectAssets.id, link.id));
    await override('asset_link', link.id);
    await db.update(projects).set({ coverLinkId: link.id }).where(eq(projects.id, source));
    const response = await move('project-assets', link.id);
    expect(response.status).toBe(200);
    expect(projectAssetSchema.parse(await response.json())).toMatchObject({
      projectId: destination,
      teamOverride: false,
    });
    const [project] = await db.select().from(projects).where(eq(projects.id, source));
    expect(project?.coverLinkId).toBeNull();
    expect(await overrides(link.id)).toEqual([]);
    expect(await audited('asset.move', link.id)).toHaveLength(1);
  });
  it('refuses a task-owned asset: it only moves with its task', async () => {
    const task = await makeTask();
    const link = await makeLink();
    await db
      .update(projectAssets)
      .set({ projectId: null, taskId: task.id })
      .where(eq(projectAssets.id, link.id));
    await expectError(
      await move('project-assets', link.id, writer, source),
      400,
      'INVALID_REFERENCE',
    );
    await expectError(await move('project-assets', link.id), 409, 'CONFLICT');
    expect(
      await db.select().from(projectAssets).where(eq(projectAssets.id, link.id)),
    ).toMatchObject([{ projectId: null, taskId: task.id }]);
    expect(await audited('asset.move', link.id)).toEqual([]);
  });

  it('refuses when the file is already in the destination', async () => {
    const link = await makeLink();
    await db
      .insert(projectAssets)
      .values({ projectId: destination, assetId: link.assetId, createdBy: writer.id });
    await expectError(await move('project-assets', link.id), 409, 'CONFLICT');
    const [stored] = await db.select().from(projectAssets).where(eq(projectAssets.id, link.id));
    expect(stored?.projectId).toBe(source);
  });
});
