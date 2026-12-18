import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createdTokenSchema, IDENTITY_KIND_HEADER } from 'shared';

import { createApp } from './app';
import { getDb, getSql } from './db/client';
import { apiTokens, auditLog, sessions, teamMembers, teams, users } from './db/schema';
import { createSession } from './lib/session';
import { login } from './services/auth';
import { decideDevice, pollDevice, startDevice } from './services/device';
import { passwordLogin, resetPasswordLoginLimits } from './services/password-login';
import { meDto } from './services/users';
import { apiRequest, createActor, createTeamActor, expectError } from './test/http';
import { assertEmptyDb, resetDb } from './test/db';

const db = getDb();
const app = createApp();
const OPT_IN = { [IDENTITY_KIND_HEADER]: '1' };
type Cookie = { cookie: string };
type Auth = Cookie | string;

/** Cookie actors get CSRF headers; a string is a bearer token and never carries a cookie. */
const call = (
  path: string,
  auth: Auth,
  {
    method = 'GET',
    data,
    headers = {},
  }: { method?: string; data?: unknown; headers?: Record<string, string> } = {},
) =>
  apiRequest(app, path, {
    method,
    data,
    csrf: typeof auth !== 'string',
    headers: {
      ...headers,
      ...(typeof auth === 'string' ? { Authorization: `Bearer ${auth}` } : { Cookie: auth.cookie }),
    },
  });
const admin = () =>
  createActor({ isAdmin: true, values: { name: 'Admin', lastLoginAt: new Date() } });
const person = () => createTeamActor({ values: { name: 'Member', lastLoginAt: new Date() } });

async function createService(by: Auth, name = 'Build bot') {
  const response = await call('/users', by, {
    method: 'POST',
    data: { kind: 'service', name },
    headers: OPT_IN,
  });
  expect(response.status).toBe(201);
  return (await response.json()) as { id: string; email: string; status: string };
}
async function issue(by: Auth, id: string, data: unknown = { name: 'ci', scope: 'write' }) {
  return call(`/users/${id}/tokens`, by, { method: 'POST', data });
}
async function issueToken(by: Cookie, id: string, scope: 'read' | 'write' = 'write') {
  const response = await issue(by, id, { name: 'ci', scope });
  expect(response.status).toBe(201);
  return createdTokenSchema.parse(await response.json()).token;
}
const patchUser = (by: Auth, id: string, data: unknown) =>
  call(`/users/${id}`, by, { method: 'PATCH', data, headers: OPT_IN });
async function personalToken(who: Cookie) {
  const response = await call('/tokens', who, {
    method: 'POST',
    data: { name: 'mine', scope: 'write', expiresInDays: 30 },
  });
  return createdTokenSchema.parse(await response.json()).token;
}
const row = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;

beforeAll(async () => {
  await assertEmptyDb();
});
beforeEach(() => {
  vi.stubEnv('APP_URL', 'http://localhost:5174');
  vi.stubEnv('PASSWORD_LOGIN_ENABLED', 'true');
  vi.stubEnv('GOOGLE_CLIENT_ID', 'mock-client-id');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'mock-client-secret');
  vi.stubEnv('INITIAL_ADMIN_EMAIL', 'bootstrap@service-test.invalid');
  resetPasswordLoginLimits();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

describe('creation', () => {
  it('creates an active service identity with no credential, private team or membership', async () => {
    const boss = await admin();
    const created = await createService(boss);
    expect(created).toMatchObject({
      identityKind: 'service',
      status: 'active',
      isAdmin: false,
      name: 'Build bot',
      googleSub: null,
      lastLoginAt: null,
      email: `service-${created.id}@agents.invalid`,
    });
    expect(created).not.toHaveProperty('token');
    expect(created).not.toHaveProperty('passwordHash');
    expect(await db.select().from(teams).where(eq(teams.ownerId, created.id))).toEqual([]);
    expect(await db.select().from(teamMembers).where(eq(teamMembers.userId, created.id))).toEqual(
      [],
    );
    expect(await db.select().from(apiTokens).where(eq(apiTokens.userId, created.id))).toEqual([]);
    const [event] = await db.select().from(auditLog).where(eq(auditLog.resourceId, created.id));
    expect(event).toMatchObject({
      actorId: boss.id,
      action: 'user.invite',
      meta: { fields: ['name', 'kind'] },
    });
  });

  it('keeps the legacy invite body and response shape', async () => {
    const boss = await admin();
    const response = await call('/users', boss, {
      method: 'POST',
      data: { email: 'New.Person@Example.com', isAdmin: false },
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { id: string };
    expect(body).toMatchObject({ email: 'new.person@example.com', status: 'invited' });
    expect(body).not.toHaveProperty('identityKind');
    expect(await db.select().from(teams).where(eq(teams.ownerId, body.id))).toHaveLength(1);
  });

  it('is admin-only and rejects credential fields in the service body', async () => {
    const boss = await admin();
    const member = await person();
    await expectError(
      await call('/users', member, { method: 'POST', data: { kind: 'service', name: 'x' } }),
      403,
      'FORBIDDEN',
    );
    for (const data of [
      { kind: 'service' },
      { kind: 'service', name: ' ' },
      { kind: 'service', name: 'x', isAdmin: false },
      { kind: 'service', name: 'x', email: 'a@b.test' },
      { kind: 'service', name: 'x', password: 'secret-password' },
      { kind: 'service', name: 'x', identityKind: 'service' },
      { kind: 'person', email: 'a@b.test', isAdmin: false },
      { email: 'a@b.test', isAdmin: false, kind: 'service' },
    ])
      await expectError(
        await call('/users', boss, { method: 'POST', data }),
        400,
        'VALIDATION_ERROR',
      );
  });

  it('lets a bearer admin create but never mint the credential', async () => {
    const boss = await admin();
    const bearer = await personalToken(boss);
    const created = await createService(bearer);
    await expectError(await issue(bearer, created.id), 403, 'FORBIDDEN');
    expect(await db.select().from(apiTokens).where(eq(apiTokens.userId, created.id))).toEqual([]);
  });
});

describe('access', () => {
  it('has no access without a team and ordinary team ACL with one', async () => {
    const boss = await admin();
    const member = await person();
    const outsider = await person();
    const own = await call('/projects', member, { method: 'POST', data: { name: 'Shared' } });
    const shared = (await own.json()) as { id: string };
    const other = (await (
      await call('/projects', outsider, { method: 'POST', data: { name: 'Other' } })
    ).json()) as { id: string };
    const bossProject = (await (
      await call('/projects', boss, { method: 'POST', data: { name: 'Boss' } })
    ).json()) as { id: string };

    const agent = await createService(boss);
    const token = await issueToken(boss, agent.id);
    expect(((await (await call('/projects', token)).json()) as { items: unknown[] }).items).toEqual(
      [],
    );
    await expectError(await call(`/projects/${shared.id}`, token), 404, 'NOT_FOUND');
    // The creating admin's own projects stay out of reach.
    await expectError(await call(`/projects/${bossProject.id}`, token), 404, 'NOT_FOUND');
    await expectError(
      await call('/projects', token, { method: 'POST', data: { name: 'Mine' } }),
      403,
      'FORBIDDEN',
    );
    await expectError(await call('/admin/users', token), 403, 'FORBIDDEN');

    expect((await patchUser(boss, agent.id, { teamIds: [member.team] })).status).toBe(200);
    expect(await db.select().from(teams).where(eq(teams.ownerId, agent.id))).toEqual([]);
    expect((await call(`/projects/${shared.id}`, token)).status).toBe(200);
    const task = await call(`/projects/${shared.id}/tasks`, token, {
      method: 'POST',
      data: { title: 'Agent task', assigneeId: agent.id },
    });
    expect(task.status).toBe(201);
    await expectError(await call(`/projects/${other.id}`, token), 404, 'NOT_FOUND');
    await expectError(await call(`/admin/teams`, token), 403, 'FORBIDDEN');
  });

  it('assigns and mentions only through a shared normal team', async () => {
    const boss = await admin();
    const member = await person();
    const stranger = await person();
    const project = (await (
      await call('/projects', member, { method: 'POST', data: { name: 'P' } })
    ).json()) as { id: string };
    const agent = await createService(boss);
    await expectError(
      await call(`/projects/${project.id}/tasks`, member, {
        method: 'POST',
        data: { title: 'T', assigneeId: agent.id },
      }),
      409,
      'ASSIGNEE_CANNOT_READ',
    );
    const mentionable = async (who: Cookie) =>
      (
        (await (await call('/users/mentionable', who)).json()) as { items: { id: string }[] }
      ).items.map((user) => user.id);
    expect(await mentionable(member)).not.toContain(agent.id);
    await patchUser(boss, agent.id, { teamIds: [member.team] });
    expect(await mentionable(member)).toContain(agent.id);
    expect(await mentionable(stranger)).not.toContain(agent.id);
    const assigned = await call(`/projects/${project.id}/tasks`, member, {
      method: 'POST',
      data: { title: 'T', assigneeId: agent.id },
    });
    expect(assigned.status).toBe(201);
    await patchUser(boss, agent.id, { disabled: true });
    expect(await mentionable(member)).not.toContain(agent.id);
    await expectError(
      await call(`/projects/${project.id}/tasks`, member, {
        method: 'POST',
        data: { title: 'T2', assigneeId: agent.id },
      }),
      409,
      'ASSIGNEE_CANNOT_READ',
    );
  });
});

describe('lifecycle', () => {
  it('renames but rejects admin, email and password changes', async () => {
    const boss = await admin();
    const agent = await createService(boss);
    for (const data of [
      { isAdmin: true },
      { email: 'agent@example.com' },
      { password: 'long-enough-password' },
      { identityKind: 'person' },
      { name: 'ok', isAdmin: true },
    ])
      await expectError(await patchUser(boss, agent.id, data), 400, 'VALIDATION_ERROR');
    const token = await issueToken(boss, agent.id);
    await expectError(
      await call('/users/me', token, { method: 'PATCH', data: { name: 'Admin' } }),
      403,
      'FORBIDDEN',
    );
    expect(
      (await call('/users/me', token, { method: 'PATCH', data: { locale: 'it' } })).status,
    ).toBe(200);
    expect((await row(agent.id)).name).toBe('Build bot');
    const renamed = await patchUser(boss, agent.id, { name: 'Deploy bot', isAdmin: false });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ name: 'Deploy bot', email: agent.email });
    expect(await row(agent.id)).toMatchObject({
      isAdmin: false,
      passwordHash: null,
      email: agent.email,
      identityKind: 'service',
    });
  });

  it('revokes on disable and reactivates as active without restoring tokens', async () => {
    const boss = await admin();
    const agent = await createService(boss);
    const token = await issueToken(boss, agent.id);
    const read = await issueToken(boss, agent.id, 'read');
    expect((await call('/auth/me', token)).status).toBe(200);
    expect((await patchUser(boss, agent.id, { disabled: true })).status).toBe(200);
    await expectError(await call('/auth/me', token), 401, 'UNAUTHENTICATED');
    await expectError(await call('/auth/me', read), 401, 'UNAUTHENTICATED');
    expect(
      await db
        .select()
        .from(apiTokens)
        .where(and(eq(apiTokens.userId, agent.id), isNull(apiTokens.revokedAt))),
    ).toEqual([]);
    await expectError(await issue(boss, agent.id), 409, 'CONFLICT');

    const enabled = await patchUser(boss, agent.id, { disabled: false });
    expect(await enabled.json()).toMatchObject({ status: 'active' });
    await expectError(await call('/auth/me', token), 401, 'UNAUTHENTICATED');
    expect(await db.select().from(teams).where(eq(teams.ownerId, agent.id))).toEqual([]);
    expect(await db.select().from(teamMembers).where(eq(teamMembers.userId, agent.id))).toEqual([]);
    const fresh = await issueToken(boss, agent.id);
    expect((await call('/auth/me', fresh)).status).toBe(200);
    const actions = (await db.select().from(auditLog).where(eq(auditLog.resourceId, agent.id))).map(
      (event) => event.action,
    );
    expect(actions).toEqual(expect.arrayContaining(['user.disable', 'user.enable']));
  });
});

describe('issuance', () => {
  it('is cookie-only, admin-only, service-only and bounded to 1..365 days', async () => {
    const boss = await admin();
    const member = await person();
    const agent = await createService(boss);
    const response = await issue(boss, agent.id);
    expect(response.status).toBe(201);
    const created = createdTokenSchema.parse(await response.json());
    expect(created.token).toMatch(/^pmg_[A-Za-z0-9_-]{43}$/);
    const days = (Date.parse(created.expiresAt) - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(90);
    for (const expiresInDays of [1, 365])
      expect(
        (await issue(boss, agent.id, { name: 'x', scope: 'read', expiresInDays })).status,
      ).toBe(201);
    for (const expiresInDays of [0, 366, null, 1.5])
      await expectError(
        await issue(boss, agent.id, { name: 'x', scope: 'read', expiresInDays }),
        400,
        'VALIDATION_ERROR',
      );
    await expectError(await issue(member, agent.id), 403, 'FORBIDDEN');
    await expectError(await issue(member, member.id), 403, 'FORBIDDEN');
    await expectError(await issue(boss, member.id), 404, 'NOT_FOUND');
    await expectError(await issue(boss, boss.id), 404, 'NOT_FOUND');
    await expectError(await issue(await personalToken(boss), agent.id), 403, 'FORBIDDEN');
    // Bearer plus cookie is ambiguous, never an upgrade.
    const both = await apiRequest(app, `/users/${agent.id}/tokens`, {
      method: 'POST',
      data: { name: 'x', scope: 'read' },
      headers: { Cookie: boss.cookie, Authorization: `Bearer ${created.token}` },
    });
    expect(both.status).toBe(400);

    const listed = await call(`/users/${agent.id}/tokens`, boss);
    const text = await listed.text();
    expect(text).not.toContain(created.token);
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(created.token);
    // A service token cannot reach the cookie-only token routes or create identities.
    await expectError(await issue(created.token, agent.id), 403, 'FORBIDDEN');
    await expectError(await call('/tokens', created.token), 403, 'FORBIDDEN');
    await expectError(
      await call('/users', created.token, { method: 'POST', data: { kind: 'service', name: 'y' } }),
      403,
      'FORBIDDEN',
    );
  });

  it('never leaves a usable token when issuance races a disable', async () => {
    const boss = await admin();
    for (let round = 0; round < 8; round++) {
      const agent = await createService(boss, `racer ${round}`);
      const [issued, disabled] = await Promise.all([
        issue(boss, agent.id),
        patchUser(boss, agent.id, { disabled: true }),
      ]);
      expect(disabled.status).toBe(200);
      expect([201, 409]).toContain(issued.status);
      if (issued.status === 201) {
        const { token } = createdTokenSchema.parse(await issued.json());
        await expectError(await call('/auth/me', token), 401, 'UNAUTHENTICATED');
      }
      expect(
        await db
          .select()
          .from(apiTokens)
          .where(and(eq(apiTokens.userId, agent.id), isNull(apiTokens.revokedAt))),
      ).toEqual([]);
    }
  });

  it('revokes each token once when two disables race', async () => {
    const boss = await admin();
    const agent = await createService(boss);
    await issueToken(boss, agent.id);
    await issueToken(boss, agent.id);
    const results = await Promise.all([
      patchUser(boss, agent.id, { disabled: true }),
      patchUser(boss, agent.id, { disabled: true }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const revokes = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'auth.token_revoke'));
    expect(revokes).toHaveLength(2);
  });
});

describe('login paths', () => {
  it('rejects Google, password, session, device and maintenance credentials', async () => {
    const boss = await admin();
    const agent = await createService(boss);
    await expect(
      login({ sub: 'google-sub', email: agent.email, name: 'x', avatarUrl: null }),
    ).rejects.toMatchObject({ code: 'not_invited' });
    await expect(passwordLogin(agent.email, 'anything-at-all', '127.0.0.1')).rejects.toMatchObject({
      status: 401,
    });
    await expect(db.transaction((tx) => createSession(tx, agent.id))).rejects.toThrow();
    expect(await db.select().from(sessions).where(eq(sessions.userId, agent.id))).toEqual([]);

    const device = await startDevice('host');
    const userCode = device.userCode.replace('-', '');
    const agentMe = meDto(await row(agent.id));
    await expect(
      decideDevice(agentMe, userCode, { scope: 'write', expiresInDays: 30 }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(pollDevice(device.deviceCode)).rejects.toMatchObject({
      status: 400,
      code: 'authorization_pending',
    });

    const script = fileURLToPath(new URL('./db/set-password.ts', import.meta.url));
    const run = (email: string) =>
      promisify(execFile)(process.execPath, ['--import', 'tsx', script, email], {
        env: { ...process.env, PRISMAGE_NEW_PASSWORD: 'maintenance-password' },
      });
    await expect(run(agent.email)).rejects.toMatchObject({
      stderr: expect.stringContaining('No person account with this email'),
    });
    expect(await row(agent.id)).toMatchObject({ passwordHash: null, status: 'active' });
    const member = await person();
    await run(member.email);
    expect((await row(member.id)).passwordHash).not.toBeNull();
    expect(await row(agent.id)).toMatchObject({
      passwordHash: null,
      googleSub: null,
      lastLoginAt: null,
    });
  });
});

describe('marker negotiation', () => {
  it('emits identity markers only on opt-in, on every endpoint that returns users', async () => {
    const boss = await admin();
    const member = await person();
    const project = (await (
      await call('/projects', member, { method: 'POST', data: { name: 'P' } })
    ).json()) as { id: string };
    const agent = await createService(boss);
    await patchUser(boss, agent.id, { teamIds: [member.team] });
    const token = await issueToken(boss, agent.id);
    const task = (await (
      await call(`/projects/${project.id}/tasks`, token, {
        method: 'POST',
        data: { title: 'By agent', assigneeId: member.id },
      })
    ).json()) as { id: string };
    await call(`/tasks/${task.id}`, member, { method: 'PATCH', data: { assigneeId: agent.id } });
    const note = (await (
      await call(`/projects/${project.id}/notes`, token, {
        method: 'POST',
        data: { body: 'Agent note', taskId: task.id },
      })
    ).json()) as { id: string };
    const asset = await call(`/projects/${project.id}/assets`, token, {
      method: 'POST',
      data: { kind: 'link', name: 'Doc', url: 'https://example.com/doc', taskId: task.id },
    });
    expect(asset.status).toBe(201);
    // The agent's initial assignment notified the member, so the actor is the agent.
    const reads: [Auth, string][] = [
      [boss, '/admin/users'],
      [boss, '/users'],
      [member, '/users'],
      [member, '/users/mentionable'],
      [member, `/projects/${project.id}/tasks`],
      [member, `/tasks/${task.id}`],
      [member, '/tasks?assignee=all'],
      [member, `/projects/${project.id}/tasks/assignees`],
      [member, '/tasks/filter-options'],
      [member, `/projects/${project.id}/notes`],
      [member, `/notes/${note.id}`],
      [member, `/tasks/${task.id}/notes`],
      [member, `/projects/${project.id}/notes/filter-options`],
      [member, `/projects/${project.id}/assets`],
      [member, `/tasks/${task.id}/assets`],
      [boss, '/admin/teams'],
      [member, '/notifications'],
    ];
    const keys = (value: unknown, found = new Map<string, unknown[]>()) => {
      if (Array.isArray(value)) for (const item of value) keys(item, found);
      else if (value && typeof value === 'object')
        for (const [key, inner] of Object.entries(value)) {
          if (key === 'isService' || key === 'identityKind')
            found.set(key, [...(found.get(key) ?? []), inner]);
          keys(inner, found);
        }
      return found;
    };
    for (const [who, path] of reads) {
      const plain = await call(path, who);
      expect(plain.status, path).toBe(200);
      expect([...keys(await plain.json()).keys()], path).toEqual([]);
      const marked = await call(path, who, { headers: OPT_IN });
      const found = keys(await marked.json());
      expect(found.size, path).toBeGreaterThan(0);
      // Every user object carries the marker: a boolean, or the kind on admin rows.
      for (const value of [...found.values()].flat())
        expect([true, false, 'person', 'service'], path).toContain(value);
    }
    // The agent itself must be flagged where it appears.
    const tasks = (await (await call(`/tasks/${task.id}`, member, { headers: OPT_IN })).json()) as {
      assignee: { id: string; isService: boolean };
      createdBy: { id: string; isService: boolean };
    };
    expect(tasks.assignee).toMatchObject({ id: agent.id, isService: true });
    expect(tasks.createdBy).toMatchObject({ id: agent.id, isService: true });
    const listed = (await (await call('/admin/users', boss, { headers: OPT_IN })).json()) as {
      items: { id: string; identityKind: string }[];
    };
    expect(listed.items.find((user) => user.id === agent.id)?.identityKind).toBe('service');
    expect(listed.items.find((user) => user.id === boss.id)?.identityKind).toBe('person');
    // `/auth/me` never changes shape, opt-in or not.
    expect(
      Object.keys(
        (await (await call('/auth/me', member, { headers: OPT_IN })).json()) as object,
      ).sort(),
    ).toEqual(['avatarUrl', 'email', 'id', 'isAdmin', 'locale', 'name', 'theme']);
    // Writes that return users obey the same rule.
    const updated = await call(`/users/${agent.id}`, boss, {
      method: 'PATCH',
      data: { name: 'Renamed' },
    });
    expect(await updated.json()).not.toHaveProperty('identityKind');
  });
});
