import { describe, expect, it } from 'vitest';
import type { Task } from 'shared';
import { buildTaskTree, siblingMove, visibleTaskRows } from './task-tree';

const task = (id: string, parentId: string | null = null): Task =>
  ({
    id,
    title: id,
    parent: parentId && { id: parentId, title: parentId, projectName: 'P' },
  }) as Task;
const shape = (items: Task[]) =>
  buildTaskTree(items).map((row) => [row.task.id, row.depth, row.parentId, row.childIds]);

describe('buildTaskTree', () => {
  it('nests subtasks under their parent by depth, keeping list order among siblings', () => {
    // List (server) order: a subtask may come before its parent and between other roots.
    const items = [task('b2', 'b'), task('a'), task('b'), task('b1', 'b'), task('b11', 'b1')];
    expect(shape(items)).toEqual([
      ['a', 0, null, []],
      ['b', 0, null, ['b2', 'b1']],
      ['b2', 1, 'b', []],
      ['b1', 1, 'b', ['b11']],
      ['b11', 2, 'b1', []],
    ]);
  });

  it('keeps a subtask flat when its parent is filtered out or unreadable', () => {
    // `parent: null` is how the server sends an unreadable parent: nothing to nest under or leak.
    const items = [task('x', 'missing'), task('y'), task('z', null)];
    expect(shape(items)).toEqual([
      ['x', 0, null, []],
      ['y', 0, null, []],
      ['z', 0, null, []],
    ]);
  });

  it('nests a grandchild under its parent only, never under a listed grandparent', () => {
    expect(shape([task('g'), task('c', 'hidden-parent-of-c'), task('gc', 'c')])).toEqual([
      ['g', 0, null, []],
      ['c', 0, null, ['gc']],
      ['gc', 1, 'c', []],
    ]);
  });

  it('still renders every task once if a parent loop ever arrives', () => {
    const rows = buildTaskTree([task('p', 'q'), task('q', 'p'), task('r')]);
    expect(rows.map((row) => row.task.id).sort()).toEqual(['p', 'q', 'r']);
    expect(rows.find((row) => row.task.id === 'p')).toMatchObject({ depth: 0, childIds: ['q'] });
    expect(rows.find((row) => row.task.id === 'q')).toMatchObject({ depth: 1, childIds: [] });
  });
});

describe('visibleTaskRows', () => {
  const rows = buildTaskTree([task('a'), task('a1', 'a'), task('a11', 'a1'), task('b')]);
  const ids = (collapsed: string[]) =>
    visibleTaskRows(rows, new Set(collapsed)).map((row) => row.task.id);

  it('hides the whole subtree of a collapsed parent', () => {
    expect(ids([])).toEqual(['a', 'a1', 'a11', 'b']);
    expect(ids(['a'])).toEqual(['a', 'b']);
    expect(ids(['a1'])).toEqual(['a', 'a1', 'b']);
  });
});

describe('siblingMove', () => {
  const rows = buildTaskTree([
    task('a'),
    task('a1', 'a'),
    task('b'),
    task('a2', 'a'),
    task('a3', 'a'),
    task('c'),
  ]);

  it('moves among siblings with the next sibling as anchor', () => {
    expect(siblingMove(rows, 'a3', 'a1')).toEqual({ id: 'a3', beforeId: 'a1' });
    expect(siblingMove(rows, 'a1', 'a2')).toEqual({ id: 'a1', beforeId: 'a3' });
    expect(siblingMove(rows, 'c', 'a')).toEqual({ id: 'c', beforeId: 'a' });
  });

  it('anchors to nothing when the task becomes the last sibling', () => {
    expect(siblingMove(rows, 'a1', 'a3')).toEqual({ id: 'a1', beforeId: null });
    expect(siblingMove(rows, 'a', 'c')).toEqual({ id: 'a', beforeId: null });
  });

  it('ignores drops on itself, on another level or on unknown rows', () => {
    expect(siblingMove(rows, 'a1', 'a1')).toBeNull();
    expect(siblingMove(rows, 'a1', 'b')).toBeNull();
    expect(siblingMove(rows, 'b', 'a2')).toBeNull();
    expect(siblingMove(rows, 'a1', 'nope')).toBeNull();
  });
});
