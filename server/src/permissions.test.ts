import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  adminProjectsSchema,
  PRIVATE_TEAM_NAME,
  projectDetailSchema,
  projectTeamsSchema,
  projectsSchema,
  teamsSchema,
  type Me,
} from 'shared';

import { createApp } from './app';
import { canProject, projectLevel, visibleProjectsFilter } from './authz';
import { getDb, getSql } from './db/client';
import { auditLog, notifications, notes, projectTeams, projects, teams, users } from './db/schema';
import { apiRequest, createTeamActor, expectError as error } from './test/http';
import { assertEmptyDb, resetDb } from './test/db';
import { deleteProject } from './services/projects';

const db = getDb();
const app = createApp();
type Actor = { id: string; token: string; me: Me; team: string };
let actors: Record<'admin' | 'writer' | 'reader' | 'outsider' | 'disabled', Actor>;
let projectId: string;
let orphanId: string;
let initialized = false;
const actor = (isAdmin = false, status: 'active' | 'disabled' = 'active'): Promise<Actor> =>
  createTeamActor({ isAdmin, status });
const request = (path: string, who?: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who?.token, data });
const member = (who: Actor, level?: 'read' | 'write') => ({
  teamId: who.team,
  ...(level ? { level } : {}),
});
const put = (teamList: unknown[], who = actors.writer, id = projectId, admin = false) =>
  request(`${admin ? '/admin' : ''}/projects/${id}/teams`, who, 'PUT', { teams: teamList });
beforeAll(async () => {
  await assertEmptyDb();
  await db.execute(sql`create schema authz_fixture`);
  initialized = true;
});
beforeEach(async () => {
  vi.stubEnv('APP_URL', 'http://localhost:5174');
  actors = {
    admin: await actor(true),
    writer: await actor(),
    reader: await actor(),
    outsider: await actor(),
    disabled: await actor(true, 'disabled'),
  };
  const [primary, orphan] = await db
    .insert(projects)
    .values([{ name: 'Primary' }, { name: 'Orphan' }])
    .returning();
  projectId = primary!.id;
  orphanId = orphan!.id;
  await db.insert(projectTeams).values([
    { projectId, teamId: actors.writer.team, level: 'write' },
    { projectId, teamId: actors.reader.team, level: 'read' },
    { projectId, teamId: actors.disabled.team, level: 'write' },
  ]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await resetDb();
});
afterAll(async () => {
  if (initialized) await db.execute(sql`drop schema authz_fixture cascade`);
  await getSql().end();
});

describe('explicit project access, independent of the admin flag', () => {
  it.each([
    ['admin', 'none'],
    ['writer', 'write'],
    ['reader', 'read'],
    ['outsider', 'none'],
    ['disabled', 'none'],
  ] as const)('%s has %s; SQL lists and details agree', async (key, expected) => {
    const who = actors[key];
    expect(await projectLevel(who.me, projectId)).toBe(expected);
    expect(await canProject(who.me, projectId, 'write')).toBe(expected === 'write');
    const filtered = await db
      .select({ id: projects.id })
      .from(projects)
      .where(visibleProjectsFilter(who.me));
    expect(filtered.map((row) => row.id)).toEqual(expected === 'none' ? [] : [projectId]);
    const response = await request(`/projects/${projectId}`, who);
    if (key === 'disabled') return error(response, 401, 'UNAUTHENTICATED');
    const list = projectsSchema.parse(await (await request('/projects', who)).json());
    expect(list.items.map((row) => row.id)).toEqual(expected === 'none' ? [] : [projectId]);
    if (expected === 'none') await error(response, 404, 'NOT_FOUND');
    else expect(projectDetailSchema.parse(await response.json()).myLevel).toBe(expected);
  });
  it('writers edit fields and access; readers get 403; non-member admins get 404', async () => {
    for (const key of ['writer', 'reader', 'admin'] as const) {
      const response = await request(`/projects/${projectId}`, actors[key], 'PATCH', {
        name: 'Edited',
        description: 'Description',
        status: 'active',
      });
      if (key === 'writer') expect(response.status).toBe(200);
      else
        await error(
          response,
          key === 'reader' ? 403 : 404,
          key === 'reader' ? 'FORBIDDEN' : 'NOT_FOUND',
        );
    }
    expect((await put([member(actors.writer), member(actors.reader, 'read')])).status).toBe(200);
    await error(await put([], actors.reader), 403, 'FORBIDDEN');
    await error(await put([], actors.admin), 404, 'NOT_FOUND');
  });
  it('admin membership at read grants no project-write powers; deletion still requires the flag', async () => {
    await put([member(actors.writer), member(actors.reader, 'read'), member(actors.admin, 'read')]);
    expect(await projectLevel(actors.admin.me, projectId)).toBe('read');
    await error(
      await request(`/projects/${projectId}`, actors.admin, 'PATCH', { name: 'Denied' }),
      403,
      'FORBIDDEN',
    );
    for (const who of [actors.writer, actors.reader])
      await error(await request(`/projects/${projectId}`, who, 'DELETE'), 403, 'FORBIDDEN');
    await error(await request(`/projects/${orphanId}`, actors.admin, 'DELETE'), 404, 'NOT_FOUND');
    expect((await request(`/projects/${projectId}`, actors.admin, 'DELETE')).status).toBe(204);
    expect(
      await db.select().from(projectTeams).where(eq(projectTeams.projectId, projectId)),
    ).toEqual([]);
  });
  it('denied project deletion leaves rows, grants and audit unchanged at both boundaries', async () => {
    const before = {
      projects: await db.select().from(projects),
      grants: await db.select().from(projectTeams),
      audit: await db.select().from(auditLog),
    };
    await error(
      await request(`/projects/${projectId}`, undefined, 'DELETE'),
      401,
      'UNAUTHENTICATED',
    );
    await error(
      await request(`/projects/${projectId}`, actors.disabled, 'DELETE'),
      401,
      'UNAUTHENTICATED',
    );
    await error(await request(`/projects/${projectId}`, actors.admin, 'DELETE'), 404, 'NOT_FOUND');
    for (const who of [actors.reader, actors.writer]) {
      await error(await request(`/projects/${projectId}`, who, 'DELETE'), 403, 'FORBIDDEN');
      await expect(deleteProject(who.me, projectId)).rejects.toMatchObject({ status: 403 });
    }
    expect(await db.select().from(projects)).toEqual(before.projects);
    expect(await db.select().from(projectTeams)).toEqual(before.grants);
    expect(await db.select().from(auditLog)).toEqual(before.audit);
  });

  it('readable team lists are no-store; unauthenticated routes require a session', async () => {
    const response = await request(`/projects/${projectId}/teams`, actors.reader);
    expect(response.status).toBe(200);
    expect(projectTeamsSchema.parse(await response.json()).items).toHaveLength(3);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    for (const method of ['GET', 'PUT'])
      await error(
        await request(
          `/projects/${projectId}/teams`,
          undefined,
          method,
          method === 'PUT' ? { teams: [] } : undefined,
        ),
        401,
        'UNAUTHENTICATED',
      );
  });
  it('defaults every omitted level to write and notifies additions only, excluding the actor', async () => {
    const list = [member(actors.writer), member(actors.outsider), member(actors.admin)];
    const response = await put(list);
    expect(
      projectTeamsSchema.parse(await response.json()).items.every((row) => row.level === 'write'),
    ).toBe(true);
    await put(list.map((row) => ({ ...row, level: 'write' })));
    expect((await db.select().from(notifications)).map((row) => row.userId).sort()).toEqual(
      [actors.outsider.id, actors.admin.id].sort(),
    );
    expect(
      (await db.select().from(auditLog).where(eq(auditLog.action, 'project.teams'))).map(
        (row) => row.meta,
      ),
    ).toEqual([{ ids: list.map((row) => row.teamId) }, { ids: list.map((row) => row.teamId) }]);
  });
  it('revokes own personal items, search hits and notifications immediately', async () => {
    await put([member(actors.writer), member(actors.outsider)]);
    const response = await request(`/projects/${projectId}/notes`, actors.outsider, 'POST', {
      body: 'Unique revocation text',
    });
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    expect((await request(`/notes/${id}`, actors.outsider, 'PATCH', { teams: [] })).status).toBe(
      200,
    );
    expect((await request(`/notes/${id}`, actors.outsider)).status).toBe(200);
    await put([member(actors.writer)]);
    await error(await request(`/notes/${id}`, actors.outsider), 404, 'NOT_FOUND');
    expect(await (await request('/notifications', actors.outsider)).json()).toMatchObject({
      items: [],
      unreadCount: 0,
    });
    const search = await (await request('/search?q=Unique', actors.outsider)).json();
    expect(JSON.stringify(search)).not.toContain(id);
  });
  it('keeps at least one team and gives admins no implicit access', async () => {
    await error(await put([]), 400, 'VALIDATION_ERROR');
    expect((await put([member(actors.outsider)])).status).toBe(200);
    expect(await projectLevel(actors.writer.me, projectId)).toBe('none');
    expect(await projectLevel(actors.admin.me, projectId)).toBe('none');
  });
  it('validates existing unique ids and read/write levels atomically', async () => {
    const before = await db.select().from(projectTeams);
    await error(await put([{ teamId: randomUUID() }]), 400, 'INVALID_REFERENCE');
    for (const list of [
      [member(actors.reader), member(actors.reader)],
      [{ teamId: 'bad' }],
      [{ ...member(actors.reader), extra: true }],
      [{ teamId: actors.reader.team, level: 'manage' }],
    ])
      await error(await put(list), 400, 'VALIDATION_ERROR');
    await error(
      await request(`/projects/${projectId}/teams`, actors.writer, 'PUT', {
        teams: [member(actors.writer)],
        extra: true,
      }),
      400,
      'VALIDATION_ERROR',
    );
    expect(await db.select().from(projectTeams)).toEqual(before);
    expect(await db.select().from(auditLog)).toEqual([]);
  });
  it('item overrides apply even to an admin with project access', async () => {
    await put([member(actors.writer), member(actors.reader, 'read'), member(actors.admin)]);
    const response = await request(`/projects/${projectId}/notes`, actors.writer, 'POST', {
      body: 'Restricted text',
    });
    const { id } = (await response.json()) as { id: string };
    expect(
      (
        await request(`/notes/${id}`, actors.writer, 'PATCH', {
          teams: [member(actors.reader, 'write')],
        })
      ).status,
    ).toBe(200);
    await error(await request(`/notes/${id}`, actors.admin), 404, 'NOT_FOUND');
    // One entry for the default team set at creation, one for the explicit change.
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'item.teams'));
    expect(audits.filter((entry) => entry.resourceId === id)).toHaveLength(2);
    expect(audits.at(-1)).toMatchObject({ resourceId: id, meta: { ids: [actors.reader.team] } });
    // The item level comes from the override, even above the project level.
    expect(
      (await request(`/notes/${id}`, actors.reader, 'PATCH', { body: 'Shared edit' })).status,
    ).toBe(200);
  });
});

describe('administrative project inventory and recovery', () => {
  it('requires the admin flag, not UI mode, on both endpoints', async () => {
    for (const who of [actors.writer, actors.reader, actors.outsider]) {
      await error(await request('/admin/projects', who), 403, 'FORBIDDEN');
      await error(await put([], who, orphanId, true), 403, 'FORBIDDEN');
    }
    await error(await request('/admin/projects'), 401, 'UNAUTHENTICATED');
    await error(await put([], actors.disabled, orphanId, true), 401, 'UNAUTHENTICATED');
    await error(
      await put([member(actors.admin)], actors.admin, randomUUID(), true),
      404,
      'NOT_FOUND',
    );
  });
  it('lists all project metadata/access without items or cover ids and audits the read', async () => {
    await db.insert(notes).values({
      projectId,
      body: 'Secret content',
      teamOverride: true,
      createdBy: actors.writer.id,
    });
    const response = await request('/admin/projects', actors.admin);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const data = adminProjectsSchema.parse(await response.json());
    expect(data.items.map((row) => row.id).sort()).toEqual([projectId, orphanId].sort());
    expect(data.items.find((row) => row.id === orphanId)!.teams).toEqual([]);
    expect(data.items.find((row) => row.id === projectId)!.teams).toHaveLength(3);
    expect(JSON.stringify(data)).not.toMatch(/Secret content|cover|assetId|notes/);
    expect(await db.select().from(auditLog)).toMatchObject([
      {
        actorId: actors.admin.id,
        action: 'project.admin_list',
        resourceId: null,
        meta: { ids: expect.arrayContaining([projectId, orphanId]) },
      },
    ]);
    await error(await request(`/projects/${projectId}/notes`, actors.admin), 404, 'NOT_FOUND');
  });
  it('lists projects newest first with each project teams in name order from one batched read', async () => {
    await db
      .update(projects)
      .set({ updatedAt: new Date('2026-01-04T00:00:00.000Z') })
      .where(eq(projects.id, projectId));
    await db
      .update(projects)
      .set({ updatedAt: new Date('2026-01-02T00:00:00.000Z') })
      .where(eq(projects.id, orphanId));
    const [older, newer] = await db
      .insert(projects)
      .values([
        { name: 'Zeta project', updatedAt: new Date('2026-01-01T00:00:00.000Z') },
        { name: 'Alpha project', updatedAt: new Date('2026-01-03T00:00:00.000Z') },
      ])
      .returning();
    const grants = await db
      .insert(teams)
      .values([{ name: 'zeta-team' }, { name: 'alpha-team' }, { name: 'middle-team' }])
      .returning();
    const teamId = (name: string) => grants.find((team) => team.name === name)!.id;
    await db.insert(projectTeams).values([
      { projectId: newer!.id, teamId: teamId('zeta-team'), level: 'read' },
      { projectId: newer!.id, teamId: teamId('alpha-team'), level: 'write' },
      { projectId: newer!.id, teamId: teamId('middle-team'), level: 'read' },
      { projectId: older!.id, teamId: teamId('zeta-team'), level: 'write' },
    ]);

    const data = adminProjectsSchema.parse(
      await (await request('/admin/projects', actors.admin)).json(),
    );
    expect(data.items.map((row) => row.id)).toEqual([projectId, newer!.id, orphanId, older!.id]);
    expect(data.items.find((row) => row.id === newer!.id)!.teams).toEqual([
      { id: teamId('alpha-team'), name: 'alpha-team', ownerName: null, level: 'write' },
      { id: teamId('middle-team'), name: 'middle-team', ownerName: null, level: 'read' },
      { id: teamId('zeta-team'), name: 'zeta-team', ownerName: null, level: 'read' },
    ]);
    expect(data.items.find((row) => row.id === older!.id)!.teams).toEqual([
      { id: teamId('zeta-team'), name: 'zeta-team', ownerName: null, level: 'write' },
    ]);
    expect(data.items.find((row) => row.id === orphanId)!.teams).toEqual([]);
  });
  it('adds the owner display name for an attached private team in the same batched read', async () => {
    await db.update(users).set({ name: 'Ada Lovelace' }).where(eq(users.id, actors.reader.id));
    const [own] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(eq(teams.ownerId, actors.reader.id));
    await db.insert(projectTeams).values([
      { projectId, teamId: own!.id, level: 'write' },
      { projectId: orphanId, teamId: own!.id, level: 'read' },
    ]);

    const data = adminProjectsSchema.parse(
      await (await request('/admin/projects', actors.admin)).json(),
    );
    const privateRows = data.items.flatMap((row) =>
      row.teams.filter((team) => team.id === own!.id).map((team) => [row.id, team] as const),
    );
    // One batched projection, same owner label for every project that already has the team.
    expect(privateRows.map(([id]) => id).sort()).toEqual([projectId, orphanId].sort());
    for (const [, team] of privateRows) {
      expect(team.name).toBe(PRIVATE_TEAM_NAME);
      expect(team.ownerName).toBe('Ada Lovelace');
    }
    expect(
      data.items.find((row) => row.id === projectId)!.teams.find((team) => team.id !== own!.id)
        ?.ownerName,
    ).toBeNull();
    // The ordinary directory still hides the private team of another user.
    const directory = teamsSchema.parse(
      await (await request('/teams', actors.writer)).json(),
    ).items;
    expect(directory.map((team) => team.id)).not.toContain(own!.id);
  });

  it('keeps the 200-team cap per project when the read is batched', async () => {
    const inserted = await db
      .insert(teams)
      .values(
        Array.from({ length: 205 }, (_, index) => ({
          name: `team-${String(index).padStart(3, '0')}`,
        })),
      )
      .returning();
    await db.insert(projectTeams).values(
      inserted.map((team, index) => ({
        projectId: orphanId,
        teamId: team.id,
        level: index % 2 ? ('read' as const) : ('write' as const),
      })),
    );

    const data = adminProjectsSchema.parse(
      await (await request('/admin/projects', actors.admin)).json(),
    );
    const listed = data.items.find((row) => row.id === orphanId)!.teams;
    expect(listed).toHaveLength(200);
    expect(listed.map((team) => team.name)).toEqual(
      inserted
        .map((team) => team.name)
        .sort()
        .slice(0, 200),
    );
  });

  it('restores orphan access atomically, defaults to write, audits and notifies', async () => {
    const response = await put(
      [member(actors.admin), member(actors.outsider, 'read')],
      actors.admin,
      orphanId,
      true,
    );
    expect(response.status).toBe(200);
    expect(projectTeamsSchema.parse(await response.json()).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: actors.admin.team, level: 'write' }),
        expect.objectContaining({ id: actors.outsider.team, level: 'read' }),
      ]),
    );
    expect((await request(`/projects/${orphanId}`, actors.admin)).status).toBe(200);
    expect(await db.select().from(auditLog)).toMatchObject([
      {
        action: 'project.teams',
        resourceId: orphanId,
        meta: { ids: [actors.admin.team, actors.outsider.team] },
      },
    ]);
    expect(await db.select().from(notifications)).toMatchObject([
      { userId: actors.outsider.id, actorId: actors.admin.id },
    ]);
    await error(
      await put([{ teamId: actors.outsider.team, level: 'manage' }], actors.admin, orphanId, true),
      400,
      'VALIDATION_ERROR',
    );
  });
  it.each([false, true])(
    'audit failure rolls back access, notifications and timestamps (admin=%s)',
    async (administrative) => {
      const before = await db.select().from(projectTeams);
      const projectBefore = await db.select().from(projects);
      await db.execute(
        sql`create function authz_fixture.reject_audit() returns trigger language plpgsql as $$ begin raise exception 'test audit failure'; end $$`,
      );
      await db.execute(
        sql`create trigger authz_fixture_reject_audit before insert on audit_log for each row execute function authz_fixture.reject_audit()`,
      );
      try {
        await error(
          await put(
            [member(actors.outsider)],
            administrative ? actors.admin : actors.writer,
            projectId,
            administrative,
          ),
          500,
          'INTERNAL_ERROR',
        );
        await error(await request('/admin/projects', actors.admin), 500, 'INTERNAL_ERROR');
        expect(await db.select().from(projectTeams)).toEqual(before);
        expect(await db.select().from(projects)).toEqual(projectBefore);
        expect(await db.select().from(notifications)).toEqual([]);
      } finally {
        await db.execute(sql`drop trigger authz_fixture_reject_audit on audit_log`);
        await db.execute(sql`drop function authz_fixture.reject_audit()`);
      }
    },
  );
});

describe('removed access model', () => {
  it('rejects removed roles, levels, groups, project shares and ownership fields', async () => {
    await error(await request('/groups', actors.admin), 404, 'NOT_FOUND');
    await error(
      await request(`/shares?resourceType=note&resourceId=${projectId}`, actors.writer),
      404,
      'NOT_FOUND',
    );
    await error(await request(`/projects/${projectId}/members`, actors.writer), 404, 'NOT_FOUND');
    for (const field of ['ownerId', 'teamGroupId'])
      await error(
        await request('/projects', actors.writer, 'POST', {
          name: 'Invalid',
          [field]: actors.writer.id,
        }),
        400,
        'VALIDATION_ERROR',
      );
    await error(
      await request('/users', actors.admin, 'POST', {
        email: 'legacy@permissions.invalid',
        role: 'member',
      }),
      400,
      'VALIDATION_ERROR',
    );
    await error(
      await request(`/users/${actors.writer.id}`, actors.admin, 'PATCH', { role: 'admin' }),
      400,
      'VALIDATION_ERROR',
    );
    await error(
      await request('/projects', actors.writer, 'POST', {
        name: 'Invalid',
        members: [{ userId: actors.reader.id, level: 'write' }],
      }),
      400,
      'VALIDATION_ERROR',
    );
    expect(await db.select().from(projects)).toHaveLength(2);
  });
});
