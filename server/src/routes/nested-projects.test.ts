import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  notesSchema,
  projectAssetsSchema,
  projectDetailSchema,
  projectsSchema,
  propertiesSchema,
  tasksSchema,
} from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { assets, projectAssets, projects } from '../db/schema';
import { seedProjectAccess } from '../test/project-access';
import { apiRequest, createActor, expectError } from '../test/http';
import { assertEmptyDb, resetDb } from '../test/db';

type Actor = Awaited<ReturnType<typeof createActor>>;
const db = getDb();
const app = createApp();
const request = (path: string, who: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data });

let writer: Actor;
let parentOnly: Actor;
let parent: string;
let child: string;
let other: string;

async function project(name: string, people: Parameters<typeof seedProjectAccess>[1]) {
  const [row] = await db.insert(projects).values({ name }).returning();
  await seedProjectAccess(row!.id, people);
  return row!.id;
}
const setParent = (id: string, parentId: string | null, who = writer) =>
  request(`/projects/${id}`, who, 'PATCH', { parentId });

beforeAll(assertEmptyDb);
beforeEach(async () => {
  writer = await createActor();
  parentOnly = await createActor();
  parent = await project('Parent', [writer, { ...parentOnly, level: 'write' }]);
  child = await project('Child', [writer]);
  other = await project('Other', [writer]);
});
afterEach(resetDb);
afterAll(async () => {
  await getSql().end();
});

describe('nesting rules', () => {
  it('keeps one level and needs write on both projects', async () => {
    expect((await setParent(child, parent)).status).toBe(200);
    await expectError(await setParent(other, child), 400, 'INVALID_PARENT');
    await expectError(await setParent(parent, other), 400, 'INVALID_PARENT');
    await expectError(await setParent(other, other), 400, 'INVALID_PARENT');
    const reader = await createActor();
    await seedProjectAccess(parent, [{ ...reader, level: 'read' }]);
    await seedProjectAccess(other, [reader]);
    await expectError(await setParent(other, parent, reader), 403, 'FORBIDDEN');
    expect((await setParent(child, null)).status).toBe(200);
  });

  it('frees children when the parent is deleted and does not cascade status', async () => {
    const admin = await createActor({ isAdmin: true });
    await seedProjectAccess(parent, [admin]);
    await setParent(child, parent);
    await request(`/projects/${parent}`, writer, 'PATCH', { status: 'archived' });
    const after = projectDetailSchema.parse(
      await (await request(`/projects/${child}`, writer)).json(),
    );
    expect(after.status).toBe('planned');
    expect((await request(`/projects/${parent}`, admin, 'DELETE')).status).toBe(204);
    const [row] = await db.select().from(projects).where(eq(projects.id, child));
    expect(row?.parentId).toBeNull();
  });

  it('never names a parent the reader cannot see', async () => {
    const childOnly = await createActor();
    await seedProjectAccess(child, [childOnly]);
    await setParent(child, parent);
    const hidden = projectDetailSchema.parse(
      await (await request(`/projects/${child}`, childOnly)).json(),
    );
    expect(hidden.parent).toBeNull();
    const shown = projectsSchema.parse(await (await request('/projects', writer)).json());
    expect(shown.items.find((row) => row.id === child)?.parent).toEqual({
      id: parent,
      name: 'Parent',
    });
  });
});

describe('child items in the parent views', () => {
  beforeEach(async () => {
    await setParent(child, parent);
    const task = (await (
      await request(`/projects/${child}/tasks`, writer, 'POST', { title: 'Child task' })
    ).json()) as { id: string };
    await request(`/projects/${child}/notes`, writer, 'POST', { body: 'Child note' });
    await request(`/projects/${child}/notes`, writer, 'POST', {
      body: 'Child task note',
      taskId: task.id,
    });
    await request(`/projects/${child}/properties`, writer, 'POST', { key: 'child', value: 'one' });
    const [asset] = await db
      .insert(assets)
      .values({
        kind: 'link',
        status: 'ready',
        name: 'Child link',
        uploadedBy: writer.id,
        url: 'https://example.com',
      })
      .returning();
    await db
      .insert(projectAssets)
      .values({ projectId: child, assetId: asset!.id, createdBy: writer.id });
  });

  const lists = async (who: Actor, suffix: string) => ({
    tasks: tasksSchema.parse(
      await (await request(`/projects/${parent}/tasks${suffix}`, who)).json(),
    ).items,
    notes: notesSchema.parse(
      await (await request(`/projects/${parent}/notes${suffix}`, who)).json(),
    ).items,
    properties: propertiesSchema.parse(
      await (await request(`/projects/${parent}/properties${suffix}`, who)).json(),
    ).items,
    assets: projectAssetsSchema.parse(
      await (await request(`/projects/${parent}/assets${suffix}`, who)).json(),
    ).items,
  });

  it('includes children only on request and names their project', async () => {
    const without = await lists(writer, '');
    expect([without.tasks, without.notes, without.properties, without.assets].flat()).toEqual([]);
    const withChildren = await lists(writer, '?includeChildren=true');
    expect(withChildren.tasks.map((row) => row.projectName)).toEqual(['Child']);
    expect(withChildren.notes.map((row) => row.projectName)).toEqual(['Child', 'Child']);
    expect(withChildren.properties.map((row) => row.projectName)).toEqual(['Child']);
    expect(withChildren.assets.map((row) => row.projectName)).toEqual(['Child']);
  });

  it('reading a parent grants nothing on its children', async () => {
    const included = await lists(parentOnly, '?includeChildren=true');
    expect([included.tasks, included.notes, included.properties, included.assets].flat()).toEqual(
      [],
    );
    const detail = projectDetailSchema.parse(
      await (await request(`/projects/${parent}`, parentOnly)).json(),
    );
    expect(detail.childCount).toBe(0);
  });
});
