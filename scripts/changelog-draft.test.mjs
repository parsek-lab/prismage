import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftFromLog, latestCursor } from './changelog-draft.mjs';

const line = (week, sha, parents, subject) => [week, sha, parents, subject].join('\x1f');

test('keeps user-facing feat/fix and merge summaries, grouped by week, newest first', () => {
  const log = [
    line('2026-W46', 'a1', 'p1', 'feat(tasks): subtasks'),
    line('2026-W46', 'a2', 'p1', 'fix: wrap long tags'),
    line('2026-W46', 'a3', 'p1', 'feat(db): add index'),
    line('2026-W46', 'a4', 'p1', 'refactor(web): tidy'),
    line('2026-W46', 'a5', 'p1 p2', "Merge branch 'main' into feat/x"),
    line('2026-W46', 'a6', 'p1 p2', 'Merge main into feat/y'),
    line('2026-W46', 'a7', 'p1 p2', 'Merge task 42: clickable thumbnails'),
    line('2026-W45', 'b1', 'p1', 'feat!: first release'),
  ].join('\n');
  assert.equal(
    draftFromLog(log),
    [
      '## 2026-W46',
      '',
      '- feat(tasks): subtasks (a1)',
      '- fix: wrap long tags (a2)',
      '- merge: Merge task 42: clickable thumbnails (a7)',
      '',
      '## 2026-W45',
      '',
      '- feat!: first release (b1)',
    ].join('\n'),
  );
});

test('an empty log gives an empty draft', () => {
  assert.equal(draftFromLog(''), '');
});

test('reads the first (newest) cursor and fails loudly without one', () => {
  assert.equal(
    latestCursor("week: 'W2', commit: 'abc1234'\nweek: 'W1', commit: 'def5678'"),
    'abc1234',
  );
  assert.throws(() => latestCursor('no cursor'), /No commit cursor/);
});
