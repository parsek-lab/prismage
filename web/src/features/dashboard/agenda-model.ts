import { TASK_STATUSES, type Task, type TaskStatus } from 'shared';
import {
  AGENDA_FIRST_WEEK,
  AGENDA_LAST_WEEK,
  addDays,
  compareIsoDate,
  weekDays,
  weekStart,
  type IsoDate,
} from './agenda-dates';

export type AgendaGroupKind = 'overdue' | 'today' | 'beforeWeek' | 'day' | 'later' | 'undated';

export type AgendaGroup = {
  kind: AgendaGroupKind;
  /** The group day for `day` and `today`; `null` for the other groups. */
  date: IsoDate | null;
  /** Tasks in server order. */
  tasks: Task[];
  /** Whether every task of the group's date set is loaded; see the completeness rules. */
  complete: boolean;
  /** A day group before today. */
  overdue: boolean;
  isToday: boolean;
};

export type AgendaDay = {
  date: IsoDate;
  count: number;
  /** One status per loaded task of the day, in status order (the calendar's dots). */
  statuses: TaskStatus[];
  complete: boolean;
  overdue: boolean;
  isToday: boolean;
};

export type AgendaBanner = 'unordered' | 'truncated' | 'truncatedUndated';

export type Agenda = {
  /** Monday first, seven days. */
  days: AgendaDay[];
  /** Display order, visible groups only. */
  groups: AgendaGroup[];
  banner: AgendaBanner | null;
  /** The last loaded due date at the cap; `undefined` when the response is not truncated. */
  boundary: IsoDate | null | undefined;
};

/**
 * The kind of date set a due date belongs to, applied in order (section 4.7). Ordering uses
 * `compareIsoDate`: derived days outside 0000…9999 do not compare lexically with API dates.
 */
function groupKey(dueDate: IsoDate | null, today: IsoDate, start: IsoDate, end: IsoDate): string {
  if (dueDate === null) return 'undated';
  if (compareIsoDate(dueDate, start) >= 0 && compareIsoDate(dueDate, end) <= 0)
    return `day:${dueDate}`;
  if (compareIsoDate(dueDate, today) < 0) return 'overdue';
  if (dueDate === today) return 'today';
  if (compareIsoDate(dueDate, start) < 0) return 'beforeWeek';
  return 'later';
}

/** Whether the server order (due date ascending, undated last) is violated by `current`. */
function breaksOrder(previous: Task, current: Task): boolean {
  if (previous.dueDate === null) return current.dueDate !== null;
  if (current.dueDate === null) return false;
  return compareIsoDate(previous.dueDate, current.dueDate) > 0;
}

type Candidate = {
  kind: AgendaGroupKind;
  date: IsoDate | null;
  /** Greatest member date of the group's date set; `null` for `later` and `undated`. */
  sup: IsoDate | null;
  tasks: Task[];
};

/**
 * Builds the agenda of one week from the task-list response.
 *
 * The response is capped by the server (`limit`). Below the cap every group is complete. At the cap
 * the response is the first `limit` rows in due-date order, so a group is complete exactly when all
 * of its member dates are before the last loaded due date. An unordered response at the cap proves
 * nothing and every group is incomplete. `sup` is the greatest member date of each group's date set.
 *
 * `weekStart` must be a canonical Monday inside `[AGENDA_FIRST_WEEK, AGENDA_LAST_WEEK]`, and `today`
 * must be canonical; anything else throws instead of grouping. Ordering is ordinal, never lexical.
 */
export function buildAgenda(input: {
  items: readonly Task[];
  today: IsoDate;
  weekStart: IsoDate;
  limit: number;
}): Agenda {
  const { items, limit } = input;
  const start = input.weekStart;
  if (
    weekStart(start) !== start ||
    compareIsoDate(start, AGENDA_FIRST_WEEK) < 0 ||
    compareIsoDate(start, AGENDA_LAST_WEEK) > 0
  )
    throw new RangeError(`Invalid agenda week: ${start}`);
  // `addDays(today, 0)` validates the canonical form and throws for malformed input.
  const today = addDays(input.today, 0);
  const end = addDays(start, 6);
  const truncated = items.length >= limit;
  const ordered = items.every((task, index) => {
    if (index === 0) return true;
    const previous = items[index - 1];
    return previous !== undefined && !breaksOrder(previous, task);
  });
  const last = items[items.length - 1];
  const boundary: IsoDate | null = last ? last.dueDate : null;

  const buckets = new Map<string, Task[]>();
  for (const task of items) {
    const key = groupKey(task.dueDate, today, start, end);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(task);
    else buckets.set(key, [task]);
  }
  const tasksOf = (key: string): Task[] => buckets.get(key) ?? [];

  const completeFor = (kind: AgendaGroupKind, sup: IsoDate | null): boolean => {
    if (!truncated) return true;
    if (!ordered) return false;
    if (boundary === null) return kind !== 'undated';
    return sup !== null && compareIsoDate(sup, boundary) < 0;
  };

  const days: AgendaDay[] = weekDays(start).map((date) => ({
    date,
    count: tasksOf(`day:${date}`).length,
    statuses: tasksOf(`day:${date}`)
      .map((task) => task.status)
      .sort((a, b) => TASK_STATUSES.indexOf(a) - TASK_STATUSES.indexOf(b)),
    complete: completeFor('day', date),
    overdue: compareIsoDate(date, today) < 0,
    isToday: date === today,
  }));

  const yesterday = addDays(today, -1);
  const overdueSup =
    compareIsoDate(yesterday, start) >= 0 && compareIsoDate(yesterday, end) <= 0
      ? addDays(start, -1)
      : yesterday;
  const candidates: Candidate[] = [
    { kind: 'overdue', date: null, sup: overdueSup, tasks: tasksOf('overdue') },
    ...(compareIsoDate(today, start) >= 0 && compareIsoDate(today, end) <= 0
      ? []
      : [{ kind: 'today' as const, date: today, sup: today, tasks: tasksOf('today') }]),
    ...(compareIsoDate(start, addDays(today, 1)) > 0
      ? [
          {
            kind: 'beforeWeek' as const,
            date: null,
            sup: addDays(start, -1),
            tasks: tasksOf('beforeWeek'),
          },
        ]
      : []),
    ...days.map((day) => ({
      kind: 'day' as const,
      date: day.date,
      sup: day.date,
      tasks: tasksOf(`day:${day.date}`),
    })),
    { kind: 'later', date: null, sup: null, tasks: tasksOf('later') },
    { kind: 'undated', date: null, sup: null, tasks: tasksOf('undated') },
  ];

  const groups: AgendaGroup[] = candidates
    .map((candidate) => ({
      ...candidate,
      complete: completeFor(candidate.kind, candidate.sup),
    }))
    .filter(
      (group) =>
        group.kind === 'day' || group.kind === 'today' || group.tasks.length > 0 || !group.complete,
    )
    .map(({ kind, date, tasks, complete }) => ({
      kind,
      date,
      tasks,
      complete,
      overdue: date !== null && compareIsoDate(date, today) < 0,
      isToday: date !== null && date === today,
    }));

  const banner: AgendaBanner | null = !truncated
    ? null
    : !ordered
      ? 'unordered'
      : boundary === null
        ? 'truncatedUndated'
        : 'truncated';

  return { days, groups, banner, boundary: truncated ? boundary : undefined };
}
