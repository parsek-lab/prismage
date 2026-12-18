import type { Task } from 'shared';

export type TaskTreeRow = {
  task: Task;
  /** 0 for a root; one more per ancestor nested above it in this list. */
  depth: number;
  /** The row this one is nested under, or null for a root. */
  parentId: string | null;
  /** Direct subtasks nested under this row, in list order. */
  childIds: string[];
};

/**
 * Nests every task under its parent when that parent is in the same list, in pre-order. Siblings
 * (and roots) keep the list order, so the server sort and the personal rank still apply among them.
 * A task whose parent is filtered out, in the other section, beyond the row cap or unreadable (the
 * server sends no parent then) stays a root: the parent column still names a readable parent, and
 * nothing is fetched or guessed about an unreadable one.
 */
export function buildTaskTree(items: readonly Task[]): TaskTreeRow[] {
  const ids = new Set(items.map((task) => task.id));
  const children = new Map<string | null, Task[]>();
  for (const task of items) {
    const parentId = task.parent && ids.has(task.parent.id) ? task.parent.id : null;
    children.set(parentId, [...(children.get(parentId) ?? []), task]);
  }
  const rows: TaskTreeRow[] = [];
  const seen = new Set<string>();
  const visit = (task: Task, depth: number, parentId: string | null) => {
    seen.add(task.id);
    const row: TaskTreeRow = { task, depth, parentId, childIds: [] };
    rows.push(row);
    for (const child of children.get(task.id) ?? []) {
      if (seen.has(child.id)) continue;
      row.childIds.push(child.id);
      visit(child, depth + 1, task.id);
    }
  };
  for (const root of children.get(null) ?? []) visit(root, 0, null);
  // The server rejects parent loops; should one arrive anyway, its tasks still render, as roots.
  for (const task of items) if (!seen.has(task.id)) visit(task, 0, null);
  return rows;
}

/** Rows not hidden under a collapsed ancestor. */
export function visibleTaskRows(rows: readonly TaskTreeRow[], collapsed: ReadonlySet<string>) {
  const hidden = new Set<string>();
  return rows.filter((row) => {
    // Pre-order: a parent is always decided before its subtasks.
    if (row.parentId && (collapsed.has(row.parentId) || hidden.has(row.parentId))) {
      hidden.add(row.task.id);
      return false;
    }
    return true;
  });
}

/**
 * The rank change for dropping `activeId` on `overId`, or null when nothing moves. Only siblings
 * reorder: a drop on a row with another parent would be undone by the nesting, so it is ignored.
 * `beforeId` is the sibling that follows the moved task, or null when it becomes the last one.
 */
export function siblingMove(
  rows: readonly TaskTreeRow[],
  activeId: string,
  overId: string,
): { id: string; beforeId: string | null } | null {
  const active = rows.find((row) => row.task.id === activeId);
  const over = rows.find((row) => row.task.id === overId);
  if (!active || !over || active === over || active.parentId !== over.parentId) return null;
  const siblings = rows.filter((row) => row.parentId === active.parentId).map((row) => row.task.id);
  const from = siblings.indexOf(activeId);
  const to = siblings.indexOf(overId);
  siblings.splice(from, 1);
  siblings.splice(to, 0, activeId);
  return { id: activeId, beforeId: siblings[to + 1] ?? null };
}
