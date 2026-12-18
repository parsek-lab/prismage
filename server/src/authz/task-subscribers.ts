import { and, eq, sql } from 'drizzle-orm';
import type { Me } from 'shared';
import { taskSubscribers, tasks, users } from '../db/schema';
import { audit, type Db, type Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { itemAccessFilter, requireItem } from './items';

export function canReadTask(
  taskId: string,
  userId: typeof users.id | typeof taskSubscribers.userId,
) {
  return sql`exists (select 1 from ${tasks} where ${tasks.id} = ${taskId}
    and ${itemAccessFilter(userId, 'task', tasks, 'read')})`;
}

/** Subscription rows survive access revocation; lists and notifications must recheck access. */
export function currentSubscriberFilter(taskId: string) {
  return sql`(exists (select 1 from ${users}
      where ${users.id} = ${taskSubscribers.userId} and ${users.status} = 'active')
    and ${canReadTask(taskId, taskSubscribers.userId)})`;
}

export async function requireSubscriptionChange(
  actor: Me,
  taskId: string,
  userId: string,
  db: Db | Tx,
) {
  await requireItem(actor, 'task', taskId, actor.id === userId ? 'read' : 'write', db);
  const [user] = await db
    .select({ userId: users.id, name: users.name, email: users.email, avatarUrl: users.avatarUrl })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.status, 'active'), canReadTask(taskId, users.id)));
  if (!user) throw new ApiError(400, 'INVALID_REFERENCE');
  return user;
}

export async function autoSubscribe(tx: Tx, actor: Me, taskId: string, userId: string) {
  const inserted = await tx
    .insert(taskSubscribers)
    .values({ taskId, userId })
    .onConflictDoNothing()
    .returning();
  if (inserted.length)
    await audit(tx, {
      actorId: actor.id,
      action: 'task.subscribe',
      resourceType: 'task',
      resourceId: taskId,
      meta: { ids: [userId] },
    });
}
