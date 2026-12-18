import { describe, expect, it } from 'vitest';
import { formatAge, formatDateAge } from './age';

const now = new Date(2026, 10, 7, 12, 0, 0);
const before = (ms: number) => new Date(now.getTime() - ms);
const after = (ms: number) => new Date(now.getTime() + ms);
const minutes = (value: number) => value * 60 * 1000;
const hours = (value: number) => value * 60 * minutes(1);
const days = (value: number) => value * 24 * hours(1);

describe('formatAge', () => {
  it('rounds elapsed time down into a compact unit', () => {
    expect(formatAge(before(minutes(59)), now)).toBe('(<1h)');
    expect(formatAge(before(hours(1)), now)).toBe('(1h)');
    expect(formatAge(before(hours(8) + minutes(30)), now)).toBe('(8h)');
    expect(formatAge(before(hours(23) + minutes(59)), now)).toBe('(23h)');
    expect(formatAge(before(days(1)), now)).toBe('(1d)');
    expect(formatAge(before(days(2) + hours(5)), now)).toBe('(2d)');
    expect(formatAge(before(days(6) + hours(23)), now)).toBe('(6d)');
    expect(formatAge(before(days(7)), now)).toBe('(1w)');
    expect(formatAge(before(days(21)), now)).toBe('(3w)');
    expect(formatAge(before(days(29) + hours(23)), now)).toBe('(4w)');
    expect(formatAge(before(days(30)), now)).toBe('(1m)');
    expect(formatAge(before(days(100)), now)).toBe('(3m)');
    expect(formatAge(before(days(364)), now)).toBe('(12m)');
    expect(formatAge(before(days(365)), now)).toBe('(1y)');
    expect(formatAge(before(days(730)), now)).toBe('(2y)');
  });

  it('reads the same for past and future dates', () => {
    expect(formatAge(after(hours(3)), now)).toBe(formatAge(before(hours(3)), now));
    expect(formatAge(after(days(10)), now)).toBe('(1w)');
    expect(formatAge(new Date(now), now)).toBe('(<1h)');
  });

  it('counts whole local calendar days for date-only values', () => {
    expect(formatAge('2026-11-07', now)).toBe('(0d)');
    expect(formatAge('2026-11-06', now)).toBe('(1d)');
    expect(formatAge('2026-11-09', now)).toBe('(2d)');
    expect(formatAge('2026-10-31', now)).toBe('(1w)');
    expect(formatAge('2026-08-07', now)).toBe('(3m)');
    expect(formatAge('2025-11-07', now)).toBe('(1y)');
    expect(formatAge('2026-11-08', new Date(2026, 10, 7, 23, 59))).toBe('(1d)');
    expect(formatAge('2026-11-07', new Date(2026, 10, 7, 0, 1))).toBe('(0d)');
  });

  it('never shows a zero for timestamps, only for today in date-only values', () => {
    expect(formatAge(before(minutes(1)), now)).not.toBe('(0h)');
    expect(formatAge(before(days(6)), now)).not.toBe('(0w)');
  });
});

describe('formatDateAge', () => {
  it('formats date-only values as local days and honours the options for timestamps', () => {
    expect(formatDateAge('2020-01-15', 'en-US')).toMatch(/^Jan 15, 2020 \(\d+y\)$/);
    expect(formatDateAge(new Date(2020, 0, 15, 12), 'en-US', { dateStyle: 'short' })).toMatch(
      /^1\/15\/20 \(\d+y\)$/,
    );
  });
});
