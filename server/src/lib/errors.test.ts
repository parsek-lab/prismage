import { expect, it } from 'vitest';
import { describeError } from './errors';

it('describes errors on one capped line without control characters', () => {
  expect(describeError(new TypeError('bad\r\nvalue'))).toBe('TypeError: bad value');
  expect(describeError('x')).toBe('Non-error thrown: string');
  expect(describeError(new Error('a'.repeat(600)))).toHaveLength(500);
});
