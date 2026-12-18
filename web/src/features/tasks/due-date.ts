/** Local calendar day as `YYYY-MM-DD` (calendar dates are never derived from UTC). */
export function today(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/** `overdue`: before today; `today`: today; `soon`: the next two days; otherwise `later`. */
export type DueState = 'overdue' | 'today' | 'soon' | 'later';

export function dueState(dueDate: string | null, now = new Date()): DueState {
  if (!dueDate) return 'later';
  const current = today(now);
  if (dueDate < current) return 'overdue';
  if (dueDate === current) return 'today';
  const limit = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
  return dueDate <= today(limit) ? 'soon' : 'later';
}
