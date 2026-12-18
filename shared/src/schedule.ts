/** Minutes of work in one working day; working days are Monday to Friday (no holidays). */
export const WORKDAY_MINUTES = 480;

/** One readable, unfinished task and its readable, unfinished direct subtasks. */
export type ScheduleNode = {
  durationMinutes: number | null;
  children: ScheduleNode[];
};

export type ScheduleTotals = {
  /** Sum of the estimates of every leaf. */
  effortMinutes: number;
  /** Longest chain of leaf estimates from the node down; a parent's own estimate is ignored. */
  criticalPathMinutes: number;
  /** Leaves without an estimate (counted as 0). */
  unestimated: number;
  /** Nodes with subtasks that also carry an estimate of their own (ignored). */
  ignoredOwn: number;
};

export function rollup(node: ScheduleNode): ScheduleTotals {
  if (node.children.length === 0) {
    const minutes = node.durationMinutes ?? 0;
    return {
      effortMinutes: minutes,
      criticalPathMinutes: minutes,
      unestimated: node.durationMinutes === null ? 1 : 0,
      ignoredOwn: 0,
    };
  }
  const parts = node.children.map(rollup);
  return {
    effortMinutes: parts.reduce((sum, part) => sum + part.effortMinutes, 0),
    criticalPathMinutes: Math.max(...parts.map((part) => part.criticalPathMinutes)),
    unestimated: parts.reduce((sum, part) => sum + part.unestimated, 0),
    ignoredOwn:
      (node.durationMinutes === null ? 0 : 1) +
      parts.reduce((sum, part) => sum + part.ignoredOwn, 0),
  };
}

const DAY_MS = 86_400_000;
const parse = (date: string) => Date.parse(`${date}T00:00:00Z`);
const format = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const isWeekend = (ms: number) => [0, 6].includes(new Date(ms).getUTCDay());

/** Latest working day (`YYYY-MM-DD`) on which `minutes` of work can start and still end by `dueDate`. */
export function latestStart(dueDate: string, minutes: number): string {
  let day = parse(dueDate);
  while (isWeekend(day)) day -= DAY_MS;
  // Day granularity: any part of a day takes the whole day.
  let remaining = Math.max(1, Math.ceil(minutes / WORKDAY_MINUTES)) - 1;
  while (remaining > 0) {
    day -= DAY_MS;
    if (!isWeekend(day)) remaining--;
  }
  return format(day);
}
