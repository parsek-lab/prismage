import { describe, expect, it } from 'vitest';
import { latestStart, rollup, type ScheduleNode } from 'shared';

const leaf = (durationMinutes: number | null): ScheduleNode => ({ durationMinutes, children: [] });

describe('latestStart', () => {
  it.each([
    ['2026-11-12', 60, '2026-11-12'], // Thursday, part of a day
    ['2026-11-12', 480, '2026-11-12'], // exactly one day
    ['2026-11-12', 481, '2026-11-11'],
    ['2026-11-16', 481, '2026-11-13'], // Monday back over the weekend to Friday
    ['2026-11-14', 60, '2026-11-13'], // Saturday due: counts from Friday
    ['2026-11-15', 960, '2026-11-12'], // Sunday due, two days
    ['2026-11-13', 2400, '2026-11-09'], // five days, Fri to Mon
    ['2026-11-13', 2401, '2026-11-06'],
  ])('due %s, %i min → %s', (due, minutes, start) => {
    expect(latestStart(due, minutes)).toBe(start);
  });
});

describe('rollup', () => {
  it('uses the leaf estimate', () => {
    expect(rollup(leaf(90))).toEqual({
      effortMinutes: 90,
      criticalPathMinutes: 90,
      unestimated: 0,
      ignoredOwn: 0,
    });
  });
  it('sums effort, takes the longest chain and ignores a parent estimate', () => {
    const tree: ScheduleNode = {
      durationMinutes: 999,
      children: [leaf(60), { durationMinutes: null, children: [leaf(120), leaf(30), leaf(null)] }],
    };
    expect(rollup(tree)).toEqual({
      effortMinutes: 210,
      criticalPathMinutes: 120,
      unestimated: 1,
      ignoredOwn: 1,
    });
  });
});
