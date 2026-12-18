import type { TFunction } from 'i18next';
import type { Notification, NotificationType } from 'shared';

/** Types whose `resourceId` is a task (the others point at a project or a note). */
export const isTaskNotification = (n: Notification) =>
  n.type === 'task_assigned' || n.type === 'task_status_changed' || n.type === 'task_mentioned';

export const isNoteNotification = (n: Notification) =>
  n.type === 'note_mentioned' || n.type === 'task_note_added';

/** Task editor deep link; both IDs must come from DTOs, never from titles. */
export const taskPath = (projectId: string, taskId: string) =>
  `/projects/${projectId}?tab=tasks&task=${taskId}`;

export function notificationTargetPath(notification: Notification): string {
  if (isTaskNotification(notification))
    return taskPath(notification.projectId, notification.resourceId);
  if (isNoteNotification(notification)) return `/projects/${notification.projectId}?tab=notes`;
  return `/projects/${notification.projectId}`;
}

// `t` must be loaded with the notifications, tasks and projects namespaces.
export function notificationText(t: TFunction, notification: Notification): string {
  return t(`notifications:types.${notification.type}`, {
    context: notificationContext(notification),
    actor: notification.actor?.name ?? notification.actor?.email ?? t('notifications:someone'),
    title: notification.context.taskTitle,
    project: notification.context.projectName,
    level: t(`projects:levels.${notification.context.projectLevel}`),
    ...(notification.type === 'task_status_changed'
      ? {
          oldStatus: t(`tasks:status.${notification.payload.oldStatus}`),
          newStatus: t(`tasks:status.${notification.payload.newStatus}`),
        }
      : {}),
  });
}

/** i18n context: note events name their parent task only when the reader can see its title. */
export const notificationContext = (n: Notification) =>
  n.type === 'task_note_added' && n.context.taskTitle !== null ? 'task' : undefined;

export const MAX_READ_NOTIFICATIONS = 10;
export const READ_NOTIFICATION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Unread items always stay; read ones are capped to the 10 newest within 7 days (list is newest first). */
export function visibleNotifications(items: Notification[], now = Date.now()): Notification[] {
  let read = 0;
  return items.filter((n) => {
    if (!n.readAt) return true;
    return (
      now - new Date(n.createdAt).getTime() <= READ_NOTIFICATION_MAX_AGE_MS &&
      ++read <= MAX_READ_NOTIFICATIONS
    );
  });
}

export const NOTIFICATION_BORDER: Record<NotificationType, string> = {
  task_assigned: 'border-l-blue-500',
  project_shared: 'border-l-emerald-500',
  note_mentioned: 'border-l-amber-500',
  task_status_changed: 'border-l-violet-500',
  task_mentioned: 'border-l-rose-500',
  task_note_added: 'border-l-cyan-500',
};
