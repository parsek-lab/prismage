import { expect, it } from 'vitest';
import { dueState } from './due-date';

const now = new Date(2026, 10, 6, 15, 30);

it('classifies due dates against the local day', () => {
  expect(dueState(null, now)).toBe('later');
  expect(dueState('2026-11-05', now)).toBe('overdue');
  expect(dueState('2026-11-06', now)).toBe('today');
  expect(dueState('2026-11-07', now)).toBe('soon');
  expect(dueState('2026-11-08', now)).toBe('soon');
  expect(dueState('2026-11-09', now)).toBe('later');
});

it('separates today from overdue and later without deriving days from UTC', () => {
  // Late evening locally: still the same local calendar day, whatever the UTC date is.
  const evening = new Date(2026, 10, 6, 23, 45);
  const morning = new Date(2026, 10, 6, 0, 15);
  for (const moment of [evening, morning]) {
    expect(dueState('2026-11-05', moment)).toBe('overdue');
    expect(dueState('2026-11-06', moment)).toBe('today');
    expect(dueState('2026-11-07', moment)).toBe('soon');
  }
});
