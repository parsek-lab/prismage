import { expect, it } from 'vitest';
import { dateFormat } from './date-format';

it('reuses one formatter per locale and options', () => {
  expect(dateFormat('en', { dateStyle: 'medium' })).toBe(dateFormat('en', { dateStyle: 'medium' }));
  expect(dateFormat('en', { dateStyle: 'medium' })).not.toBe(
    dateFormat('it', { dateStyle: 'medium' }),
  );
  expect(dateFormat('en', { dateStyle: 'medium' })).not.toBe(
    dateFormat('en', { dateStyle: 'long' }),
  );
});

it('formats like a fresh Intl.DateTimeFormat', () => {
  const date = new Date(Date.UTC(2026, 10, 21));
  const options = { dateStyle: 'medium', timeZone: 'UTC' } as const;
  expect(dateFormat('it', options).format(date)).toBe(
    new Intl.DateTimeFormat('it', options).format(date),
  );
});
