import { eq } from 'drizzle-orm';
import type { TaskStatus } from 'shared';
import { tasks } from '../db/schema';
import type { Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';

/**
 * Locks the task FOR SHARE, so a concurrent archive (or restore) either waits for this
 * transaction or is seen committed. Callers lock it before any note or link row, the order
 * `moveTask` and `deleteTask` use, so no lock cycle appears. Undefined when the task is gone.
 */
export async function lockTaskStatus(tx: Tx, taskId: string): Promise<TaskStatus | undefined> {
  const [row] = await tx
    .select({ status: tasks.status })
    .from(tasks)
    .where(eq(tasks.id, taskId))
    .for('share');
  return row?.status;
}

/** An archived task is read-only, its notes and assets included, until it is restored. */
export function rejectArchived(status: TaskStatus | undefined) {
  if (status === 'archived') throw new ApiError(409, 'TASK_ARCHIVED');
}
