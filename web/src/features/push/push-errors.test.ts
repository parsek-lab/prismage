import { expect, it } from 'vitest';
import { PushBrowserError } from './push-errors';

it('exposes only a safe exception name, never the original browser message or cause', () => {
  const error = new PushBrowserError(
    'subscription',
    new DOMException('secret-endpoint', 'AbortError'),
  );
  expect(error.code).toBe('AbortError');
  expect(error.stage).toBe('subscription');
  expect(error.message).not.toContain('secret-endpoint');
  expect(error.cause).toBeUndefined();
});

it('does not display arbitrary exception names', () => {
  const raw = new Error('private-key');
  raw.name = 'credential-bearing-error-name';
  const error = new PushBrowserError('subscription', raw);
  expect(error.code).toBe('UnknownError');
  expect(JSON.stringify(error)).not.toMatch(/credential|private-key/);
});
