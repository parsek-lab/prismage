import { useSyncExternalStore } from 'react';
import { useMe } from './use-me';

export const ADMIN_MODE_KEY = 'prismage.adminMode';
const changeEvent = 'prismage:admin-mode';
let fallback = false;
function read() {
  try {
    return localStorage.getItem(ADMIN_MODE_KEY) === 'true';
  } catch {
    return fallback;
  }
}
function subscribe(notify: () => void) {
  window.addEventListener('storage', notify);
  window.addEventListener(changeEvent, notify);
  return () => {
    window.removeEventListener('storage', notify);
    window.removeEventListener(changeEvent, notify);
  };
}
function setEnabled(value: boolean) {
  fallback = value;
  try {
    localStorage.setItem(ADMIN_MODE_KEY, String(value));
  } catch {
    // Storage can be unavailable; the toggle still works for this page session.
  }
  window.dispatchEvent(new Event(changeEvent));
}

/** UI preference only. The server authorizes the current user's admin flag. */
export function useAdminMode() {
  const me = useMe();
  const stored = useSyncExternalStore(subscribe, read, () => false);
  return { enabled: !!me.data?.isAdmin && stored, setEnabled };
}
