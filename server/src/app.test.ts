import { describe, expect, it } from 'vitest';
import { createApp, MAX_BODY_BYTES } from './app';
import { apiHost } from './lib/env';

function appWith(checkDb: () => Promise<unknown>) {
  return createApp({ checkDb });
}

describe('GET /api/health', () => {
  it('returns 200 with db true when the database answers', async () => {
    const response = await appWith(async () => undefined).request('/api/health');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ status: 'ok', db: true });
  });

  it('returns 503 with db false when the database fails', async () => {
    const response = await appWith(async () => {
      throw new Error('database unavailable');
    }).request('/api/health');

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'ok', db: false });
  });
});

describe('unknown API path', () => {
  it('returns the standard JSON 404 error', async () => {
    const response = await appWith(async () => undefined).request('/api/nope');

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ error: { code: 'NOT_FOUND' } });
  });
});

describe('request body limit', () => {
  const post = (size: number) =>
    appWith(async () => undefined).request('/api/nope', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'prismage' },
      body: 'x'.repeat(size),
    });

  it('rejects /api bodies over the limit with 413 and the standard error body', async () => {
    const response = await post(MAX_BODY_BYTES + 1);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('lets bodies up to the limit (far above any real JSON payload) reach the routes', async () => {
    expect((await post(MAX_BODY_BYTES)).status).toBe(404);
  });
});

describe('apiHost', () => {
  it('binds to loopback unless API_HOST is set', () => {
    expect(apiHost({})).toBe('127.0.0.1');
    expect(apiHost({ API_HOST: '  ' })).toBe('127.0.0.1');
    expect(apiHost({ API_HOST: '0.0.0.0' })).toBe('0.0.0.0');
  });
});
