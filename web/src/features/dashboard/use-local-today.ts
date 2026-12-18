import { useEffect, useState } from 'react';
import { today } from '@/features/tasks/due-date';
import type { IsoDate } from './agenda-dates';

/** Added to the next local midnight, so a timer never fires just before the day changes. */
const MIDNIGHT_SLACK_MS = 1000;

function untilNextLocalMidnight(now: Date): number {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return midnight.getTime() - now.getTime() + MIDNIGHT_SLACK_MS;
}

/**
 * The browser's local calendar day, re-read at local midnight, when the page becomes visible and
 * on window focus. Sleep and time-zone changes can skip the timer, so the day is always read from
 * the clock; an unchanged day keeps the same state value.
 */
export function useLocalToday(): IsoDate {
  const [current, setCurrent] = useState<IsoDate>(() => today());

  useEffect(() => {
    let timer: number | undefined;

    const read = () => {
      const next = today();
      setCurrent((previous) => (previous === next ? previous : next));
    };
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        read();
        arm();
      }, untilNextLocalMidnight(new Date()));
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      read();
      arm();
    };
    const onFocus = () => {
      read();
      arm();
    };

    arm();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  return current;
}
