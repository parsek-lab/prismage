import { useTranslation } from 'react-i18next';
import type { Task, TaskSchedule } from 'shared';
import { cn } from '@/lib/utils';
import { today } from './due-date';
import { minutesToHours } from './duration';
import { useTaskSchedule } from './use-tasks';

function useHours() {
  const { t } = useTranslation('tasks');
  return (minutes: number) => t('durationHours', { value: minutesToHours(minutes) });
}

/** "Start by <date>" under the due date; nothing without a due date or an estimate. */
export function StartBy({ task }: { task: Task }) {
  const { t } = useTranslation('tasks');
  const schedule = useTaskSchedule(task.id).data;
  if (!schedule?.latestStart) return null;
  const late = schedule.latestStart < today();
  return (
    <p className={cn('text-sm', late ? 'text-destructive' : 'text-muted-foreground')}>
      {t(late ? 'startByLate' : 'startBy', { date: schedule.latestStart })}
      {schedule.limitedBy && ` · ${t('startByLimited', { title: schedule.limitedBy.title })}`}
    </p>
  );
}

/**
 * The task's own estimate while open subtasks replace it in the effort. The saved value is untouched:
 * it counts again once no open subtask is left.
 */
export function OwnEstimateReplaced({ task }: { task: Task }) {
  const { t } = useTranslation('tasks');
  const hours = useHours();
  if (!task.effort.ownIgnored || task.durationMinutes === null) return null;
  return (
    <p className="text-sm text-muted-foreground">
      {t('ownEstimateReplaced', {
        own: hours(task.durationMinutes),
        effort: hours(task.effort.minutes),
      })}
    </p>
  );
}

/** Totals over the open subtasks; hidden for a task without any estimate in its subtree. */
export function ScheduleSummary({
  schedule,
  ownIgnored,
}: {
  schedule: TaskSchedule | undefined;
  /** The task's own ignored estimate is explained by `OwnEstimateReplaced`, not counted here. */
  ownIgnored: boolean;
}) {
  const { t } = useTranslation('tasks');
  const hours = useHours();
  if (!schedule || schedule.criticalPathMinutes === 0) return null;
  // The two queries may refresh at different times: never show a negative count.
  const ignoredBelow = Math.max(0, schedule.ignoredOwn - (ownIgnored ? 1 : 0));
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      <p>
        {t('scheduleEffort', { value: hours(schedule.effortMinutes) })} ·{' '}
        {t('scheduleCritical', { value: hours(schedule.criticalPathMinutes) })}
      </p>
      {schedule.unestimated > 0 && (
        <p>{t('scheduleUnestimated', { count: schedule.unestimated })}</p>
      )}
      {ignoredBelow > 0 && <p>{t('scheduleIgnored', { count: ignoredBelow })}</p>}
    </div>
  );
}
