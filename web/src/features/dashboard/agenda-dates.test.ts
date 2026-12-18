import { expect, it } from 'vitest';
import {
  AGENDA_FIRST_WEEK,
  AGENDA_LAST_WEEK,
  addDays,
  addMonths,
  compareIsoDate,
  formatIsoDate,
  isWeekend,
  monthStart,
  weekDays,
  weekStart,
} from './agenda-dates';

const consecutive = (dates: string[]) =>
  dates.every((date, index) => index === 0 || date === addDays(dates[index - 1] ?? '', 1));

it('adds days across leap days and year boundaries', () => {
  expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  expect(addDays('2028-02-29', 1)).toBe('2028-03-01');
  expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
});

it('finds the Monday on or before a date', () => {
  expect(weekStart('2026-11-22')).toBe('2026-11-16');
  expect(weekStart('2026-11-16')).toBe('2026-11-16');
  expect(weekStart('2027-01-03')).toBe('2026-12-28');
  expect(weekStart('2028-03-01')).toBe('2028-02-28');
});

it('lists seven days of a leap week', () => {
  const days = weekDays('2028-02-28');
  expect(days).toHaveLength(7);
  expect(days).toContain('2028-02-29');
  expect(days.at(-1)).toBe('2028-03-05');
});

it('keeps the days consecutive across daylight-saving changes', () => {
  for (const start of ['2026-10-19', '2027-03-22']) {
    const days = weekDays(start);
    expect(days).toHaveLength(7);
    expect(days[0]).toBe(start);
    expect(consecutive(days)).toBe(true);
  }
});

it('keeps literal years below 100 instead of shifting them into the 1900s', () => {
  expect(addDays('0001-11-18', 0)).toBe('0001-11-18');
  expect(addDays('0099-12-31', 0)).toBe('0099-12-31');
  expect(addDays('0001-01-01', -1)).toBe('0000-12-31');
  expect(addDays('0099-12-31', 1)).toBe('0100-01-01');
  // ISO year 0000 is outside the stored API domain (the database rejects it), but date arithmetic
  // still has to preserve the literal year instead of applying the two-digit rule.
  expect(addDays('0000-06-15', 0)).toBe('0000-06-15');
  expect(addDays('0000-06-15', 1)).toBe('0000-06-16');
});

it('finds and lists literal-year weeks below 100', () => {
  expect(weekStart('0001-11-18')).toBe('0001-11-12');
  expect(weekStart('0099-12-31')).toBe('0099-12-28');
  expect(weekStart('0000-06-15')).toBe('0000-06-12');

  const early = weekDays('0001-11-12');
  expect(early).toHaveLength(7);
  expect(early[0]).toBe('0001-11-12');
  expect(early).toContain('0001-11-18');
  expect(early.at(-1)).toBe('0001-11-18');

  const century = weekDays('0099-12-28');
  expect(century).toHaveLength(7);
  expect(century.at(-1)).toBe('0100-01-03');
  expect(consecutive(century)).toBe(true);
});

it('labels literal years below 100 in the requested locale', () => {
  expect(
    formatIsoDate('0001-11-18', 'en', { year: 'numeric', month: 'short', day: 'numeric' }),
  ).toBe('Nov 18, 1');
  expect(
    formatIsoDate('0099-12-31', 'en', { year: 'numeric', month: 'short', day: 'numeric' }),
  ).toBe('Dec 31, 99');
  expect(
    formatIsoDate('0001-11-18', 'it', { year: 'numeric', month: 'short', day: 'numeric' }),
  ).toBe('18 nov 1');
});

it('rejects malformed or impossible dates instead of normalizing them', () => {
  expect(() => addDays('2026-02-31', 0)).toThrow('Invalid ISO date: 2026-02-31');
  expect(() => addDays('2026-13-01', 0)).toThrow('Invalid ISO date: 2026-13-01');
  expect(() => addDays('2026-1-1', 0)).toThrow('Invalid ISO date: 2026-1-1');
});

it('formats calendar days in the requested locale without a zone shift', () => {
  expect(formatIsoDate('2026-11-16', 'en', { weekday: 'long' })).toBe('Monday');
  expect(formatIsoDate('2026-11-16', 'it', { weekday: 'long' })).toBe('lunedì');
  expect(formatIsoDate('2026-11-16', 'en', { dateStyle: 'medium' })).toBe('Nov 16, 2026');
});

it('D7: derives the last week with canonical expanded years', () => {
  expect(addDays('9999-12-31', 1)).toBe('+010000-01-01');
  expect(addDays('+010000-01-01', -1)).toBe('9999-12-31');
  expect(addDays('+010000-01-02', 1)).toBe('+010000-01-03');
  expect(weekStart('9999-12-31')).toBe(AGENDA_LAST_WEEK);
  expect(weekDays('9999-12-27')).toEqual([
    '9999-12-27',
    '9999-12-28',
    '9999-12-29',
    '9999-12-30',
    '9999-12-31',
    '+010000-01-01',
    '+010000-01-02',
  ]);
});

it('D8: derives the first week with canonical expanded negative years', () => {
  expect(weekStart('0001-01-01')).toBe(AGENDA_FIRST_WEEK);
  expect(addDays('0001-01-01', -1)).toBe('0000-12-31');
  expect(addDays('0000-01-01', -1)).toBe('-000001-12-31');
  expect(weekStart('0000-01-01')).toBe('-000001-12-27');
});

it('D9: applies the leap rule at both ends of the range', () => {
  expect(addDays('0004-02-28', 1)).toBe('0004-02-29');
  expect(addDays('0100-02-28', 1)).toBe('0100-03-01');
  expect(addDays('0400-02-28', 1)).toBe('0400-02-29');
  expect(addDays('0000-02-29', 0)).toBe('0000-02-29');
  expect(addDays('9996-02-29', 0)).toBe('9996-02-29');
  expect(() => addDays('9999-02-29', 0)).toThrow('Invalid ISO date: 9999-02-29');
});

it('D10: rejects non-canonical, impossible and unrepresentable input', () => {
  for (const date of [
    '10000-01-01',
    '+002026-01-01',
    '-000000-01-01',
    '+010000-02-30',
    '2026-1-1',
    '',
    '2026-02-31',
  ])
    expect(() => addDays(date, 0), date).toThrow(`Invalid ISO date: ${date}`);
  expect(() => addDays('2026-01-01', 0.5)).toThrow(RangeError);
  expect(() => addDays('+275760-09-13', 1)).toThrow(RangeError);
});

it('D11: compares canonical days by calendar order, not lexically', () => {
  expect(compareIsoDate('9999-12-31', '+010000-01-01')).toBe(-1);
  expect(compareIsoDate('-000001-12-31', '0000-01-01')).toBe(-1);
  expect(compareIsoDate('2026-11-18', '2026-11-18')).toBe(0);
  expect(compareIsoDate('+010000-01-02', '2026-11-18')).toBe(1);
  expect(() => compareIsoDate('2026-02-31', '2026-11-18')).toThrow('Invalid ISO date: 2026-02-31');
});

it('D12: labels days of the last week, including an expanded year', () => {
  expect(
    formatIsoDate('+010000-01-01', 'en', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }),
  ).toBe('Saturday, January 1, 10000');
  expect(
    formatIsoDate('+010000-01-01', 'it', { weekday: 'short', day: 'numeric', month: 'short' }),
  ).toBe('sab 1 gen');
  expect(formatIsoDate('9999-12-27', 'en', { dateStyle: 'medium' })).toBe('Dec 27, 9999');
});

it('finds the first day of a month and steps months across year ends and leap days', () => {
  expect(monthStart('2026-11-18')).toBe('2026-11-01');
  expect(monthStart('9999-12-31')).toBe('9999-12-01');
  expect(addMonths('2026-12-15', 1)).toBe('2027-01-01');
  expect(addMonths('2026-01-31', -1)).toBe('2025-12-01');
  expect(addMonths('2028-01-31', 1)).toBe('2028-02-01');
  expect(addMonths('0001-01-01', 0)).toBe('0001-01-01');
  expect(addMonths('9999-12-01', 1)).toBe('+010000-01-01');
  expect(() => monthStart('2026-02-30')).toThrow('Invalid ISO date');
});

it('detects Saturday and Sunday from the date, including expanded and early years', () => {
  expect(isWeekend('2026-11-20')).toBe(false);
  expect(isWeekend('2026-11-21')).toBe(true);
  expect(isWeekend('2026-11-22')).toBe(true);
  expect(isWeekend('2026-11-23')).toBe(false);
  expect(isWeekend('0001-01-01')).toBe(false);
  expect(isWeekend('9999-12-31')).toBe(false);
  expect(isWeekend('9999-12-25')).toBe(true);
  expect(isWeekend('0001-01-06')).toBe(true);
  expect(isWeekend('+010000-01-01')).toBe(true);
  expect(() => isWeekend('2026-02-30')).toThrow('Invalid ISO date');
});
