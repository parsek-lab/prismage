import { dateFormat } from './date-format';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Local calendar day as a UTC index, so whole-day distances ignore time and DST. */
function dayIndex(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
}

function parseDay(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
}

function formatDays(days: number): string {
  if (days < 7) return `(${days}d)`;
  if (days < 30) return `(${Math.floor(days / 7)}w)`;
  if (days < 365) return `(${Math.floor(days / 30)}m)`;
  return `(${Math.floor(days / 365)}y)`;
}

/**
 * Compact age in brackets, for past and future dates alike: `(2d)`.
 *
 * Timestamps use elapsed time (`<1h`, hours, then days, weeks, months, years).
 * Date-only values (`YYYY-MM-DD`, no time) count whole local calendar days and
 * never show hours; today is `(0d)`. Values never round down to zero.
 */
export function formatAge(date: Date | string, now: Date = new Date()): string {
  if (typeof date === 'string') {
    return formatDays(Math.abs(dayIndex(parseDay(date)) - dayIndex(now)));
  }
  const elapsed = Math.abs(now.getTime() - date.getTime());
  if (elapsed < HOUR) return '(<1h)';
  if (elapsed < DAY) return `(${Math.floor(elapsed / HOUR)}h)`;
  return formatDays(Math.floor(elapsed / DAY));
}

/** Localized date followed by its age; strings are date-only values, as in `formatAge`. */
export function formatDateAge(
  date: Date | string,
  locale: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' },
): string {
  const value = typeof date === 'string' ? parseDay(date) : date;
  return `${dateFormat(locale, options).format(value)} ${formatAge(date)}`;
}
