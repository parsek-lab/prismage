import { describe, expect, it } from 'vitest';
import {
  CLOSED_TASK_STATUSES,
  TASK_STATUSES,
  createTaskSchema,
  projectTaskListQuerySchema,
  taskListQuerySchema,
  taskSchema,
  taskStatusSchema,
  updateTaskSchema,
} from './tasks';
import { taskStatusChangePayloadSchema } from './notifications';

it('orders blocked among open statuses without widening closed statuses or changing creation defaults', () => {
  expect(TASK_STATUSES).toEqual(['todo', 'doing', 'blocked', 'done', 'archived']);
  expect(CLOSED_TASK_STATUSES).toEqual(['done', 'archived']);
  expect(taskStatusSchema.parse('blocked')).toBe('blocked');
  expect(taskSchema.shape.status.parse('blocked')).toBe('blocked');
  expect(createTaskSchema.parse({ title: 'Default' })).not.toHaveProperty('status');
  expect(createTaskSchema.parse({ title: 'Blocked', status: 'blocked' }).status).toBe('blocked');
  expect(updateTaskSchema.parse({ status: 'blocked' }).status).toBe('blocked');
});

for (const [name, schema, base] of [
  ['global', taskListQuerySchema, { assignee: 'all' }],
  ['project', projectTaskListQuerySchema, {}],
] as const) {
  describe(`${name} task filters`, () => {
    it('accepts blocked alone and all five statuses', () => {
      expect(schema.parse({ ...base, status: 'blocked' }).status).toBe('blocked');
      expect(schema.parse({ ...base, statuses: TASK_STATUSES.join(',') }).statuses).toEqual(
        TASK_STATUSES,
      );
    });
    it('trims and deduplicates before applying the distinct-status maximum', () => {
      expect(
        schema.parse({ ...base, statuses: 'todo, blocked,todo,doing,done,archived' }).statuses,
      ).toEqual(['todo', 'blocked', 'doing', 'done', 'archived']);
      expect(schema.parse({ ...base, statuses: ' blocked, blocked ' }).statuses).toEqual([
        'blocked',
      ]);
    });
    it('rejects unknown and empty tokens and conflicting legacy filters', () => {
      for (const statuses of ['paused', 'todo,paused', 'todo,', '', ',blocked'])
        expect(schema.safeParse({ ...base, statuses }).success).toBe(false);
      for (const legacy of [{ status: 'todo' }, { hideDone: 'true' }, { includeArchived: 'false' }])
        expect(schema.safeParse({ ...base, statuses: 'blocked', ...legacy }).success).toBe(false);
    });
  });
}

it('accepts blocked in both sides of status notification payloads', () => {
  const base = {
    taskId: '11111111-1111-4111-8111-111111111111',
    projectId: '22222222-2222-4222-8222-222222222222',
    title: 'Blocked task',
  };
  for (const [oldStatus, newStatus] of [
    ['doing', 'blocked'],
    ['blocked', 'done'],
  ])
    expect(taskStatusChangePayloadSchema.parse({ ...base, oldStatus, newStatus })).toEqual({
      ...base,
      oldStatus,
      newStatus,
    });
});
