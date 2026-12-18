import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  projectDetailSchema,
  projectsSchema,
  type TeamGrantInput,
  type ProjectStatus,
} from 'shared';
import { createApp } from './app';
import { getDb, getSql } from './db/client';
import { auditLog, projects } from './db/schema';
import { seedTeam } from './test/project-access';
import { apiRequest, createTeamActor, expectError as error } from './test/http';
import { assertEmptyDb, resetDb } from './test/db';
const db = getDb();
const app = createApp();
const fixture = (isAdmin = false) =>
  createTeamActor({
    isAdmin,
    values: { name: isAdmin ? 'Admin user' : 'Normal user', lastLoginAt: new Date() },
  });
const request = (path: string, method = 'GET', token?: string, data?: unknown) =>
  apiRequest(app, path, { method, token, data });
async function createProject(
  actor: string,
  input: {
    name: string;
    status?: ProjectStatus;
    teams?: TeamGrantInput[];
  },
) {
  const response = await request('/projects', 'POST', actor, input);
  expect(response.status).toBe(201);
  return projectDetailSchema.parse(await response.json());
}
beforeAll(async () => {
  await assertEmptyDb();
});
beforeEach(() => {
  vi.stubEnv('APP_URL', 'http://localhost:5174');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

it('has no client collection or detail routes', async () => {
  const member = await fixture();
  for (const path of ['/clients', `/clients/${member.id}`])
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE'])
      await error(
        await request(path, method, member.token, method === 'GET' ? undefined : { name: 'X' }),
        404,
        'NOT_FOUND',
      );
});

describe('projects', () => {
  it('creates without an owner or clients and keeps the creation actor in audit', async () => {
    const member = await fixture();
    const created = await createProject(member.token, { name: 'Prismage' });
    expect(created).toEqual({
      id: expect.any(String),
      name: 'Prismage',
      status: 'planned',
      description: null,
      myLevel: 'write',
      childCount: 0,
      cover: null,
      parent: null,
      todoCount: 0,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(created).not.toHaveProperty('owner');
    expect(created).not.toHaveProperty('ownerId');
    expect(created).not.toHaveProperty('teamGroup');
    expect(created).not.toHaveProperty('clients');
    expect(
      await db.select().from(auditLog).where(eq(auditLog.action, 'project.create')),
    ).toMatchObject([
      {
        actorId: member.id,
        resourceId: created.id,
        meta: { fields: ['name'] },
      },
    ]);
  });
  it('lists explicit project membership and hides unlisted users including admins', async () => {
    const admin = await fixture(true);
    const member = await fixture();
    const outsider = await fixture();
    const other = await fixture();
    const own = await createProject(member.token, { name: 'Own' });
    const hidden = await createProject(admin.token, { name: 'Hidden' });
    expect(
      projectsSchema
        .parse(await (await request('/projects', 'GET', member.token)).json())
        .items.map((project) => project.id),
    ).toEqual([own.id]);
    for (const method of ['GET', 'PATCH', 'DELETE'])
      await error(
        await request(
          `/projects/${hidden.id}`,
          method,
          member.token,
          method === 'PATCH' ? { name: 'X' } : undefined,
        ),
        404,
        'NOT_FOUND',
      );
    for (const who of [outsider, other])
      expect(
        projectsSchema.parse(await (await request('/projects', 'GET', who.token)).json()).items,
      ).toEqual([]);
    await error(await request(`/projects/${own.id}`, 'GET', admin.token), 404, 'NOT_FOUND');
    expect(
      projectsSchema.parse(await (await request('/projects', 'GET', admin.token)).json()).items,
    ).toHaveLength(1);
    await createProject(other.token, { name: 'Allowed' });
  });
  it('explicit writers can update fields but not delete; listed admins can delete', async () => {
    const creator = await fixture();
    const manager = await fixture();
    const admin = await fixture(true);
    const project = await createProject(creator.token, {
      name: 'Shared',
      teams: [{ teamId: await seedTeam([creator, manager, admin]) }],
    });
    for (const who of [creator, manager, admin]) {
      const response = await request(`/projects/${project.id}`, 'PATCH', who.token, {
        status: 'active',
      });
      expect(response.status).toBe(200);
      const updated = projectDetailSchema.parse(await response.json());
      expect(updated.status).toBe('active');
      expect(updated).not.toHaveProperty('clients');
    }
    await error(
      await request(`/projects/${project.id}`, 'DELETE', manager.token),
      403,
      'FORBIDDEN',
    );
    expect((await request(`/projects/${project.id}`, 'DELETE', admin.token)).status).toBe(204);
    await error(await request(`/projects/${project.id}`, 'GET', creator.token), 404, 'NOT_FOUND');
    const events = await db.select().from(auditLog);
    expect(events.some((event) => event.action === 'project.update')).toBe(true);
    expect(events.find((event) => event.action === 'project.delete')).toMatchObject({
      actorId: admin.id,
      resourceId: project.id,
    });
  });
  it('rejects removed client fields on project creation and update', async () => {
    const member = await fixture();
    const project = await createProject(member.token, { name: 'Prismage' });
    await error(
      await request('/projects', 'POST', member.token, { name: 'X', clientIds: [] }),
      400,
      'VALIDATION_ERROR',
    );
    await error(
      await request(`/projects/${project.id}`, 'PATCH', member.token, {
        name: 'Not applied',
        clientIds: [],
      }),
      400,
      'VALIDATION_ERROR',
    );
    expect(await db.select({ name: projects.name }).from(projects)).toEqual([{ name: 'Prismage' }]);
  });
  it('filters by status and literal text; sorts by last update without clients', async () => {
    const member = await fixture();
    const older = await createProject(member.token, { name: 'Alpha' });
    const newer = await createProject(member.token, { name: 'Beta' });
    await request(`/projects/${older.id}`, 'PATCH', member.token, { status: 'active' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await request(`/projects/${newer.id}`, 'PATCH', member.token, { status: 'on_hold' });
    const list = async (query: string) =>
      projectsSchema.parse(await (await request(`/projects?${query}`, 'GET', member.token)).json())
        .items;
    const listed = await list('');
    expect(listed.map((item) => item.name)).toEqual(['Beta', 'Alpha']);
    for (const item of listed) expect(item).not.toHaveProperty('clients');
    expect((await list('status=active')).map((item) => item.id)).toEqual([older.id]);
    expect((await list('q=alp')).map((item) => item.id)).toEqual([older.id]);
    for (const query of [
      'status=nope',
      'unknown=1',
      'q=',
      `clientId=${member.id}`,
      `ownerId=${member.id}`,
      `teamGroupId=${member.id}`,
    ])
      await error(
        await request(`/projects?${query}`, 'GET', member.token),
        400,
        'VALIDATION_ERROR',
      );
    await error(
      await request('/projects/not-a-uuid', 'GET', member.token),
      400,
      'VALIDATION_ERROR',
    );
  });
  it('rejects malformed and unknown creation fields', async () => {
    const member = await fixture();
    for (const input of [
      { name: '' },
      { name: 'X', status: 'unknown' },
      { name: 'X', extra: true },
    ])
      await error(await request('/projects', 'POST', member.token, input), 400, 'VALIDATION_ERROR');
    expect(await db.select().from(projects)).toEqual([]);
  });
});
