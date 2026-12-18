// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DEFAULT_UPLOAD_SETTINGS, type ProjectAsset, type UploadSettings } from 'shared';
import { ApiClientError } from '@/lib/api';
import {
  failReason,
  isRetryable,
  MAX_QUEUE_ROWS,
  nextToStart,
  queueReducer,
  rejectReason,
  stageOf,
  summarize,
  type QueueAction,
  type QueueRow,
  type QueueState,
} from './upload-queue';
import { MULTIPART_BYTES } from './upload-utils';

const LARGE = MULTIPART_BYTES + 1;
const settings: UploadSettings = DEFAULT_UPLOAD_SETTINGS;

const file = (name = 'a.png', size = 1, type = 'image/png') =>
  new File([new Uint8Array(size)], name, { type });

const link = {} as ProjectAsset;

let counter = 0;
const ids = (count: number) => Array.from({ length: count }, () => `id-${++counter}`);

function row(overrides: Partial<QueueRow> = {}): QueueRow {
  return {
    id: 'r1',
    file: file(),
    status: 'queued',
    progress: 0,
    attempt: 0,
    tags: [],
    ...overrides,
  };
}

const state = (rows: QueueRow[], skipped = 0): QueueState => ({ rows, skipped });
const reduce = (rows: QueueRow[], action: QueueAction) => queueReducer(state(rows), action);

function add(files: File[], current: QueueRow[] = [], custom = settings) {
  const added = ids(files.length);
  const next = queueReducer(state(current), { type: 'add', files, settings: custom, ids: added });
  return { state: next, added };
}

describe('rejectReason', () => {
  it('accepts every allowed file and reports the first broken rule', () => {
    expect(rejectReason(file('a.png'), settings)).toBeNull();
    expect(rejectReason(file('a.html', 1, 'text/html'), settings)).toBe('type');
    expect(rejectReason(file('a.png', settings.maxBytes + 1), settings)).toBe('size');
    expect(rejectReason(file('', 1, 'image/png'), settings)).toBe('name');
    expect(rejectReason(file('   ', 1, 'image/png'), settings)).toBe('name');
    expect(rejectReason(file('a'.repeat(256), 1, 'image/png'), settings)).toBe('name');
    expect(rejectReason(file('a'.repeat(255), 1, 'image/png'), settings)).toBeNull();
  });

  it('checks name before type and type before size', () => {
    const wrong = { ...settings, maxBytes: 1 };
    expect(rejectReason(file(`${'x'.repeat(256)}.html`, 10, 'text/html'), wrong)).toBe('name');
    expect(rejectReason(file('bad.html', 10, 'text/html'), wrong)).toBe('type');
    expect(rejectReason(file('ok.png', 10), wrong)).toBe('size');
  });

  it('accepts Markdown and ZIP variants as isUploadable does', () => {
    expect(rejectReason(new File(['x'], 'n.md', { type: 'text/plain' }), settings)).toBeNull();
    for (const type of ['application/zip', 'application/x-zip-compressed', '']) {
      expect(rejectReason(new File(['x'], 'a.zip', { type }), settings)).toBeNull();
    }
    expect(rejectReason(file('a.png'), { ...settings, allowedTypes: ['application/pdf'] })).toBe(
      'type',
    );
  });
});

describe('add', () => {
  it('appends valid and rejected rows in input order with unique ids', () => {
    const files = [file('a.png'), file('b.html', 1, 'text/html'), file('c.png')];
    const { state: next, added } = add(files);
    expect(next.rows.map((entry) => entry.status)).toEqual(['queued', 'rejected', 'queued']);
    expect(next.rows.map((entry) => entry.id)).toEqual(added);
    expect(new Set(next.rows.map((entry) => entry.id)).size).toBe(3);
    expect(next.rows[1]?.rejectReason).toBe('type');
    expect(next.rows[0]).toMatchObject({ progress: 0, attempt: 0, tags: [] });
    expect(next.skipped).toBe(0);
  });

  it('caps the list at MAX_QUEUE_ROWS and reports what did not fit', () => {
    const { state: full } = add(Array.from({ length: 48 }, (_, index) => file(`f${index}.png`)));
    expect(full.rows).toHaveLength(48);
    const { state: capped } = add(
      Array.from({ length: 5 }, (_, index) => file(`g${index}.png`)),
      full.rows,
    );
    expect(capped.rows).toHaveLength(MAX_QUEUE_ROWS);
    expect(capped.skipped).toBe(3);
    expect(capped.rows.at(-1)?.file.name).toBe('g1.png');
    const { state: reset } = add([file('h.png')], full.rows);
    expect(reset.skipped).toBe(0);
    expect(reset.rows).toHaveLength(49);
    const fullRows = Array.from({ length: MAX_QUEUE_ROWS }, (_, index) => row({ id: `f${index}` }));
    const { state: zero } = add([file('x.png'), file('y.png')], fullRows);
    expect(zero.rows).toHaveLength(MAX_QUEUE_ROWS);
    expect(zero.skipped).toBe(2);
  });
});

describe('start', () => {
  it('moves only queued rows to waiting with a new attempt and a tag snapshot', () => {
    const rows = [
      row({ id: 'a', status: 'queued' }),
      row({ id: 'b', status: 'rejected', rejectReason: 'type' }),
      row({ id: 'c', status: 'uploaded', link }),
      row({ id: 'd', status: 'failed', failReason: 'failed' }),
    ];
    const next = reduce(rows, { type: 'start', tags: ['docs'], settings });
    expect(next.rows.map((entry) => entry.status)).toEqual([
      'waiting',
      'rejected',
      'uploaded',
      'failed',
    ]);
    expect(next.rows[0]).toMatchObject({ attempt: 1, tags: ['docs'] });
    expect(next.rows[1]).toBe(rows[1]);
    expect(next.rows[2]).toBe(rows[2]);
  });

  it('rejects a queued row that no longer passes the settings', () => {
    const next = reduce([row({ id: 'a', status: 'queued' })], {
      type: 'start',
      tags: [],
      settings: { ...settings, maxBytes: 0 },
    });
    expect(next.rows[0]).toMatchObject({ status: 'rejected', rejectReason: 'size' });
  });
});

describe('nextToStart', () => {
  const waiting = (id: string, size = 1) =>
    row({ id, status: 'waiting', file: file(`${id}.png`, size) });

  it('starts at most three waiting rows in order', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => waiting(id));
    expect(nextToStart(rows)).toEqual(['a', 'b', 'c']);
  });

  it('counts rows already in a network stage', () => {
    const rows = [
      row({ id: 'u1', status: 'uploading' }),
      row({ id: 'c1', status: 'completing' }),
      waiting('w1'),
      waiting('w2'),
    ];
    expect(nextToStart(rows)).toEqual(['w1']);
    expect(
      nextToStart([...rows.slice(0, 2), row({ id: 't1', status: 'tagging' }), waiting('w1')]),
    ).toEqual([]);
  });

  it('allows one multipart transfer but keeps smaller files moving', () => {
    const rows = [waiting('big1', LARGE), waiting('big2', LARGE), waiting('small')];
    expect(nextToStart(rows)).toEqual(['big1', 'small']);
  });

  it('lets completion and tag retries run alongside a large transfer', () => {
    const rows = [
      row({ id: 'active', status: 'uploading', file: file('active.png', LARGE) }),
      row({ id: 'complete', status: 'waiting', file: file('complete.png', LARGE), assetId: 'a' }),
      row({ id: 'tags', status: 'waiting', file: file('tags.png', LARGE), assetId: 'b', link }),
    ];
    expect(nextToStart(rows)).toEqual(['complete', 'tags']);
  });

  it('a large upload blocks large rows only, and completing never consumes the large slot', () => {
    const rows = [
      row({ id: 'big', status: 'uploading', file: file('big.png', LARGE) }),
      waiting('big2', LARGE),
      waiting('small'),
    ];
    expect(nextToStart(rows)).toEqual(['small']);
    const completing = [
      row({ id: 'big', status: 'completing', file: file('big.png', LARGE) }),
      waiting('big2', LARGE),
    ];
    expect(nextToStart(completing)).toEqual(['big2']);
  });
});

it('counts linked assets as uploaded while tags are applying or being retried', () => {
  const rows = [
    row({ id: 'tags', status: 'tagging', assetId: 'a', link }),
    row({ id: 'retry', status: 'waiting', assetId: 'b', link }),
  ];
  expect(summarize(rows)).toMatchObject({ uploaded: 2, total: 2, active: 2 });
});

describe('stale guards', () => {
  const running = row({ id: 'a', status: 'uploading', attempt: 2 });

  it.each([
    ['progress', { type: 'progress', id: 'a', attempt: 1, percent: 50 }],
    ['transferred', { type: 'transferred', id: 'a', attempt: 1, assetId: 'x' }],
    ['completed', { type: 'completed', id: 'a', attempt: 1, link }],
    ['fail', { type: 'fail', id: 'a', attempt: 1, reason: 'failed' }],
    ['missing row', { type: 'transferred', id: 'zz', attempt: 2, assetId: 'x' }],
  ] as [string, QueueAction][])('ignores %s with an old attempt', (_name, action) => {
    const before = state([running]);
    expect(queueReducer(before, action)).toBe(before);
  });

  it('ignores transferred after a cancel', () => {
    const cancelled = queueReducer(state([running]), { type: 'cancel', id: 'a' });
    expect(cancelled.rows[0]?.status).toBe('cancelled');
    expect(
      queueReducer(cancelled, { type: 'transferred', id: 'a', attempt: 2, assetId: 'x' }),
    ).toBe(cancelled);
  });

  it('ignores actions whose from-status does not match', () => {
    const before = state([row({ id: 'a', status: 'queued', attempt: 1 })]);
    expect(queueReducer(before, { type: 'begin', id: 'a', attempt: 1 })).toBe(before);
  });
});

describe('transitions', () => {
  it('begin maps the stage to the network status', () => {
    const transferred = row({ status: 'waiting', attempt: 1, assetId: 'x' });
    const completed = row({ status: 'waiting', attempt: 1, assetId: 'x', link });
    expect(
      reduce([row({ status: 'waiting', attempt: 1 })], { type: 'begin', id: 'r1', attempt: 1 })
        .rows[0]?.status,
    ).toBe('uploading');
    expect(reduce([transferred], { type: 'begin', id: 'r1', attempt: 1 }).rows[0]?.status).toBe(
      'completing',
    );
    expect(reduce([completed], { type: 'begin', id: 'r1', attempt: 1 }).rows[0]?.status).toBe(
      'tagging',
    );
  });

  it('clamps progress and keeps it out of stale attempts', () => {
    const rows = [row({ status: 'uploading', attempt: 1 })];
    expect(
      reduce(rows, { type: 'progress', id: 'r1', attempt: 1, percent: 250 }).rows[0]?.progress,
    ).toBe(100);
    expect(
      reduce(rows, { type: 'progress', id: 'r1', attempt: 1, percent: -3 }).rows[0]?.progress,
    ).toBe(0);
  });

  it('transferred stores the asset id and completes the transfer', () => {
    const next = reduce([row({ status: 'uploading', attempt: 1 })], {
      type: 'transferred',
      id: 'r1',
      attempt: 1,
      assetId: 'asset-1',
    });
    expect(next.rows[0]).toMatchObject({ status: 'completing', assetId: 'asset-1', progress: 100 });
  });

  it('completed goes to tagging or uploaded depending on the tag snapshot', () => {
    const rows = [row({ status: 'completing', attempt: 1, assetId: 'x' })];
    const withTags = { ...rows[0]!, tags: ['docs'] };
    expect(
      reduce([withTags], { type: 'completed', id: 'r1', attempt: 1, link }).rows[0]?.status,
    ).toBe('tagging');
    expect(reduce(rows, { type: 'completed', id: 'r1', attempt: 1, link }).rows[0]).toMatchObject({
      status: 'uploaded',
      link,
    });
    expect(
      reduce([{ ...rows[0]!, status: 'tagging' }], { type: 'tagged', id: 'r1', attempt: 1 }).rows[0]
        ?.status,
    ).toBe('uploaded');
  });

  it.each(['uploading', 'completing', 'tagging'] as const)('fail from %s', (status) => {
    const next = reduce([row({ status, attempt: 1 })], {
      type: 'fail',
      id: 'r1',
      attempt: 1,
      reason: 'permission',
    });
    expect(next.rows[0]).toMatchObject({ status: 'failed', failReason: 'permission' });
  });
});

describe('retry', () => {
  it('restarts a cancelled transfer from scratch', () => {
    const next = reduce([row({ status: 'cancelled', progress: 40 })], {
      type: 'retry',
      id: 'r1',
      tags: ['a'],
    });
    expect(next.rows[0]).toMatchObject({ status: 'waiting', attempt: 1, progress: 0, tags: ['a'] });
    expect(stageOf(next.rows[0]!)).toBe('transfer');
  });

  it('resumes at complete and at tags without re-transferring', () => {
    const failedComplete = row({
      id: 'a',
      status: 'failed',
      failReason: 'permission',
      assetId: 'x',
    });
    const failedTags = row({ id: 'b', status: 'failed', failReason: 'failed', assetId: 'x', link });
    const next = reduce([failedComplete, failedTags], { type: 'retryFailed', tags: ['docs'] });
    expect(next.rows[0]).toMatchObject({ status: 'waiting', progress: 100, failReason: undefined });
    expect(stageOf(next.rows[0]!)).toBe('complete');
    expect(stageOf(next.rows[1]!)).toBe('tags');
    expect(next.rows[1]?.tags).toEqual(['docs']);
  });

  it('never retries unconfirmed or validation failures', () => {
    expect(isRetryable(row({ status: 'failed', failReason: 'unconfirmed', assetId: 'x' }))).toBe(
      false,
    );
    expect(isRetryable(row({ status: 'failed', failReason: 'validation' }))).toBe(false);
    expect(isRetryable(row({ status: 'failed', failReason: 'failed' }))).toBe(true);
    expect(isRetryable(row({ status: 'cancelled' }))).toBe(true);
    expect(isRetryable(row({ status: 'uploaded', link }))).toBe(false);
    const rows = [
      row({ id: 'a', status: 'failed', failReason: 'unconfirmed', assetId: 'x' }),
      row({ id: 'b', status: 'failed', failReason: 'failed' }),
      row({ id: 'c', status: 'cancelled' }),
    ];
    const next = reduce(rows, { type: 'retryFailed', tags: [] });
    expect(next.rows.map((entry) => entry.status)).toEqual(['failed', 'waiting', 'cancelled']);
  });
});

describe('cancelAll', () => {
  it('returns waiting rows to queued and cancels transfers only', () => {
    const rows = [
      row({ id: 'a', status: 'waiting', attempt: 1 }),
      row({ id: 'b', status: 'uploading', attempt: 1, progress: 30 }),
      row({ id: 'c', status: 'completing', attempt: 1 }),
      row({ id: 'd', status: 'tagging', attempt: 1 }),
    ];
    const next = reduce(rows, { type: 'cancelAll' });
    expect(next.rows.map((entry) => entry.status)).toEqual([
      'queued',
      'cancelled',
      'completing',
      'tagging',
    ]);
    expect(next.rows[1]?.progress).toBe(30);
  });
});

describe('remove and clear', () => {
  it('removes only settled rows', () => {
    const removable = ['queued', 'waiting', 'rejected', 'failed', 'cancelled'] as const;
    for (const status of removable) {
      const rows = [row({ status }), row({ id: 'keep', status: 'uploaded', link })];
      const next = reduce(rows, { type: 'remove', id: 'r1' });
      expect(next.rows.map((entry) => entry.id)).toEqual(['keep']);
    }
    for (const status of ['uploading', 'completing', 'tagging', 'uploaded'] as const) {
      const before = state([row({ status })]);
      expect(queueReducer(before, { type: 'remove', id: 'r1' })).toBe(before);
    }
  });

  it('clears only when nothing is active', () => {
    const active = state([row({ status: 'uploading' })], 4);
    expect(queueReducer(active, { type: 'clear' })).toBe(active);
    expect(queueReducer(state([row({ status: 'uploaded', link })], 4), { type: 'clear' })).toEqual({
      rows: [],
      skipped: 0,
    });
  });
});

describe('failReason', () => {
  it.each([
    ['VALIDATION_ERROR', 'transfer', 'validation'],
    ['FORBIDDEN', 'transfer', 'permission'],
    ['INSUFFICIENT_SCOPE', 'complete', 'permission'],
    ['UNAUTHENTICATED', 'tags', 'permission'],
    ['TASK_ARCHIVED', 'complete', 'archived'],
    ['INVALID_REFERENCE', 'tags', 'unavailable'],
    ['NOT_FOUND', 'transfer', 'unavailable'],
    ['NOT_FOUND', 'tags', 'unavailable'],
    ['NOT_FOUND', 'complete', 'unconfirmed'],
    ['BLOB_ERROR', 'transfer', 'failed'],
  ] as const)('maps %s at %s to %s', (code, stage, expected) => {
    expect(failReason(new ApiClientError(code, 400), stage)).toBe(expected);
  });

  it('falls back to failed for anything that is not an API code', () => {
    expect(failReason(new TypeError('fetch failed'), 'transfer')).toBe('failed');
    expect(failReason(new Error('Failed to retrieve the client token'), 'transfer')).toBe('failed');
    expect(failReason(new DOMException('aborted', 'AbortError'), 'complete')).toBe('failed');
  });
});

describe('summarize', () => {
  it('counts rows by status', () => {
    const rows = [
      row({ id: 'a', status: 'queued' }),
      row({ id: 'b', status: 'rejected', rejectReason: 'size' }),
      row({ id: 'c', status: 'uploaded', link }),
      row({ id: 'd', status: 'cancelled' }),
      row({ id: 'e', status: 'failed', failReason: 'failed' }),
      row({ id: 'f', status: 'failed', failReason: 'failed', assetId: 'x' }),
      row({ id: 'g', status: 'failed', failReason: 'failed', assetId: 'x', link }),
      row({ id: 'h', status: 'waiting' }),
    ];
    expect(summarize(rows)).toMatchObject({
      total: 7,
      uploaded: 2,
      failed: 3,
      cancelled: 1,
      rejected: 1,
      queued: 1,
      active: 1,
      started: true,
    });
  });

  it('weights the percent by size and ignores queued or rejected rows', () => {
    const rows = [
      row({ id: 'a', status: 'uploaded', link, file: file('a.png', 300) }),
      row({ id: 'b', status: 'uploading', progress: 50, file: file('b.png', 100) }),
      row({ id: 'c', status: 'failed', failReason: 'failed', file: file('c.png', 100) }),
      row({ id: 'd', status: 'queued', file: file('d.png', 1000) }),
    ];
    expect(summarize(rows).percent).toBe(70);
  });

  it('counts zero-byte files and failed transfers as nothing', () => {
    expect(
      summarize([
        row({ id: 'a', status: 'uploaded', link, file: file('a.md', 0) }),
        row({ id: 'b', status: 'failed', failReason: 'failed', file: file('b.md', 0) }),
      ]).percent,
    ).toBe(50);
  });

  it('reports no start and no progress for an untouched queue', () => {
    expect(summarize([row()])).toMatchObject({ started: false, percent: 0, queued: 1 });
    expect(summarize([])).toMatchObject({ started: false, percent: 0, total: 0 });
  });
});
