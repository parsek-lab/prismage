import { randomBytes, randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { expect } from 'vitest';
import type { AppEnv } from '../lib/session';
import { getDb } from '../db/client';
import { sessions, users } from '../db/schema';
import { hashToken } from '../lib/session';
import { meDto } from '../services/users';
import { seedTeam } from './project-access';

type ActorOptions = {
  isAdmin?: boolean;
  status?: 'active' | 'invited' | 'disabled';
  values?: Partial<typeof users.$inferInsert>;
};

/** A user with a live session; `token` and `cookie` are two forms of the same credential. */
export async function createActor({
  isAdmin = false,
  status = 'active',
  values,
}: ActorOptions = {}) {
  const [row] = await getDb()
    .insert(users)
    .values({ email: `${randomUUID()}@test.invalid`, isAdmin, status, ...values })
    .returning();
  if (!row) throw new Error('Fixture insert failed');
  const token = randomBytes(32).toString('hex');
  await getDb()
    .insert(sessions)
    .values({ id: hashToken(token), userId: row.id, expiresAt: new Date(Date.now() + 86_400_000) });
  return { ...row, token, cookie: `prismage_session=${token}`, me: meDto(row) };
}

export async function createTeamActor(options?: ActorOptions) {
  const actor = await createActor(options);
  return { ...actor, team: await seedTeam([actor]) };
}

type RequestOptions = {
  method?: string;
  token?: string | undefined;
  data?: unknown;
  headers?: Record<string, string>;
  csrf?: boolean;
};

export function apiRequest(
  app: Hono<AppEnv>,
  path: string,
  { method = 'GET', token, data, headers = {}, csrf = true }: RequestOptions = {},
) {
  return app.request(`/api${path}`, {
    method,
    headers: {
      ...(token ? { Cookie: `prismage_session=${token}` } : {}),
      ...(csrf ? { 'X-Requested-With': 'prismage' } : {}),
      ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}

export async function expectError<T = unknown>(
  response: Response,
  status: number,
  code: string,
): Promise<T> {
  expect(response.status).toBe(status);
  const value = await response.json();
  expect(value).toMatchObject({ error: { code } });
  return value as T;
}
