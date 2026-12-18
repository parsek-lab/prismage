import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { UploadSettings } from 'shared';
import { useRefreshAssets } from './use-assets';
import {
  failReason,
  nextToStart,
  queueReducer,
  stageOf,
  summarize,
  type QueueRow,
  type QueueState,
  type Stage,
} from './upload-queue';
import { completeAsset, setAssetTags, transferAsset } from './upload-utils';

const EMPTY: QueueState = { rows: [], skipped: 0 };

type Input = { projectId: string; taskId?: string; settings: UploadSettings };

/** Drives the upload queue: one reducer, bounded concurrency, honest cancellation. */
export function useUploadQueue({ projectId, taskId, settings }: Input) {
  const [state, dispatch] = useReducer(queueReducer, EMPTY);
  const controllers = useRef(new Map<string, AbortController>());
  const launched = useRef(new Set<string>());
  const disposed = useRef(false);
  const dirty = useRef(false);
  const latestSettings = useRef(settings);
  const refresh = useRefreshAssets();
  const latestRefresh = useRef(refresh);

  useEffect(() => {
    latestSettings.current = settings;
    latestRefresh.current = refresh;
  });

  // StrictMode runs setup, cleanup, setup: the probe must not leave the queue disposed.
  useEffect(() => {
    const map = controllers.current;
    disposed.current = false;
    return () => {
      disposed.current = true;
      for (const controller of map.values()) controller.abort();
      map.clear();
      if (dirty.current) {
        dirty.current = false;
        latestRefresh.current();
      }
    };
  }, []);

  const run = useCallback(
    async (row: QueueRow) => {
      const { id, attempt } = row;
      const controller = new AbortController();
      let stage: Stage = stageOf(row);
      let assetId = row.assetId;
      let link = row.link;
      try {
        if (stage === 'transfer') {
          controllers.current.set(id, controller);
          try {
            assetId = await transferAsset(
              projectId,
              row.file,
              latestSettings.current,
              (percent) => {
                if (!controller.signal.aborted && !disposed.current)
                  dispatch({ type: 'progress', id, attempt, percent });
              },
              taskId,
              controller.signal,
            );
          } finally {
            // A late settlement of an old attempt must never remove a retry's controller.
            if (controllers.current.get(id) === controller) controllers.current.delete(id);
          }
          if (controller.signal.aborted || disposed.current) return;
          dispatch({ type: 'transferred', id, attempt, assetId });
        }
        if (!link) {
          stage = 'complete';
          if (disposed.current) return;
          link = await completeAsset(projectId, assetId!, taskId);
          dirty.current = true;
          if (disposed.current) {
            latestRefresh.current();
            return;
          }
          dispatch({ type: 'completed', id, attempt, link });
        }
        // A tags-only retry patches even an empty selection, because an earlier PATCH may have
        // committed before failing.
        if (row.link || row.tags.length > 0) {
          stage = 'tags';
          if (disposed.current) return;
          await setAssetTags(link.id, row.tags);
          dirty.current = true;
          if (disposed.current) {
            latestRefresh.current();
            return;
          }
          dispatch({ type: 'tagged', id, attempt });
        }
      } catch (error) {
        if (controller.signal.aborted || disposed.current) return;
        const reason = failReason(error, stage);
        if (stage === 'complete' && reason === 'unconfirmed') dirty.current = true;
        dispatch({ type: 'fail', id, attempt, reason });
      }
    },
    [projectId, taskId],
  );

  useEffect(() => {
    const starts = nextToStart(state.rows);
    if (starts.length === 0) return;
    for (const id of starts) {
      const row = state.rows.find((entry) => entry.id === id);
      if (!row) continue;
      const key = `${id}:${row.attempt}`;
      if (launched.current.has(key)) continue;
      launched.current.add(key);
      dispatch({ type: 'begin', id, attempt: row.attempt });
      void run(row);
    }
  }, [state.rows, run]);

  const summary = useMemo(() => summarize(state.rows), [state.rows]);

  useEffect(() => {
    if (summary.active > 0 || !dirty.current) return;
    dirty.current = false;
    latestRefresh.current();
  }, [summary.active]);

  useEffect(() => {
    if (summary.active === 0) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [summary.active]);

  const add = useCallback((files: File[]) => {
    if (latestSettings.current.allowedTypes.length === 0) return;
    dispatch({
      type: 'add',
      files,
      settings: latestSettings.current,
      ids: files.map(() => crypto.randomUUID()),
    });
  }, []);

  const start = useCallback((tags: string[]) => {
    dispatch({ type: 'start', tags, settings: latestSettings.current });
  }, []);

  const retry = useCallback((id: string, tags: string[]) => {
    dispatch({ type: 'retry', id, tags });
  }, []);

  const retryFailed = useCallback((tags: string[]) => {
    dispatch({ type: 'retryFailed', tags });
  }, []);

  const cancel = useCallback((id: string) => {
    controllers.current.get(id)?.abort();
    dispatch({ type: 'cancel', id });
  }, []);

  const cancelAll = useCallback(() => {
    for (const controller of controllers.current.values()) controller.abort();
    dispatch({ type: 'cancelAll' });
  }, []);

  const remove = useCallback((id: string) => dispatch({ type: 'remove', id }), []);
  const clear = useCallback(() => dispatch({ type: 'clear' }), []);

  return {
    rows: state.rows,
    skipped: state.skipped,
    summary,
    add,
    start,
    retry,
    retryFailed,
    cancel,
    cancelAll,
    remove,
    clear,
  };
}
