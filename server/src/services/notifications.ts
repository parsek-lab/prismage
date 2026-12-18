import { and, count, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  MENTION_PATTERN,
  NOTIFICATION_PAGE_SIZE,
  notificationSchema,
  type Me,
  type TaskStatus,
} from 'shared';
import {
  autoSubscribe,
  canItem,
  currentSubscriberFilter,
  itemFilter,
  itemAccessFilter,
  projectActionFilter,
  visibleProjectsFilter,
} from '../authz';
import { readableNotificationFilter } from '../authz/notifications';
import { mentionableFilter } from '../authz/users';
import { getDb } from '../db/client';
import { notes, notifications, projects, taskSubscribers, tasks, users } from '../db/schema';
import type { Db, Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { meDto, publicUserDto } from './users';
import { enqueuePush } from './push-delivery';

type NotificationRow = typeof notifications.$inferSelect;

/** Preserve the producer's transaction/recipients; enqueue failure rolls back its mutation. */
export async function insertNotifications(
  tx: Tx,
  values: typeof notifications.$inferInsert | (typeof notifications.$inferInsert)[],
): Promise<NotificationRow[]> {
  const list = Array.isArray(values) ? values : [values];
  if (!list.length) return [];
  try {
    const rows = await tx.insert(notifications).values(list).returning();
    await enqueuePush(tx, rows);
    return rows;
  } catch {
    throw new ApiError(500, 'INTERNAL_ERROR', { message: 'Notification storage failed' });
  }
}

const ownFilter = (actor: Me) => eq(notifications.userId, actor.id);
const unreadFilter = () => isNull(notifications.readAt);

async function assemble(rows: NotificationRow[], reader: Me, db: Db | Tx) {
  if (!rows.length) return [];
  const actorIds = [...new Set(rows.flatMap((row) => (row.actorId ? [row.actorId] : [])))];
  const actors = actorIds.length
    ? await db.select().from(users).where(inArray(users.id, actorIds))
    : [];
  const noteTasks = alias(tasks, 'note_tasks');
  // Recheck access in the same statement that reads current names and grants. No per-row lookups.
  const contexts = await db
    .select({
      id: notifications.id,
      projectId: notifications.projectId,
      projectName: projects.name,
      // A note's parent task title is shown only when the reader can still read that task.
      taskTitle: sql<string | null>`coalesce(${tasks.title}, ${noteTasks.title})`,
      projectLevel: sql<'read' | 'write'>`case when ${projectActionFilter(reader, 'write')}
        then 'write' else 'read' end`,
    })
    .from(notifications)
    .innerJoin(projects, eq(projects.id, notifications.projectId))
    .leftJoin(
      tasks,
      and(
        eq(notifications.resourceType, 'task'),
        eq(tasks.id, notifications.resourceId),
        eq(tasks.projectId, projects.id),
        itemFilter(reader, 'task', tasks),
      ),
    )
    .leftJoin(
      notes,
      and(
        eq(notifications.resourceType, 'note'),
        eq(notes.id, notifications.resourceId),
        sql`coalesce(${notes.projectId}, (select ${tasks.projectId} from ${tasks} where ${tasks.id} = ${notes.taskId})) = ${projects.id}`,
        itemFilter(reader, 'note', notes),
      ),
    )
    .leftJoin(noteTasks, and(eq(noteTasks.id, notes.taskId), itemFilter(reader, 'task', noteTasks)))
    .where(
      and(
        inArray(
          notifications.id,
          rows.map((row) => row.id),
        ),
        ownFilter(reader),
        readableNotificationFilter(reader),
        visibleProjectsFilter(reader),
        sql`case ${notifications.resourceType}
          when 'task' then ${tasks.id} is not null
          when 'note' then ${notes.id} is not null
          when 'project' then ${notifications.resourceId} = ${projects.id}
          else false end`,
      ),
    );
  const contextById = new Map(contexts.map(({ id, ...context }) => [id, context]));
  const actorById = new Map(actors.map((actor) => [actor.id, actor]));
  return rows.flatMap((row) => {
    const current = contextById.get(row.id);
    if (!current) return [];
    // Names and destination must come from the same authorized snapshot after a move.
    const { projectId, ...context } = current;
    const actor = actorById.get(row.actorId ?? '');
    return [
      notificationSchema.parse({
        id: row.id,
        type: row.type,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        projectId,
        actor: actor ? publicUserDto(actor) : null,
        context,
        payload: row.payload,
        readAt: row.readAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      }),
    ];
  });
}

export async function unreadCount(actor: Me, db: Db | Tx): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(notifications)
    .where(and(ownFilter(actor), readableNotificationFilter(actor), unreadFilter()));
  return row?.value ?? 0;
}

export async function listNotifications(actor: Me, filter: { unread: boolean }) {
  const db = getDb();
  const rows = await db
    .select()
    .from(notifications)
    .where(
      and(
        ownFilter(actor),
        readableNotificationFilter(actor),
        filter.unread ? unreadFilter() : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(NOTIFICATION_PAGE_SIZE);
  return { items: await assemble(rows, actor, db), unreadCount: await unreadCount(actor, db) };
}

/** Own, currently readable ID resolution; independent of page cap/read state. No mark-read. */
export async function readableNotification(actor: Me, id: string, db: Db | Tx = getDb()) {
  const rows = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.id, id), ownFilter(actor), readableNotificationFilter(actor)));
  const [result] = await assemble(rows, actor, db);
  if (!result) throw new ApiError(404, 'NOT_FOUND');
  return result;
}

export async function markNotificationRead(actor: Me, id: string) {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({ readAt: notifications.readAt })
      .from(notifications)
      .where(and(eq(notifications.id, id), ownFilter(actor)))
      .for('update');
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    if (row.readAt === null)
      await tx.update(notifications).set({ readAt: new Date() }).where(eq(notifications.id, id));
    return { unreadCount: await unreadCount(actor, tx) };
  });
}

/**
 * Removes only the caller's own notification row; the target task, note or project is untouched.
 * Ownership alone authorizes it, like mark-read, so an unreadable-but-owned inbox row can be
 * discarded without widening any content access.
 */
export async function deleteNotification(actor: Me, id: string) {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.id, id), ownFilter(actor)))
      .for('update');
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    await tx.delete(notifications).where(and(eq(notifications.id, id), ownFilter(actor)));
    return { unreadCount: await unreadCount(actor, tx) };
  });
}

/** Own rows read more than `days` ago; unread rows never qualify. Ownership alone, like delete. */
function staleReadFilter(actor: Me, days: number) {
  return and(ownFilter(actor), lt(notifications.readAt, new Date(Date.now() - days * 86_400_000)));
}

export async function deleteStaleReadNotifications(actor: Me, days: number) {
  return getDb().transaction(async (tx) => {
    const deleted = await tx
      .delete(notifications)
      .where(staleReadFilter(actor, days))
      .returning({ id: notifications.id });
    return { deletedCount: deleted.length, unreadCount: await unreadCount(actor, tx) };
  });
}

export async function markAllNotificationsRead(actor: Me) {
  return getDb().transaction(async (tx) => {
    await tx
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(ownFilter(actor), unreadFilter()));
    return { unreadCount: await unreadCount(actor, tx) };
  });
}

/** `@email` tokens in the markdown body, lowercased and deduplicated. */
export function parseMentions(body: string): string[] {
  return [...new Set([...body.matchAll(MENTION_PATTERN)].map((match) => match[1]!.toLowerCase()))];
}

/** Keeps links and the project foreign key right after items change project. */
export async function retargetNotifications(
  tx: Tx,
  resourceType: 'task' | 'note',
  ids: string[],
  projectId: string,
): Promise<void> {
  if (!ids.length) return;
  await tx
    .update(notifications)
    .set({
      projectId,
      payload: sql`case when ${notifications.payload} is null then null
        else ${notifications.payload} || ${JSON.stringify({ projectId })}::jsonb end`,
    })
    .where(
      and(eq(notifications.resourceType, resourceType), inArray(notifications.resourceId, ids)),
    );
}

/**
 * Notifies, and for tasks subscribes, the users newly mentioned by `@email` in a note body or task
 * description. Only active users who share a team with the actor and can read the item qualify.
 * Mentions already in `previous` are ignored, and removing one never unsubscribes.
 */
export async function applyMentions(
  tx: Tx,
  actor: Me,
  target: { type: 'note' | 'task'; id: string; projectId: string; taskId: string | null },
  text: string,
  previous: string | null,
): Promise<Set<string>> {
  const notified = new Set<string>();
  const before = new Set(previous ? parseMentions(previous) : []);
  const emails = parseMentions(text).filter((email) => !before.has(email));
  if (!emails.length) return notified;
  const candidates = await tx
    .select()
    .from(users)
    .where(and(inArray(users.email, emails), mentionableFilter(actor.id)));
  for (const candidate of candidates) {
    const reader = meDto(candidate);
    if (!(await canItem(reader, target.type, target.id, 'read', tx))) continue;
    await insertNotifications(tx, {
      userId: candidate.id,
      type: target.type === 'note' ? 'note_mentioned' : 'task_mentioned',
      resourceType: target.type,
      resourceId: target.id,
      projectId: target.projectId,
      actorId: actor.id,
    });
    notified.add(candidate.id);
    const taskId = target.type === 'task' ? target.id : target.taskId;
    if (taskId && (await canItem(reader, 'task', taskId, 'read', tx)))
      await autoSubscribe(tx, actor, taskId, candidate.id);
  }
  return notified;
}

/** Capture before mentions auto-subscribe; a subscription is never itself an access grant. */
export async function taskNoteSubscriberIds(
  tx: Tx,
  actor: Me,
  taskId: string,
  noteId: string,
): Promise<string[]> {
  // On by default; only the literal `false` stops the producer (e.g. while a shared DB has old consumers).
  if (process.env.TASK_NOTE_NOTIFICATIONS_ENABLED === 'false') return [];
  const rows = await tx
    .select({ userId: taskSubscribers.userId })
    .from(taskSubscribers)
    .where(
      and(
        eq(taskSubscribers.taskId, taskId),
        ne(taskSubscribers.userId, actor.id),
        currentSubscriberFilter(taskId),
        sql`exists (select 1 from ${notes} where ${notes.id} = ${noteId}
          and ${notes.taskId} = ${taskId}
          and ${itemAccessFilter(taskSubscribers.userId, 'note', notes, 'read')})`,
      ),
    );
  return rows.map(({ userId }) => userId);
}

/** Only pre-existing, still-authorized subscribers; successful mentions take precedence. */
export async function notifyTaskNoteAdded(
  tx: Tx,
  actor: Me,
  note: { id: string; taskId: string; projectId: string },
  subscribers: string[],
  mentioned: ReadonlySet<string>,
): Promise<void> {
  const captured = new Set(subscribers.filter((id) => !mentioned.has(id)));
  if (!captured.size) return;
  const current = await taskNoteSubscriberIds(tx, actor, note.taskId, note.id);
  await insertNotifications(
    tx,
    current
      .filter((id) => captured.has(id))
      .map((userId) => ({
        userId,
        type: 'task_note_added' as const,
        resourceType: 'note' as const,
        resourceId: note.id,
        projectId: note.projectId,
        actorId: actor.id,
      })),
  );
}

export async function notifyTaskAssigned(
  tx: Tx,
  actor: Me,
  task: { id: string; projectId: string; assigneeId: string | null },
): Promise<void> {
  if (!task.assigneeId || task.assigneeId === actor.id) return;
  await insertNotifications(tx, {
    userId: task.assigneeId,
    type: 'task_assigned',
    resourceType: 'task',
    resourceId: task.id,
    projectId: task.projectId,
    actorId: actor.id,
  });
}

export async function notifyTaskStatusChanged(
  tx: Tx,
  actor: Me,
  task: { id: string; title: string; projectId: string; status: TaskStatus },
  oldStatus: TaskStatus,
) {
  const subscribers = await tx
    .select({ userId: taskSubscribers.userId })
    .from(taskSubscribers)
    .where(
      and(
        eq(taskSubscribers.taskId, task.id),
        ne(taskSubscribers.userId, actor.id),
        currentSubscriberFilter(task.id),
      ),
    );
  if (!subscribers.length) return;
  await insertNotifications(
    tx,
    subscribers.map(({ userId }) => ({
      userId,
      type: 'task_status_changed' as const,
      resourceType: 'task' as const,
      resourceId: task.id,
      projectId: task.projectId,
      actorId: actor.id,
      payload: {
        taskId: task.id,
        title: task.title,
        oldStatus,
        newStatus: task.status,
        projectId: task.projectId,
      },
    })),
  );
}

/** Notify only users who just gained the project, excluding the actor. */
export async function notifyProjectShared(
  tx: Tx,
  actor: Me,
  projectId: string,
  previous: { userId: string }[],
  next: { userId: string }[],
): Promise<void> {
  const before = new Set(previous.map((member) => member.userId));
  const recipients = new Set(
    next.filter((member) => !before.has(member.userId)).map((member) => member.userId),
  );
  recipients.delete(actor.id);
  if (!recipients.size) return;
  await insertNotifications(
    tx,
    [...recipients].map((userId) => ({
      userId,
      type: 'project_shared' as const,
      resourceType: 'project' as const,
      resourceId: projectId,
      projectId,
      actorId: actor.id,
    })),
  );
}
