// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { isoWeekRange, visibleChangelog } from './changelog';
import { CHANGELOG, CHANGELOG_AREAS, type ChangelogWeek } from './entries';

function git(...args: string[]): string | null {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

// Vercel builds from a shallow clone (or no repository): cursors cannot be checked there.
const fullHistory = git('rev-parse', '--is-shallow-repository')?.trim() === 'false';

describe('changelog entries', () => {
  it('lists unique, valid ISO weeks newest first', () => {
    const weeks = CHANGELOG.map((entry) => entry.week);
    expect(weeks.every((week) => /^\d{4}-W\d{2}$/.test(week))).toBe(true);
    expect(new Set(weeks).size).toBe(weeks.length);
    expect(weeks).toEqual([...weeks].sort().reverse());
  });

  it('has non-empty items in known areas with unique texts per week', () => {
    for (const entry of CHANGELOG) {
      expect(entry.items.length).toBeGreaterThan(0);
      for (const item of entry.items) {
        expect(CHANGELOG_AREAS).toContain(item.area);
        expect(item.text.trim()).not.toBe('');
        if (item.area === 'admin') expect(item.adminOnly).toBe(true);
      }
      expect(new Set(entry.items.map((item) => item.text)).size).toBe(entry.items.length);
    }
  });

  it.skipIf(!fullHistory)('points every cursor at a commit in its own week', () => {
    for (const { commit, week } of CHANGELOG) {
      expect(
        git('log', '-1', '--date=format:%G-W%V', '--format=%ad', `${commit}^{commit}`)?.trim(),
        commit,
      ).toBe(week);
    }
  });
});

describe('visibleChangelog', () => {
  const weeks: ChangelogWeek[] = [
    {
      week: '2026-W47',
      commit: 'c',
      items: [{ type: 'feat', area: 'admin', text: 'Admin only', adminOnly: true }],
    },
    {
      week: '2026-W46',
      commit: 'b',
      items: [
        { type: 'feat', area: 'tasks', text: 'Everyone' },
        { type: 'fix', area: 'projects', text: 'Admins', adminOnly: true },
      ],
    },
  ];

  it('hides admin-only items and admin-only weeks from non-admins', () => {
    expect(visibleChangelog(false, weeks)).toEqual([
      { week: '2026-W46', commit: 'b', items: [{ type: 'feat', area: 'tasks', text: 'Everyone' }] },
    ]);
  });

  it('shows everything to admins', () => {
    expect(visibleChangelog(true, weeks)).toEqual(weeks);
  });
});

describe('isoWeekRange', () => {
  it.each([
    ['2026-W45', '2026-11-02', '2026-11-08'],
    ['2026-W01', '2025-12-29', '2026-01-04'],
    ['2020-W53', '2020-12-28', '2021-01-03'],
  ])('%s runs Monday %s to Sunday %s', (week, monday, sunday) => {
    const [start, end] = isoWeekRange(week);
    expect(start.toISOString().slice(0, 10)).toBe(monday);
    expect(end.toISOString().slice(0, 10)).toBe(sunday);
  });

  it('rejects malformed weeks', () => {
    expect(() => isoWeekRange('2026-46')).toThrow('Invalid ISO week');
  });
});
