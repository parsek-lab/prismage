import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { noteSchema, notesSchema, searchResponseSchema, taskSchema, type Me } from 'shared';
import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { apiTokens, itemTeams, projectTeams, projects, teamMembers, teams } from '../db/schema';
import { hashToken } from '../lib/session';
import { apiRequest, createActor, expectError } from '../test/http';
import { assertEmptyDb, resetDb } from '../test/db';
import { seedProjectAccess, seedTeam } from '../test/project-access';

type Actor = { id: string; token: string; me: Me };
const db = getDb();
const app = createApp();
let writer: Actor;
let colleague: Actor;
let reader: Actor;
let projectId: string;
const request = (path: string, who = writer, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data });
const create = (body: object, who = writer) =>
  request(`/projects/${projectId}/notes`, who, 'POST', body);
const rows = (id: string) =>
  db
    .select({ teamId: itemTeams.teamId, level: itemTeams.level })
    .from(itemTeams)
    .where(and(eq(itemTeams.resourceType, 'note'), eq(itemTeams.resourceId, id)));
const canWrite = async (id: string, who: Actor) =>
  noteSchema.parse(await (await request(`/notes/${id}`, who)).json()).canWrite;

beforeAll(assertEmptyDb);
beforeEach(async () => {
  vi.stubEnv('APP_URL', 'http://localhost:5184');
  writer = await createActor();
  colleague = await createActor();
  reader = await createActor();
  const [project] = await db.insert(projects).values({ name: 'Notes access' }).returning();
  projectId = project!.id;
  await seedProjectAccess(projectId, [writer, colleague, { ...reader, level: 'read' }]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await resetDb();
});
afterAll(async () => {
  await getSql().end();
});

it('creates a project note read-only for every team but keeps the creator writing', async () => {
  const response = await create({ body: 'Decision log' });
  expect(response.status).toBe(201);
  const note = noteSchema.parse(await response.json());
  expect(note).toMatchObject({ teamOverride: true, canWrite: true });
  const granted = await rows(note.id);
  expect(granted).toHaveLength(3);
  // The colleague's team writes the project, yet the note is read-only for it.
  expect(granted.every((grant) => grant.level === 'read')).toBe(true);
  expect(await canWrite(note.id, colleague)).toBe(false);
  expect(await canWrite(note.id, reader)).toBe(false);
  expect(await canWrite(note.id, writer)).toBe(true);
  expect((await request(`/notes/${note.id}`, colleague)).status).toBe(200);
  await expectError(
    await request(`/notes/${note.id}`, colleague, 'PATCH', { body: 'Changed' }),
    403,
    'FORBIDDEN',
  );
  expect((await request(`/notes/${note.id}`, writer, 'PATCH', { body: 'Edited' })).status).toBe(
    200,
  );
});

it('lets the creator widen the access afterwards', async () => {
  const note = noteSchema.parse(await (await create({ body: 'Shared' })).json());
  const granted = await rows(note.id);
  const response = await request(`/notes/${note.id}`, writer, 'PATCH', {
    teams: granted.map((grant) => ({ ...grant, level: 'write' })),
  });
  expect(response.status).toBe(200);
  expect(await canWrite(note.id, colleague)).toBe(true);
});

it('keeps a private project team at write, the only level it can have', async () => {
  // Every user already has one private team: attach the colleague's to the project.
  const [owned] = await db.select().from(teams).where(eq(teams.ownerId, colleague.id));
  await db.insert(projectTeams).values({ projectId, teamId: owned!.id, level: 'read' });
  const note = noteSchema.parse(await (await create({ body: 'With a private team' })).json());
  expect(await rows(note.id)).toContainEqual({ teamId: owned!.id, level: 'write' });
});

it('creates a task note read-only for the teams that can see the task', async () => {
  const task = taskSchema.parse(
    await (await request(`/projects/${projectId}/tasks`, writer, 'POST', { title: 'Task' })).json(),
  );
  const note = noteSchema.parse(
    await (await create({ body: 'On a task', taskId: task.id })).json(),
  );
  expect(note).toMatchObject({ teamOverride: true, canWrite: true, taskId: task.id });
  expect((await rows(note.id)).every((grant) => grant.level === 'read')).toBe(true);
  expect(await canWrite(note.id, colleague)).toBe(false);
  expect(await canWrite(note.id, writer)).toBe(true);
});

/** The writer's own (project) team, the only one left on a restricted task. */
async function writerTeamId() {
  const [membership] = await db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .innerJoin(projectTeams, eq(projectTeams.teamId, teamMembers.teamId))
    .where(and(eq(teamMembers.userId, writer.id), eq(projectTeams.projectId, projectId)));
  return membership!.teamId;
}
const search = async (term: string, who: Actor) =>
  searchResponseSchema.parse(await (await request(`/search?q=${term}`, who)).json()).items;
const listedIds = async (path: string, who: Actor) =>
  notesSchema.parse(await (await request(path, who)).json()).items.map((note) => note.id);

it('hides a task note from teams removed from the task: get, lists and search', async () => {
  const task = taskSchema.parse(
    await (await request(`/projects/${projectId}/tasks`, writer, 'POST', { title: 'Task' })).json(),
  );
  const note = noteSchema.parse(
    await (await create({ body: 'zebracanary on a task', taskId: task.id })).json(),
  );
  // Every project team is on the note, so only the task decides who reads it.
  expect(await rows(note.id)).toHaveLength(3);
  expect((await request(`/notes/${note.id}`, colleague)).status).toBe(200);
  expect(await listedIds(`/projects/${projectId}/notes`, colleague)).toEqual([note.id]);
  expect(await listedIds(`/tasks/${task.id}/notes`, colleague)).toEqual([note.id]);
  expect((await search('zebracanary', colleague)).map((hit) => hit.id)).toContain(note.id);

  const restricted = await request(`/tasks/${task.id}`, writer, 'PATCH', {
    teams: [{ teamId: await writerTeamId(), level: 'write' }],
  });
  expect(restricted.status).toBe(200);
  for (const who of [colleague, reader]) {
    await expectError(await request(`/notes/${note.id}`, who), 404, 'NOT_FOUND');
    expect(await listedIds(`/projects/${projectId}/notes`, who)).toEqual([]);
    expect(await search('zebracanary', who)).toEqual([]);
  }
  // The creator, still on the task, keeps the note.
  expect(await listedIds(`/projects/${projectId}/notes`, writer)).toEqual([note.id]);
  expect((await search('zebracanary', writer)).map((hit) => hit.id)).toContain(note.id);

  // Putting the team back on the task restores the note, which kept its own rows.
  const restored = await request(`/tasks/${task.id}`, writer, 'PATCH', { teams: null });
  expect(restored.status).toBe(200);
  expect(await listedIds(`/projects/${projectId}/notes`, colleague)).toEqual([note.id]);
});

it('keeps the note count of a task to the notes the reader can read', async () => {
  const task = taskSchema.parse(
    await (await request(`/projects/${projectId}/tasks`, writer, 'POST', { title: 'Task' })).json(),
  );
  await create({ body: 'counted', taskId: task.id });
  await request(`/tasks/${task.id}`, writer, 'PATCH', {
    teams: [{ teamId: await writerTeamId(), level: 'write' }],
  });
  const shown = taskSchema.parse(await (await request(`/tasks/${task.id}`, writer)).json());
  expect(shown.noteCount).toBe(1);
});

it('applies the same default to a note created with an API token', async () => {
  const raw = `pmg_${randomBytes(32).toString('base64url')}`;
  await db.insert(apiTokens).values({
    userId: writer.id,
    name: 'CLI fixture',
    prefix: raw.slice(0, 12),
    tokenHash: hashToken(raw),
    scope: 'write',
    expiresAt: new Date(Date.now() + 3600_000),
  });
  const response = await apiRequest(app, `/projects/${projectId}/notes`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${raw}` },
    data: { body: 'From the CLI' },
  });
  expect(response.status).toBe(201);
  const note = noteSchema.parse(await response.json());
  expect(note).toMatchObject({ teamOverride: true, canWrite: true });
  expect((await rows(note.id)).every((grant) => grant.level === 'read')).toBe(true);
  expect(await canWrite(note.id, colleague)).toBe(false);
});

it('leaves existing notes and later project teams alone', async () => {
  const note = noteSchema.parse(await (await create({ body: 'Frozen' })).json());
  const before = await rows(note.id);
  const later = await seedTeam([await createActor()]);
  await db.insert(projectTeams).values({ projectId, teamId: later, level: 'write' });
  expect(await rows(note.id)).toEqual(before);
});
