export type CalendarView = 'week' | 'month';

export const CALENDAR_VIEW_KEY = 'prismage-dashboard-calendar-view';

/** The remembered view; a missing, invalid or blocked store means the week view. */
export function readCalendarView(): CalendarView {
  try {
    return localStorage.getItem(CALENDAR_VIEW_KEY) === 'month' ? 'month' : 'week';
  } catch {
    return 'week';
  }
}

export function writeCalendarView(view: CalendarView) {
  try {
    localStorage.setItem(CALENDAR_VIEW_KEY, view);
  } catch {
    // Storage can be unavailable; the choice still applies until the page is left.
  }
}
