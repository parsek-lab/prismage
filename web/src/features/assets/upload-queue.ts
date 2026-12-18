import { assetNameSchema, type ProjectAsset, type UploadSettings } from 'shared';
import { ApiClientError } from '@/lib/api';
import { MULTIPART_BYTES, uploadContentType } from './upload-utils';

/** Hard cap on selected files; the status line reports what did not fit. */
export const MAX_QUEUE_ROWS = 50;
/** Rows in a network stage that may run at once. */
export const MAX_PARALLEL = 3;
/** Multipart transfers that may run at once (the SDK already opens six part requests). */
export const MAX_PARALLEL_MULTIPART = 1;

export type RejectReason = 'name' | 'type' | 'size';
export type FailReason =
  'validation' | 'permission' | 'archived' | 'unavailable' | 'unconfirmed' | 'failed';
export type RowStatus =
  | 'rejected'
  | 'queued'
  | 'waiting'
  | 'uploading'
  | 'completing'
  | 'tagging'
  | 'uploaded'
  | 'failed'
  | 'cancelled';
export type Stage = 'transfer' | 'complete' | 'tags';

export type QueueRow = {
  /** Stable for the row's life; React key. */
  id: string;
  file: File;
  status: RowStatus;
  rejectReason?: RejectReason;
  failReason?: FailReason;
  /** Transfer percent, 0..100. */
  progress: number;
  /** Incremented on every move to `waiting`; stale results are ignored. */
  attempt: number;
  /** Snapshot of the batch tags taken on the move to `waiting`. */
  tags: string[];
  assetId?: string;
  link?: ProjectAsset;
};

export type QueueState = { rows: QueueRow[]; skipped: number };

export type Summary = {
  total: number;
  uploaded: number;
  failed: number;
  cancelled: number;
  rejected: number;
  queued: number;
  active: number;
  started: boolean;
  percent: number;
};

const NETWORK_STATUSES = new Set<RowStatus>(['uploading', 'completing', 'tagging']);

/** The first upload rule the file breaks, or null. */
export function rejectReason(file: File, settings: UploadSettings): RejectReason | null {
  if (!assetNameSchema.safeParse(file.name).success) return 'name';
  if (!settings.allowedTypes.some((allowed) => allowed === uploadContentType(file))) return 'type';
  if (file.size > settings.maxBytes) return 'size';
  return null;
}

/** The stage the row has to resume from. */
export function stageOf(row: QueueRow): Stage {
  if (row.link) return 'tags';
  if (row.assetId) return 'complete';
  return 'transfer';
}

/** Whether the row can be started again after a cancellation or a failure. */
export function isRetryable(row: QueueRow): boolean {
  if (row.status === 'cancelled') return true;
  if (row.status !== 'failed') return false;
  return row.failReason !== 'unconfirmed' && row.failReason !== 'validation';
}

/** Ids of the waiting rows the scheduler may start now, in list order. */
export function nextToStart(rows: QueueRow[]): string[] {
  let active = 0;
  let large = 0;
  for (const row of rows) {
    if (!NETWORK_STATUSES.has(row.status)) continue;
    active += 1;
    if (row.status === 'uploading' && row.file.size > MULTIPART_BYTES) large += 1;
  }
  const started: string[] = [];
  for (const row of rows) {
    if (row.status !== 'waiting') continue;
    if (active >= MAX_PARALLEL) break;
    const multipart = stageOf(row) === 'transfer' && row.file.size > MULTIPART_BYTES;
    if (multipart && large >= MAX_PARALLEL_MULTIPART) continue;
    started.push(row.id);
    active += 1;
    if (multipart) large += 1;
  }
  return started;
}

/** Maps a failure to the reason shown to the user. */
export function failReason(error: unknown, stage: Stage): FailReason {
  if (!(error instanceof ApiClientError)) return 'failed';
  switch (error.code) {
    case 'VALIDATION_ERROR':
      return 'validation';
    case 'FORBIDDEN':
    case 'INSUFFICIENT_SCOPE':
    case 'UNAUTHENTICATED':
      return 'permission';
    case 'TASK_ARCHIVED':
      return 'archived';
    case 'INVALID_REFERENCE':
      return 'unavailable';
    case 'NOT_FOUND':
      return stage === 'complete' ? 'unconfirmed' : 'unavailable';
    default:
      return 'failed';
  }
}

function fraction(row: QueueRow): number {
  switch (row.status) {
    case 'uploaded':
    case 'completing':
    case 'tagging':
      return 1;
    case 'uploading':
      return row.progress / 100;
    case 'failed':
      return row.assetId ? 1 : 0;
    default:
      return 0;
  }
}

const COUNTED_STATUSES = new Set<RowStatus>([
  'waiting',
  'uploading',
  'completing',
  'tagging',
  'uploaded',
  'failed',
]);

export function summarize(rows: QueueRow[]): Summary {
  let total = 0;
  let uploaded = 0;
  let failed = 0;
  let cancelled = 0;
  let rejected = 0;
  let queued = 0;
  let active = 0;
  let started = false;
  let weighted = 0;
  let weight = 0;
  for (const row of rows) {
    if (row.status !== 'rejected') total += 1;
    if (row.link) uploaded += 1;
    if (row.status === 'failed') failed += 1;
    if (row.status === 'cancelled') cancelled += 1;
    if (row.status === 'rejected') rejected += 1;
    if (row.status === 'queued') queued += 1;
    if (row.status === 'waiting' || NETWORK_STATUSES.has(row.status)) active += 1;
    if (row.status !== 'queued' && row.status !== 'rejected') started = true;
    if (COUNTED_STATUSES.has(row.status)) {
      const size = Math.max(row.file.size, 1);
      weight += size;
      weighted += size * fraction(row);
    }
  }
  return {
    total,
    uploaded,
    failed,
    cancelled,
    rejected,
    queued,
    active,
    started,
    percent: weight === 0 ? 0 : Math.floor((100 * weighted) / weight),
  };
}

export type QueueAction =
  | { type: 'add'; files: File[]; settings: UploadSettings; ids: string[] }
  | { type: 'start'; tags: string[]; settings: UploadSettings }
  | { type: 'begin'; id: string; attempt: number }
  | { type: 'progress'; id: string; attempt: number; percent: number }
  | { type: 'transferred'; id: string; attempt: number; assetId: string }
  | { type: 'completed'; id: string; attempt: number; link: ProjectAsset }
  | { type: 'tagged'; id: string; attempt: number }
  | { type: 'fail'; id: string; attempt: number; reason: FailReason }
  | { type: 'cancel'; id: string }
  | { type: 'cancelAll' }
  | { type: 'remove'; id: string }
  | { type: 'retry'; id: string; tags: string[] }
  | { type: 'retryFailed'; tags: string[] }
  | { type: 'clear' };

const REMOVABLE = new Set<RowStatus>(['queued', 'waiting', 'rejected', 'failed', 'cancelled']);

/** Replaces one row, leaving the rest of the state untouched. */
function patch(state: QueueState, id: string, change: Partial<QueueRow>): QueueState {
  return {
    ...state,
    rows: state.rows.map((row) => (row.id === id ? { ...row, ...change } : row)),
  };
}

/** The row named by an action, when the action still applies to its current attempt and status. */
function target(
  state: QueueState,
  action: { id: string; attempt: number },
  from: RowStatus | RowStatus[],
): QueueRow | null {
  const row = state.rows.find((entry) => entry.id === action.id);
  if (!row || row.attempt !== action.attempt) return null;
  const statuses = Array.isArray(from) ? from : [from];
  return statuses.includes(row.status) ? row : null;
}

function waiting(row: QueueRow, tags: string[]): QueueRow {
  return {
    ...row,
    status: 'waiting',
    attempt: row.attempt + 1,
    tags: [...tags],
    failReason: undefined,
    progress: row.assetId ? 100 : 0,
  };
}

export function queueReducer(state: QueueState, action: QueueAction): QueueState {
  switch (action.type) {
    case 'add': {
      const room = Math.max(MAX_QUEUE_ROWS - state.rows.length, 0);
      const taken = Math.min(room, action.files.length);
      const appended = action.files.slice(0, taken).map((file, index): QueueRow => {
        const reason = rejectReason(file, action.settings);
        return {
          id: action.ids[index]!,
          file,
          status: reason ? 'rejected' : 'queued',
          rejectReason: reason ?? undefined,
          progress: 0,
          attempt: 0,
          tags: [],
        };
      });
      return { rows: [...state.rows, ...appended], skipped: action.files.length - taken };
    }
    case 'start': {
      let changed = false;
      const rows = state.rows.map((row) => {
        if (row.status !== 'queued') return row;
        const reason = rejectReason(row.file, action.settings);
        changed = true;
        if (reason) return { ...row, status: 'rejected', rejectReason: reason } satisfies QueueRow;
        return waiting(row, action.tags);
      });
      return changed ? { ...state, rows } : state;
    }
    case 'begin': {
      const row = target(state, action, 'waiting');
      if (!row) return state;
      return patch(state, row.id, { status: stageStatus(stageOf(row)) });
    }
    case 'progress': {
      const row = target(state, action, 'uploading');
      if (!row) return state;
      return patch(state, row.id, {
        progress: Math.min(100, Math.max(0, action.percent)),
      });
    }
    case 'transferred': {
      const row = target(state, action, 'uploading');
      if (!row) return state;
      return patch(state, row.id, {
        status: 'completing',
        assetId: action.assetId,
        progress: 100,
      });
    }
    case 'completed': {
      const row = target(state, action, 'completing');
      if (!row) return state;
      return patch(state, row.id, {
        link: action.link,
        status: row.tags.length > 0 ? 'tagging' : 'uploaded',
      });
    }
    case 'tagged': {
      const row = target(state, action, 'tagging');
      if (!row) return state;
      return patch(state, row.id, { status: 'uploaded' });
    }
    case 'fail': {
      const row = target(state, action, ['uploading', 'completing', 'tagging']);
      if (!row) return state;
      return patch(state, row.id, { status: 'failed', failReason: action.reason });
    }
    case 'cancel': {
      const row = state.rows.find((entry) => entry.id === action.id);
      if (!row || row.status !== 'uploading') return state;
      return patch(state, row.id, { status: 'cancelled' });
    }
    case 'cancelAll': {
      let changed = false;
      const rows = state.rows.map((row) => {
        if (row.status === 'waiting') {
          changed = true;
          return { ...row, status: 'queued' } satisfies QueueRow;
        }
        if (row.status === 'uploading') {
          changed = true;
          return { ...row, status: 'cancelled' } satisfies QueueRow;
        }
        return row;
      });
      return changed ? { ...state, rows } : state;
    }
    case 'remove': {
      const row = state.rows.find((entry) => entry.id === action.id);
      if (!row || !REMOVABLE.has(row.status)) return state;
      return { ...state, rows: state.rows.filter((entry) => entry.id !== action.id) };
    }
    case 'retry': {
      const row = state.rows.find((entry) => entry.id === action.id);
      if (!row || !isRetryable(row)) return state;
      return patch(state, row.id, waiting(row, action.tags));
    }
    case 'retryFailed': {
      let changed = false;
      const rows = state.rows.map((row) => {
        if (row.status !== 'failed' || !isRetryable(row)) return row;
        changed = true;
        return waiting(row, action.tags);
      });
      return changed ? { ...state, rows } : state;
    }
    case 'clear': {
      if (summarize(state.rows).active > 0) return state;
      return { rows: [], skipped: 0 };
    }
  }
}

function stageStatus(stage: Stage): RowStatus {
  return stage === 'transfer' ? 'uploading' : stage === 'complete' ? 'completing' : 'tagging';
}
