import { expect, it } from 'vitest';
import { reply, uid } from './http';

it('reply serializes JSON with its status and content type', async () => {
  const response = reply({ ok: true }, 201);
  expect(response.status).toBe(201);
  expect(response.headers.get('Content-Type')).toBe('application/json');
  expect(await response.json()).toEqual({ ok: true });
});

it('reply sends no body for 204', async () => {
  const response = reply({ ignored: true }, 204);
  expect(response.status).toBe(204);
  expect(await response.text()).toBe('');
});

it('uid pads the number into a fixed UUID', () => {
  expect(uid(12)).toBe('00000000-0000-4000-8000-000000000012');
});
