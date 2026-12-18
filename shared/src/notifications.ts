import { z } from 'zod';
import { idSchema, publicUserSchema } from './auth';
import { resourceTypeSchema } from './teams';
import { taskStatusSchema } from './tasks';

export const NOTIFICATION_TYPES = [
  'task_assigned',
  'project_shared',
  'note_mentioned',
  'task_status_changed',
  'task_mentioned',
  'task_note_added',
] as const;
export const NOTIFICATION_PAGE_SIZE = 50;
/** `@email` token in markdown text; the same pattern drives server effects and web rendering. */
export const MENTION_PATTERN = /@([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/gi;
export const notificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

export const taskStatusChangePayloadSchema = z.strictObject({
  taskId: idSchema,
  title: z.string(),
  oldStatus: taskStatusSchema,
  newStatus: taskStatusSchema,
  projectId: idSchema,
});
export type TaskStatusChangePayload = z.infer<typeof taskStatusChangePayloadSchema>;
const baseNotificationSchema = z.strictObject({
  id: idSchema,
  resourceType: resourceTypeSchema,
  resourceId: idSchema,
  projectId: idSchema,
  actor: publicUserSchema.nullable(),
  context: z.strictObject({
    projectName: z.string(),
    taskTitle: z.string().nullable(),
    projectLevel: z.enum(['read', 'write']),
  }),
  readAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export const notificationSchema = z.discriminatedUnion('type', [
  baseNotificationSchema.extend({
    type: z.enum([
      'task_assigned',
      'project_shared',
      'note_mentioned',
      'task_mentioned',
      'task_note_added',
    ]),
    payload: z.null(),
  }),
  baseNotificationSchema.extend({
    type: z.literal('task_status_changed'),
    payload: taskStatusChangePayloadSchema,
  }),
]);
export type Notification = z.infer<typeof notificationSchema>;
export const notificationsSchema = z.strictObject({
  items: z.array(notificationSchema),
  unreadCount: z.number().int().nonnegative(),
});
export const unreadCountSchema = z.strictObject({ unreadCount: z.number().int().nonnegative() });
export const notificationListQuerySchema = z.strictObject({
  unread: z.enum(['true', 'false']).optional(),
});
/** Default age, in days since being read, after which a read notification is offered for pruning. */
export const STALE_READ_DAYS = 7;
export const STALE_READ_MAX_DAYS = 365;
export const staleReadDaysSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,2}$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(STALE_READ_MAX_DAYS));
export const staleReadQuerySchema = z.strictObject({
  olderThanDays: staleReadDaysSchema.optional(),
});
export const staleReadDeleteSchema = z.strictObject({
  deletedCount: z.number().int().nonnegative(),
  unreadCount: z.number().int().nonnegative(),
});
