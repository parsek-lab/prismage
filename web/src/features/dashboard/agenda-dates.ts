import { dateFormat } from '@/lib/date-format';

/**
 * Calendar-day helpers for the dashboard agenda.
 *
 * An `IsoDate` is a canonical calendar day with no time and no zone: the date part of
 * `Date.prototype.toISOString()` for that day's UTC midnight. That is the API's four-digit
 * `YYYY-MM-DD` for years 0000…9999 (every API date, unchanged), and the ISO expanded form
 * `+YYYYYY-MM-DD` / `-YYYYYY-MM-DD` outside it. Arithmetic runs on UTC midnights so daylight-saving
 * changes and the browser's zone cannot shift a day, and the literal year is preserved.
 *
 * Because expanded years do not compare lexically with four-digit years, ordering must use
 * `compareIsoDate`. Helpers return a canonical day inside the ECMAScript time range and throw
 * (`Invalid ISO date` for bad input, `RangeError` for an unrepresentable result) instead of
 * normalizing or clamping.
 */
export type IsoDate = string;

/** The first agenda week: the week of the earliest storable due date (`0001-01-01`, a Monday). */
export const AGENDA_FIRST_WEEK: IsoDate = '0001-01-01';

/** The last agenda week: the week of the latest storable due date (`9999-12-31`). */
export const AGENDA_LAST_WEEK: IsoDate = '9999-12-27';

const DAY_MS = 86_400_000;
/** `YYYY-MM-DD` for years 0000…9999, `±YYYYYY-MM-DD` outside; `-000000` is not canonical. */
const ISO_DATE = /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})$/;

/** Builds the canonical day of `instant`, or throws when it is outside the ECMAScript time range. */
function format(instant: number): IsoDate {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Date out of range: ${instant}`);
  const iso = date.toISOString();
  return iso.slice(0, iso.indexOf('T'));
}

function parse(d: IsoDate): number {
  const match = ISO_DATE.exec(d);
  if (!match) throw new Error(`Invalid ISO date: ${d}`);
  const [, yearText, monthText, dayText] = match;
  if (!yearText || !monthText || !dayText) throw new Error(`Invalid ISO date: ${d}`);
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  // `Date.UTC` maps years 0-99 into 1900-1999; `setUTCFullYear` keeps the literal year. An invalid
  // constructed instant is rejected before `format` reads it, so a malformed input never surfaces
  // as the formatter's own range error.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const time = date.getTime();
  if (Number.isNaN(time)) throw new Error(`Invalid ISO date: ${d}`);
  // The round-trip rejects impossible days (`9999-02-29`) and non-canonical spellings such as
  // `+002026-01-01`, `-000000-01-01` or a signed year inside 0000…9999.
  if (format(time) !== d) throw new Error(`Invalid ISO date: ${d}`);
  return time;
}

export function addDays(d: IsoDate, n: number): IsoDate {
  if (!Number.isSafeInteger(n)) throw new RangeError(`Invalid day offset: ${n}`);
  return format(parse(d) + n * DAY_MS);
}

/** -1, 0 or 1 by calendar order. Both arguments are validated like `parse`. */
export function compareIsoDate(a: IsoDate, b: IsoDate): -1 | 0 | 1 {
  const left = parse(a);
  const right = parse(b);
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/** The Monday on or before `d`: weeks run Monday to Sunday. */
export function weekStart(d: IsoDate): IsoDate {
  const instant = parse(d);
  const weekday = new Date(instant).getUTCDay();
  return format(instant - ((weekday + 6) % 7) * DAY_MS);
}

/** Saturday or Sunday, from the date itself (never from the locale's week definition). */
export function isWeekend(d: IsoDate): boolean {
  const weekday = new Date(parse(d)).getUTCDay();
  return weekday === 0 || weekday === 6;
}

/** The first day of the month of `d`. */
export function monthStart(d: IsoDate): IsoDate {
  parse(d);
  return `${d.slice(0, -2)}01`;
}

/** The first day of the month `n` months after the month of `d` (`n` may be negative). */
export function addMonths(d: IsoDate, n: number): IsoDate {
  const date = new Date(parse(d));
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + n);
  return format(date.getTime());
}

/** The seven days of the week that starts at `start`, in order. */
export function weekDays(start: IsoDate): IsoDate[] {
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

/** Formats a calendar day in `locale`; the zone is forced to UTC so the day cannot shift. */
export function formatIsoDate(
  d: IsoDate,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): string {
  return dateFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(parse(d)));
}
