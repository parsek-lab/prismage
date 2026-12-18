export const NOTIFICATIONS_SHOWN_KEY = 'prismage-dashboard-notifications-shown';

/** Whether the dashboard shows its notification list; a missing or blocked store means shown. */
export function readNotificationsShown(): boolean {
  try {
    return localStorage.getItem(NOTIFICATIONS_SHOWN_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function writeNotificationsShown(shown: boolean) {
  try {
    localStorage.setItem(NOTIFICATIONS_SHOWN_KEY, String(shown));
  } catch {
    // Storage can be unavailable; the choice still applies until the page is left.
  }
}
