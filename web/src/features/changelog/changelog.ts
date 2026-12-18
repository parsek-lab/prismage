import { CHANGELOG, type ChangelogWeek } from './entries';

/** Weeks the reader may see: admin-only items dropped for non-admins, empty weeks removed. */
export function visibleChangelog(isAdmin: boolean, weeks = CHANGELOG): ChangelogWeek[] {
  return weeks
    .map((week) => ({ ...week, items: week.items.filter((item) => isAdmin || !item.adminOnly) }))
    .filter((week) => week.items.length > 0);
}

/** Monday and Sunday (UTC) of an ISO week `YYYY-Www`. */
export function isoWeekRange(week: string): [Date, Date] {
  const match = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!match) throw new Error(`Invalid ISO week: ${week}`);
  // 4 January always falls in ISO week 1.
  const jan4 = new Date(Date.UTC(Number(match[1]), 0, 4));
  const monday = new Date(jan4);
  monday.setUTCDate(4 - ((jan4.getUTCDay() + 6) % 7) + (Number(match[2]) - 1) * 7);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);
  return [monday, sunday];
}

const SEEN_KEY = 'prismage-changelog-seen-week';

/** Per browser, like the CLI notice; unavailable storage reads as never seen. */
export function readSeenWeek(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

export function writeSeenWeek(week: string) {
  try {
    localStorage.setItem(SEEN_KEY, week);
  } catch {
    // The alert still hides for this session when storage is unavailable.
  }
}
