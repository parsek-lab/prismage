import { useCallback, useMemo, useRef, useState } from 'react';
import { ApiClientError } from '@/lib/api';

type PreviewState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; error: unknown };

/**
 * The read-only inventory behind a lifecycle confirmation. Each `load` discards the previous
 * result at once, and a response that arrives after a newer `load` or a `reset` is ignored, so a
 * late answer can never restore an outdated inventory or fingerprint.
 */
export function useLifecyclePreview<T>() {
  const [state, setState] = useState<PreviewState<T>>({ status: 'idle' });
  const latest = useRef(0);
  const load = useCallback((request: () => Promise<T>) => {
    const id = ++latest.current;
    setState({ status: 'loading' });
    request().then(
      (data) => {
        if (latest.current === id) setState({ status: 'ready', data });
      },
      (error: unknown) => {
        if (latest.current === id) setState({ status: 'error', error });
      },
    );
  }, []);
  const reset = useCallback(() => {
    latest.current++;
    setState({ status: 'idle' });
  }, []);
  return { state, load, reset };
}

/**
 * One mutation at a time, decided synchronously: `start` refuses while a request is in flight,
 * before React has rendered the pending state; `settle` releases it once the request has ended.
 */
export function useSingleFlight() {
  const busy = useRef(false);
  return useMemo(
    () => ({
      busy: () => busy.current,
      start: () => {
        if (busy.current) return false;
        busy.current = true;
        return true;
      },
      settle: () => {
        busy.current = false;
      },
    }),
    [],
  );
}

/** Refusals that mean the previewed inventory no longer holds: only a new preview can continue. */
const STALE_CODES = [
  'LIFECYCLE_STALE',
  'ASSETS_CONFIRMATION_REQUIRED',
  'ASSET_ASSOCIATION_CONFLICT',
];
export const isStalePreviewError = (error: unknown) =>
  error instanceof ApiClientError && STALE_CODES.includes(error.code);
