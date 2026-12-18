import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  propertiesSchema,
  propertySchema,
  encryptPropertyValue,
  decryptPropertyValue,
  PROPERTY_ENCRYPTION_PREFIX,
  suggestionsSchema,
  type Me,
  type Property,
} from 'shared';

import { createApp } from '../app';
import { getDb, getSql } from '../db/client';
import { projects, properties } from '../db/schema';
import { seedProjectAccess } from '../test/project-access';
import { apiRequest, createActor, expectError } from '../test/http';
import { assertEmptyDb, resetDb } from '../test/db';

const db = getDb();
const app = createApp();

type Actor = { id: string; token: string; me: Me };

let actors: Record<'A' | 'M1' | 'M2' | 'M3' | 'G1', Actor>;
let projectId: string;
let otherProjectId: string;

const actor = (isAdmin: boolean): Promise<Actor> => createActor({ isAdmin });

const request = (path: string, who: Actor, method = 'GET', data?: unknown) =>
  apiRequest(app, path, { method, token: who.token, data });

async function json<T>(response: Response): Promise<T> {
  expect(response.status).toBeLessThan(400);
  return (await response.json()) as T;
}

async function create(
  who: Actor,
  input: Record<string, unknown>,
  project = projectId,
): Promise<Property> {
  const response = await request(`/projects/${project}/properties`, who, 'POST', input);
  expect(response.status).toBe(201);
  return propertySchema.parse(await response.json());
}

function list(who: Actor, query = '', project = projectId) {
  return request(`/projects/${project}/properties${query}`, who);
}

beforeAll(assertEmptyDb);
beforeEach(async () => {
  actors = {
    A: await actor(true),
    M1: await actor(false),
    M2: await actor(false),
    M3: await actor(false),
    G1: await actor(false),
  };
  const [project, otherProject] = await db
    .insert(projects)
    .values([{ name: 'Properties' }, { name: 'External' }])
    .returning();
  if (!project || !otherProject) throw new Error('Missing fixture project');
  projectId = project.id;
  otherProjectId = otherProject.id;
  await seedProjectAccess(projectId, [
    actors.A,
    actors.M1,
    actors.M2,
    { ...actors.G1, level: 'read' },
  ]);
  await seedProjectAccess(otherProjectId, [actors.A, actors.M3]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await resetDb();
});

afterAll(async () => {
  await getSql().end();
});

describe('properties list', () => {
  it('keeps duplicate keys with different tags and filters by key or tag', async () => {
    const prod = await create(actors.M1, {
      key: 'public-url',
      value: 'http://website.com',
      tags: ['prod'],
    });
    const dev = await create(actors.M1, {
      key: 'public-url',
      value: 'http://dev.website.com',
      tags: ['dev'],
    });

    const all = propertiesSchema.parse(await json(await list(actors.M1)));
    expect(all.items.map((item) => item.id)).toEqual([prod.id, dev.id]);
    expect(all.items.every((item) => item.key === 'public-url')).toBe(true);

    const byKey = propertiesSchema.parse(await json(await list(actors.M1, '?key=PUBLIC-URL')));
    expect(byKey.items).toHaveLength(2);

    const byTag = propertiesSchema.parse(await json(await list(actors.M1, '?tag=dev')));
    expect(byTag.items.map((item) => item.id)).toEqual([dev.id]);
    expect(byTag.items[0]?.value).toBe('http://dev.website.com');
  });

  it('matches any of several tags and sorts by key before creation time', async () => {
    const multi = await create(actors.M1, { key: 'token', value: 'a', tags: ['prod', 'api'] });
    await create(actors.M1, { key: 'api-url', value: 'b', tags: ['dev'] });
    await create(actors.M1, { key: 'api-url', value: 'c', tags: ['api'] });

    const byApi = propertiesSchema.parse(await json(await list(actors.M1, '?tag=api')));
    expect(byApi.items.map((item) => item.value)).toEqual(['c', 'a']);
    expect(byApi.items.map((item) => item.id)).toContain(multi.id);

    const byDev = propertiesSchema.parse(await json(await list(actors.M1, '?tag=dev')));
    expect(byDev.items.map((item) => item.value)).toEqual(['b']);
  });

  it('normalizes keys and tags on write and removes duplicate tags', async () => {
    const property = await create(actors.M1, {
      key: '  Public-URL ',
      value: ' http://website.com ',
      tags: [' Prod', 'prod ', 'DEV'],
    });
    expect(property.key).toBe('public-url');
    expect(property.value).toBe(' http://website.com ');
    expect(property.tags).toEqual(['prod', 'dev']);
    const [stored] = await db.select().from(properties).where(eq(properties.id, property.id));
    expect(stored?.key).toBe('public-url');
    expect(stored?.tags).toEqual(['prod', 'dev']);
  });
});

describe('public properties', () => {
  it('shows every property to project members and never exposes visibility', async () => {
    const created = await create(actors.M1, { key: 'api-secret', value: 'v1', tags: ['internal'] });
    expect(created).not.toHaveProperty('visibility');
    for (const who of [actors.M2, actors.A, actors.G1]) {
      const rows = propertiesSchema.parse(await json(await list(who)));
      expect(rows.items.map((item) => item.id)).toEqual([created.id]);
    }
    await expectError(await list(actors.M3), 404, 'NOT_FOUND');
  });

  it('rejects visibility inputs and property shares', async () => {
    await expectError(
      await request(`/projects/${projectId}/properties`, actors.M1, 'POST', {
        key: 'k',
        value: 'v',
        visibility: 'private',
      }),
      400,
      'VALIDATION_ERROR',
    );
    const property = await create(actors.M1, { key: 'k', value: 'v' });
    await expectError(
      await request(`/properties/${property.id}`, actors.M1, 'PATCH', { visibility: 'team' }),
      400,
      'VALIDATION_ERROR',
    );
    await expectError(
      await request(`/shares?resourceType=property&resourceId=${property.id}`, actors.M1),
      404,
      'NOT_FOUND',
    );
  });
});

describe('property updates', () => {
  it('keeps omitted tags and clears them with an empty array', async () => {
    const property = await create(actors.M1, { key: 'key', value: 'v', tags: ['a', 'b'] });

    const kept = propertySchema.parse(
      await json(await request(`/properties/${property.id}`, actors.M1, 'PATCH', { value: 'w' })),
    );
    expect(kept.tags).toEqual(['a', 'b']);
    expect(kept.value).toBe('w');

    const cleared = propertySchema.parse(
      await json(await request(`/properties/${property.id}`, actors.M1, 'PATCH', { tags: [] })),
    );
    expect(cleared.tags).toEqual([]);
  });

  it('lets write members delete a property', async () => {
    const property = await create(actors.M1, { key: 'k', value: 'v' });
    expect((await request(`/properties/${property.id}`, actors.M2, 'DELETE')).status).toBe(204);
    expect(await db.select().from(properties).where(eq(properties.id, property.id))).toEqual([]);
  });
});

describe('encrypted property values', () => {
  const key = new Uint8Array(32).fill(7);
  const secret = 'secret-canary-only-on-client';
  const seal = (id: string = randomUUID(), text = secret) => encryptPropertyValue(text, key, id);

  it('stores and returns ciphertext unchanged with a client-chosen authenticated UUID', async () => {
    const id = randomUUID();
    const value = await seal(id);
    const created = await create(actors.M1, {
      key: 'encrypted-token',
      value,
      encrypted: true,
      tags: ['prod'],
    });
    expect(created.id).toBe(id);
    expect(created.value).toBe(value);
    expect(JSON.stringify(created)).not.toContain(secret);
    const [stored] = await db.select().from(properties).where(eq(properties.id, id));
    expect(stored?.value).toBe(value);
    const read = propertySchema.parse(await json(await request(`/properties/${id}`, actors.G1)));
    expect(read.value).toBe(value);
    expect(await decryptPropertyValue(read.value, key, id)).toBe(secret);
    expect(propertiesSchema.parse(await json(await list(actors.M2))).items[0]?.value).toBe(value);
    await expectError(await request(`/properties/${id}`, actors.M3), 404, 'NOT_FOUND');
    await expectError(await request(`/properties/${randomUUID()}`, actors.M1), 404, 'NOT_FOUND');
    await expectError(await request('/properties/invalid', actors.M1), 400, 'VALIDATION_ERROR');
  });

  it('requires valid explicit encryption opt-in and rejects replayed UUIDs without changing the row', async () => {
    const value = await seal();
    for (const input of [
      { key: 'k', value },
      { key: 'k', value: 'plaintext', encrypted: true },
      { key: 'k', value: `${PROPERTY_ENCRYPTION_PREFIX}2:unsupported`, encrypted: true },
      { key: 'k', value: `${PROPERTY_ENCRYPTION_PREFIX}1:malformed`, encrypted: true },
    ])
      await expectError(
        await request(`/projects/${projectId}/properties`, actors.M1, 'POST', input),
        400,
        'VALIDATION_ERROR',
      );
    const created = await create(actors.M1, { key: 'encrypted', value, encrypted: true });
    await expectError(
      await request(`/projects/${projectId}/properties`, actors.M2, 'POST', {
        key: 'replacement',
        value,
        encrypted: true,
      }),
      409,
      'CONFLICT',
    );
    expect((await db.select().from(properties).where(eq(properties.id, created.id)))[0]?.key).toBe(
      'encrypted',
    );
  });

  it('supports encrypted updates, plaintext-to-encrypted conversion and metadata-only edits, but blocks downgrades and substitution', async () => {
    const plain = await create(actors.M1, { key: 'token', value: 'old', tags: ['prod'] });
    const value = await seal(plain.id);
    const update = { value, encrypted: true };
    expect((await request(`/properties/${plain.id}`, actors.M1, 'PATCH', update)).status).toBe(200);
    expect(
      (await request(`/properties/${plain.id}`, actors.M1, 'PATCH', { key: 'renamed', tags: [] }))
        .status,
    ).toBe(200);
    const newer = await seal(plain.id, 'new secret');
    expect(
      (
        await request(`/properties/${plain.id}`, actors.M1, 'PATCH', {
          value: newer,
          encrypted: true,
        })
      ).status,
    ).toBe(200);
    await expectError(
      await request(`/properties/${plain.id}`, actors.M1, 'PATCH', { value: 'downgrade' }),
      409,
      'ENCRYPTED_VALUE_REQUIRED',
    );
    await expectError(
      await request(`/properties/${plain.id}`, actors.M1, 'PATCH', {
        value: await seal(),
        encrypted: true,
      }),
      400,
      'VALIDATION_ERROR',
    );
    const current = propertySchema.parse(
      await json(await request(`/properties/${plain.id}`, actors.M1)),
    );
    expect(current).toMatchObject({ value: newer, key: 'renamed', tags: [] });
  });

  it('keeps existing ACL, read-only membership, bearer scopes and item team overrides', async () => {
    const value = await seal();
    await expectError(
      await request(`/projects/${projectId}/properties`, actors.G1, 'POST', {
        key: 'k',
        value,
        encrypted: true,
      }),
      403,
      'FORBIDDEN',
    );
    const created = await create(actors.M1, { key: 'k', value, encrypted: true });
    await expectError(
      await request(`/properties/${created.id}`, actors.G1, 'PATCH', { value, encrypted: true }),
      403,
      'FORBIDDEN',
    );
    const tokenResponse = await json<{ token: string }>(
      await request('/tokens', actors.M1, 'POST', { name: 'read encrypted', scope: 'read' }),
    );
    expect(
      (
        await apiRequest(app, `/properties/${created.id}`, {
          headers: { Authorization: `Bearer ${tokenResponse.token}` },
        })
      ).status,
    ).toBe(200);
    await expectError(
      await apiRequest(app, `/properties/${created.id}`, {
        method: 'PATCH',
        data: { value, encrypted: true },
        headers: { Authorization: `Bearer ${tokenResponse.token}` },
      }),
      403,
      'INSUFFICIENT_SCOPE',
    );
    expect(
      (await request(`/properties/${created.id}`, actors.M1, 'PATCH', { teams: [] })).status,
    ).toBe(200);
    await expectError(await request(`/properties/${created.id}`, actors.M2), 404, 'NOT_FOUND');
    await expectError(await request(`/properties/${created.id}`, actors.A), 404, 'NOT_FOUND');
    expect((await request(`/properties/${created.id}`, actors.M1)).status).toBe(200);
  });

  it('searches encrypted properties by key/ID only and never includes ciphertext snippets', async () => {
    const value = await seal();
    const created = await create(actors.M1, { key: 'encrypted-token', value, encrypted: true });
    expect(propertiesSchema.parse(await json(await list(actors.M1, `?q=${secret}`))).items).toEqual(
      [],
    );
    expect(
      propertiesSchema.parse(await json(await list(actors.M1, '?q=prismage%3Ae2ee%3A'))).items,
    ).toEqual([]);
    expect(
      propertiesSchema
        .parse(await json(await list(actors.M1, '?q=encrypted-token')))
        .items.map((row) => row.id),
    ).toEqual([created.id]);
    const byKey = await json<{ items: { id: string; snippet: string }[] }>(
      await request('/search?q=encrypted-token', actors.M1),
    );
    expect(byKey.items.find((row) => row.id === created.id)?.snippet).toBe('');
    const byCipher = await json<{ items: { id: string }[] }>(
      await request('/search?q=prismage%3Ae2ee%3A', actors.M1),
    );
    expect(byCipher.items).toEqual([]);
  });

  it('keeps encrypted values decryptable after an authorized move without distributing keys', async () => {
    const created = await create(actors.A, {
      key: 'encrypted',
      value: await seal(),
      encrypted: true,
    });
    const moved = propertySchema.parse(
      await json(
        await request(`/properties/${created.id}/move`, actors.A, 'POST', {
          projectId: otherProjectId,
        }),
      ),
    );
    expect(moved.projectId).toBe(otherProjectId);
    expect(await decryptPropertyValue(moved.value, key, moved.id)).toBe(secret);
    await expectError(await request(`/properties/${created.id}`, actors.M1), 404, 'NOT_FOUND');
  });
});

describe('property suggestions', () => {
  it('suggests normalized keys and tags from readable properties only', async () => {
    await create(actors.M1, { key: 'public-url', value: 'a', tags: ['prod', 'api'] });
    await create(actors.M1, { key: 'Public-DNS', value: 'b', tags: ['api'] });
    await create(actors.M3, { key: 'private-url', value: 'd' }, otherProjectId);

    const keys = suggestionsSchema.parse(
      await json(await request('/suggestions/keys?q=PUBLIC', actors.M2)),
    );
    expect(keys.items).toEqual(['public-dns', 'public-url']);

    const all = suggestionsSchema.parse(await json(await request('/suggestions/keys', actors.M2)));
    expect(all.items).toEqual(['public-dns', 'public-url']);

    const tags = suggestionsSchema.parse(
      await json(await request('/suggestions/tags?q=a', actors.M2)),
    );
    expect(tags.items).toEqual(['api']);

    const unrelated = suggestionsSchema.parse(
      await json(await request('/suggestions/keys?q=private', actors.M2)),
    );
    expect(unrelated.items).toEqual([]);
  });

  it('treats LIKE wildcards as literal characters', async () => {
    await create(actors.M1, { key: 'a%b', value: '1' });
    await create(actors.M1, { key: 'axb', value: '2' });
    const keys = suggestionsSchema.parse(
      await json(await request('/suggestions/keys?q=a%25', actors.M1)),
    );
    expect(keys.items).toEqual(['a%b']);
  });
});

describe('property validation', () => {
  it('enforces key, value and tag limits', async () => {
    const cases: Record<string, unknown>[] = [
      { key: `${'k'.repeat(101)}`, value: 'v' },
      { key: '   ', value: 'v' },
      { key: 'key', value: '' },
      { key: 'key', value: 'v'.repeat(4001) },
      { key: 'key', value: 'v', tags: ['t'.repeat(51)] },
      { key: 'key', value: 'v', tags: Array.from({ length: 21 }, (_, i) => `t${i}`) },
      { key: 'key', value: 'v', visibility: 'private' },
      { key: 'key', value: 'v', unknown: true },
    ];
    for (const input of cases)
      await expectError(
        await request(`/projects/${projectId}/properties`, actors.M1, 'POST', input),
        400,
        'VALIDATION_ERROR',
      );
  });

  it('rejects an empty patch and an invalid id', async () => {
    const property = await create(actors.M1, { key: 'key', value: 'v' });
    await expectError(
      await request(`/properties/${property.id}`, actors.M1, 'PATCH', {}),
      400,
      'VALIDATION_ERROR',
    );
    await expectError(
      await request('/properties/not-a-uuid', actors.M1, 'PATCH', { value: 'x' }),
      400,
      'VALIDATION_ERROR',
    );
  });
});

describe('property authorization matrix', () => {
  it('requires project write to create and project read to list', async () => {
    expect(
      (
        await request(`/projects/${projectId}/properties`, actors.M2, 'POST', {
          key: 'k',
          value: 'v',
        })
      ).status,
    ).toBe(201);
    await expectError(
      await request(`/projects/${projectId}/properties`, actors.G1, 'POST', {
        key: 'k',
        value: 'v',
      }),
      403,
      'FORBIDDEN',
    );
    expect(
      (
        await request(`/projects/${projectId}/properties`, actors.A, 'POST', {
          key: 'k2',
          value: 'v',
        })
      ).status,
    ).toBe(201);
    await expectError(
      await request(`/projects/${projectId}/properties`, actors.M3, 'POST', {
        key: 'k',
        value: 'v',
      }),
      404,
      'NOT_FOUND',
    );

    expect((await list(actors.G1)).status).toBe(200);
    await expectError(await list(actors.M3), 404, 'NOT_FOUND');
    await expectError(await list(actors.G1, '', randomUUID()), 404, 'NOT_FOUND');
  });

  it('requires read or write on the item for updates and deletes', async () => {
    const team = await create(actors.M1, { key: 'shared', value: 'v' });
    const updated = await request(`/properties/${team.id}`, actors.G1, 'PATCH', { value: 'w' });
    await expectError(updated, 403, 'FORBIDDEN');
    await expectError(
      await request(`/properties/${team.id}`, actors.M3, 'PATCH', { value: 'w' }),
      404,
      'NOT_FOUND',
    );
    expect(
      (await request(`/properties/${team.id}`, actors.M2, 'PATCH', { value: 'w' })).status,
    ).toBe(200);
    await expectError(
      await request(`/properties/${team.id}`, actors.G1, 'DELETE'),
      403,
      'FORBIDDEN',
    );
    expect((await request(`/properties/${team.id}`, actors.M1, 'DELETE')).status).toBe(204);
  });

  it('deletes properties with the project', async () => {
    await create(actors.M1, { key: 'k', value: 'v1' });
    expect((await request(`/projects/${projectId}`, actors.A, 'DELETE')).status).toBe(204);
    expect(await db.select().from(properties)).toEqual([]);
  });

  it('rejects unauthenticated access', async () => {
    const response = await app.request(`/api/projects/${projectId}/properties`, {
      headers: { 'X-Requested-With': 'prismage' },
    });
    await expectError(response, 401, 'UNAUTHENTICATED');
  });
});
