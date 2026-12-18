import type { TaskStatus } from 'shared';

/**
 * Task status palette: todo red, doing yellow, blocked purple, done green, archived blue. Theme
 * tokens only, so light, dark and sgajo keep the same semantics. Full class strings so Tailwind can
 * discover them.
 */
export const TASK_STATUS_CLASS: Record<TaskStatus, string> = {
  todo: 'bg-task-status-todo-bg text-task-status-todo border-task-status-todo/40 hover:bg-task-status-todo-bg dark:hover:bg-task-status-todo-bg',
  doing:
    'bg-task-status-doing-bg text-task-status-doing border-task-status-doing/40 hover:bg-task-status-doing-bg dark:hover:bg-task-status-doing-bg',
  blocked:
    'bg-task-status-blocked-bg text-task-status-blocked border-task-status-blocked/40 hover:bg-task-status-blocked-bg dark:hover:bg-task-status-blocked-bg',
  done: 'bg-task-status-done-bg text-task-status-done border-task-status-done/40 hover:bg-task-status-done-bg dark:hover:bg-task-status-done-bg',
  archived:
    'bg-task-status-archived-bg text-task-status-archived border-task-status-archived/40 hover:bg-task-status-archived-bg dark:hover:bg-task-status-archived-bg',
};

/** Square swatches in the status filter: the fill only, next to the status name. */
export const TASK_STATUS_SWATCH: Record<TaskStatus, string> = {
  todo: 'bg-task-status-todo',
  doing: 'bg-task-status-doing',
  blocked: 'bg-task-status-blocked',
  done: 'bg-task-status-done',
  archived: 'bg-task-status-archived',
};
