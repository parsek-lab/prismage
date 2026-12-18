import type { ProjectStatus } from 'shared';

// Full class strings so Tailwind can discover both badge and compact select colours.
export const STATUS_CLASS: Record<ProjectStatus, string> = {
  planned:
    'bg-status-planned-bg text-status-planned dark:bg-status-planned-bg dark:hover:bg-status-planned-bg',
  active:
    'bg-status-active-bg text-status-active dark:bg-status-active-bg dark:hover:bg-status-active-bg',
  on_hold:
    'bg-status-on-hold-bg text-status-on-hold dark:bg-status-on-hold-bg dark:hover:bg-status-on-hold-bg',
  done: 'bg-status-done-bg text-status-done dark:bg-status-done-bg dark:hover:bg-status-done-bg',
  archived:
    'bg-status-archived-bg text-status-archived dark:bg-status-archived-bg dark:hover:bg-status-archived-bg',
};
