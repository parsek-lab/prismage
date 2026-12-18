import { z } from 'zod';
import { lifecycleAssetSchema, lifecycleFingerprintSchema } from './assets';
import { accessPreconditionSchema, idSchema, publicUserSchema } from './auth';
import { moveItemSchema } from './projects';
import { PROPERTY_TAGS_MAX, tagSchema, tagsSchema } from './properties';
import { itemAccessShape, itemTeamsInputSchema } from './teams';

export const TASK_STATUSES = ['todo', 'doing', 'blocked', 'done', 'archived'] as const;
/** Finished statuses: they never count as open work (due soon, schedule, subtask completion). */
export const CLOSED_TASK_STATUSES = ['done', 'archived'] as const;
export const TASK_TITLE_MAX = 200;
export const TASK_DESCRIPTION_MAX = 10000;
/**
 * Maximum number of task rows returned by one task-list request.
 *
 * Engineering rule: the task-list cap may be raised but never lowered, and the order never changed,
 * without first adding an explicit truncation signal to the API. The dashboard agenda infers
 * missing rows from the cap and the due-date order (a full response is the first
 * `TASK_LIST_LIMIT` rows), so a lowered cap would let a truncated response look complete.
 */
export const TASK_LIST_LIMIT = 200;

export const taskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

const titleSchema = z.string().trim().min(1).max(TASK_TITLE_MAX);
const descriptionSchema = z.string().max(TASK_DESCRIPTION_MAX).nullable();
// JSON due dates stay in the database's calendar form; no timezone is implied.
const dueDateSchema = z.iso.date().nullable();
export const TASK_DURATION_MAX_MINUTES = 100000;
// Estimated work in whole minutes; null means unknown.
const durationSchema = z.number().int().min(1).max(TASK_DURATION_MAX_MINUTES).nullable();

/** A readable task referenced by another one; never built for unreadable tasks. */
export const taskRefSchema = z.strictObject({
  id: idSchema,
  title: z.string(),
  projectName: z.string(),
});
export type TaskRef = z.infer<typeof taskRefSchema>;

export const taskSchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  projectName: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  status: taskStatusSchema,
  assignee: publicUserSchema.nullable(),
  dueDate: dueDateSchema,
  durationMinutes: durationSchema,
  /** Rolled-up estimate over the readable, unfinished subtree (`rollup()` in `schedule.ts`). */
  effort: z.strictObject({
    minutes: z.number().int().nonnegative(),
    /** Tasks counted as 0 because they have no estimate. */
    unestimated: z.number().int().nonnegative(),
    /** `durationMinutes` is set but open subtasks replace it in the effort. */
    ownIgnored: z.boolean(),
  }),
  tags: z.array(z.string()),
  // Null when there is no parent or the requesting user cannot read it.
  parent: taskRefSchema.nullable(),
  noteCount: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative(),
  canWrite: z.boolean(),
  ...itemAccessShape,
  createdBy: publicUserSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export const taskSubscriberSchema = z.strictObject({
  userId: idSchema,
  name: z.string().nullable(),
  email: z.email(),
  avatarUrl: z.string().nullable(),
});
export const taskSubscribersSchema = z.strictObject({ items: z.array(taskSubscriberSchema) });
export type TaskSubscriber = z.infer<typeof taskSubscriberSchema>;
const taskFilterShape = {
  q: z.string().trim().min(1).max(100).optional(),
  status: taskStatusSchema.optional(),
  hideDone: z.enum(['true', 'false']).optional(),
  // Archived tasks are left out unless this is true or `status=archived`.
  includeArchived: z.enum(['true', 'false']).optional(),
  // Comma-separated status list, exactly those statuses; it replaces the three params above.
  statuses: z
    .string()
    .max(100)
    .optional()
    .transform((value) =>
      value === undefined ? undefined : [...new Set(value.split(',').map((part) => part.trim()))],
    )
    .pipe(z.array(taskStatusSchema).min(1).max(TASK_STATUSES.length).optional()),
  assigneeId: z.union([idSchema, z.literal('unassigned')]).optional(),
  // Comma-separated tag vocabulary: a task matches when it carries at least one of them.
  tags: z
    .string()
    .max(500)
    .optional()
    .transform((value) =>
      value
        ? [
            ...new Set(
              value
                .split(',')
                .map((tag) => tag.trim())
                .filter(Boolean),
            ),
          ]
        : undefined,
    )
    .pipe(z.array(tagSchema).max(PROPERTY_TAGS_MAX).optional()),
};
const validAssigneeFilter = (value: { assignee?: string; assigneeId?: string }) =>
  value.assigneeId === undefined || value.assignee === 'all';
const validStatusFilter = (value: { hideDone?: string; status?: string }) =>
  value.hideDone !== 'true' || value.status !== 'done';
const validStatusesFilter = (value: {
  statuses?: unknown;
  status?: string;
  hideDone?: string;
  includeArchived?: string;
}) =>
  value.statuses === undefined ||
  (value.status === undefined &&
    value.hideDone === undefined &&
    value.includeArchived === undefined);

export const projectTaskListQuerySchema = z
  .strictObject({
    ...taskFilterShape,
    assignee: z.enum(['me', 'all']).optional(),
    includeChildren: z.enum(['true', 'false']).optional(),
    taskProjectId: idSchema.optional(),
  })
  .refine(validAssigneeFilter, { path: ['assigneeId'] })
  .refine(validStatusFilter, { path: ['hideDone'] })
  .refine(validStatusesFilter, { path: ['statuses'] });

export const taskFilterOptionsQuerySchema = z.strictObject({
  projectId: idSchema.optional(),
  includeChildren: z.enum(['true', 'false']).optional(),
});
export const taskFilterOptionsSchema = z.strictObject({
  projects: z.array(z.strictObject({ id: idSchema, name: z.string() })),
  assignees: z.array(publicUserSchema),
});
export type TaskFilterOptions = z.infer<typeof taskFilterOptionsSchema>;
/** `projectId` narrows the candidate directory only; it never widens the caller's access. */
export const taskParentOptionsQuerySchema = z.strictObject({
  taskId: idSchema.optional(),
  projectId: idSchema.optional(),
});
export const taskParentOptionsSchema = z.strictObject({ items: z.array(taskRefSchema) });
export const taskAssigneesSchema = z.strictObject({ items: z.array(publicUserSchema) });
/** Place the task right before `beforeId`, or last when null. */
export const moveTaskRankSchema = z.strictObject({ beforeId: idSchema.nullable() });
/** Derived planning figures of one task; hidden tasks never contribute. */
export const taskScheduleSchema = z.strictObject({
  effortMinutes: z.number().int().nonnegative(),
  criticalPathMinutes: z.number().int().nonnegative(),
  unestimated: z.number().int().nonnegative(),
  ignoredOwn: z.number().int().nonnegative(),
  // Due date after limits from readable ancestors; null when neither the task nor they have one.
  effectiveDue: dueDateSchema,
  limitedBy: taskRefSchema.nullable(),
  // Null for a finished task or when there is no due date or no estimate.
  latestStart: dueDateSchema,
});
export type TaskSchedule = z.infer<typeof taskScheduleSchema>;
export const tasksSchema = z.strictObject({ items: z.array(taskSchema) });
export type Task = z.infer<typeof taskSchema>;
export type Tasks = z.infer<typeof tasksSchema>;

/** The editor's answer when the assignee would only read the task: Yes or No. */
export const ASSIGNEE_ACCESS_DECISIONS = ['make-editable', 'read-only'] as const;
const decisionShape = {
  assigneeAccess: z.enum(ASSIGNEE_ACCESS_DECISIONS).optional(),
  accessPrecondition: accessPreconditionSchema.optional(),
};
/** A decision and its precondition travel together. */
const pairedDecision = (value: { assigneeAccess?: unknown; accessPrecondition?: unknown }) =>
  (value.assigneeAccess === undefined) === (value.accessPrecondition === undefined);

export const createTaskSchema = z
  .strictObject({
    title: titleSchema,
    description: descriptionSchema.optional(),
    status: taskStatusSchema.optional(),
    assigneeId: idSchema.nullable().optional(),
    dueDate: dueDateSchema.optional(),
    durationMinutes: durationSchema.optional(),
    tags: tagsSchema.optional(),
    parentId: idSchema.nullable().optional(),
    ...decisionShape,
  })
  .refine(pairedDecision, { path: ['accessPrecondition'] })
  // Only an assigned task can need the decision.
  .refine((value) => value.assigneeAccess === undefined || !!value.assigneeId, {
    path: ['assigneeAccess'],
  });
export const updateTaskSchema = z
  .strictObject({
    title: titleSchema.optional(),
    description: descriptionSchema.optional(),
    status: taskStatusSchema.optional(),
    assigneeId: idSchema.nullable().optional(),
    dueDate: dueDateSchema.optional(),
    durationMinutes: durationSchema.optional(),
    tags: tagsSchema.optional(),
    teams: itemTeamsInputSchema.optional(),
    parentId: idSchema.nullable().optional(),
    // Required to complete a task whose descendants are not all done.
    completeSubtasks: z.literal(true).optional(),
    // Required to archive a task with subtasks; every descendant is archived too.
    archiveSubtasks: z.literal(true).optional(),
    ...decisionShape,
  })
  .refine((value) => Object.keys(value).length > 0)
  .refine((value) => value.completeSubtasks === undefined || value.status === 'done', {
    path: ['completeSubtasks'],
  })
  .refine((value) => value.archiveSubtasks === undefined || value.status === 'archived', {
    path: ['archiveSubtasks'],
  })
  .refine(pairedDecision, { path: ['accessPrecondition'] })
  // Only an assignee or teams change can need the decision, so it never rides alone.
  .refine(
    (value) =>
      value.assigneeAccess === undefined ||
      value.assigneeId !== undefined ||
      value.teams !== undefined,
    { path: ['assigneeAccess'] },
  );
export type CreateTaskInput = z.input<typeof createTaskSchema>;
export type UpdateTaskInput = z.input<typeof updateTaskSchema>;

/** Cross-project list for the caller; `dueSoon` filters on the server-side calendar. */
export const taskListQuerySchema = z
  .strictObject({
    ...taskFilterShape,
    assignee: z.enum(['me', 'all']),
    dueSoon: z.enum(['true', 'false']).optional(),
    projectId: idSchema.optional(),
  })
  .refine(validAssigneeFilter, { path: ['assigneeId'] })
  .refine(validStatusFilter, { path: ['hideDone'] })
  .refine(validStatusesFilter, { path: ['statuses'] });

/** What happens to the task's own assets when the task is deleted. */
export const taskDeleteSchema = z.strictObject({
  assets: z.enum(['delete', 'leave']),
  fingerprint: lifecycleFingerprintSchema,
});
export type TaskDelete = z.infer<typeof taskDeleteSchema>;
export const taskDeletionPreviewSchema = z.strictObject({
  fingerprint: lifecycleFingerprintSchema,
  assets: z.array(lifecycleAssetSchema),
});
export const taskMovePreviewQuerySchema = z.strictObject({ projectId: idSchema });
export const taskMoveSchema = moveItemSchema.extend({
  fingerprint: lifecycleFingerprintSchema.optional(),
});
export type TaskMove = z.infer<typeof taskMoveSchema>;
export const taskMovePreviewSchema = taskDeletionPreviewSchema;
