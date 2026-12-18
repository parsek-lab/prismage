import { useEffect, useState } from 'react';

/** Wait after the last keystroke before a typed value reaches a query key (same as the palette). */
export const SEARCH_DEBOUNCE_MS = 250;

/**
 * Trails `value` by `delay` ms. Callers keep rendering the immediate value, so only the request
 * waits; the trailing edge always returns the last typed value.
 */
export function useDebouncedValue<T>(value: T, delay = SEARCH_DEBOUNCE_MS): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
