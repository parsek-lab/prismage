import { Link } from 'react-router';
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDndContext,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { ChevronLeft, ChevronRight, GripVertical, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Task } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { CoverThumb } from '@/features/projects/project-cover';
import { useProjectsById } from '@/features/projects/use-projects';
import { minutesToHours } from '@/features/tasks/duration';
import { TASK_STATUSES } from 'shared';
import { TASK_STATUS_SWATCH } from '@/features/tasks/status-classes';
import { TaskStatusSelect } from '@/features/tasks/task-selects';
import { TaskStatusBadge } from '@/features/tasks/task-status-badge';
import { DueDatePicker } from '@/features/tasks/tasks-tab';
import { useConfirmedTaskUpdate } from '@/features/tasks/use-confirmed-task-update';
import { formatDateAge } from '@/lib/age';
import { cn } from '@/lib/utils';
import {
  AGENDA_FIRST_WEEK,
  AGENDA_LAST_WEEK,
  addDays,
  addMonths,
  compareIsoDate,
  formatIsoDate,
  isWeekend,
  monthStart,
  weekDays,
  weekStart as weekStartOf,
  type IsoDate,
} from './agenda-dates';
import { buildAgenda, type Agenda, type AgendaDay, type AgendaGroup } from './agenda-model';
import { readCalendarView, writeCalendarView, type CalendarView } from './calendar-view';
import type { AgendaScroll } from './use-agenda-selection';

export type WeekNavigation = 'previous' | 'next' | 'thisWeek';

const dayAnchor = (date: IsoDate) => `agenda-day-${date}`;
const taskAnchor = (id: string) => `agenda-task-${id}`;
/** Time state of a group relative to local today; undated groups have none. */
function groupState(group: AgendaGroup, today: IsoDate): 'past' | 'today' | 'future' | null {
  switch (group.kind) {
    case 'overdue':
    case 'beforeWeek':
      return 'past';
    case 'later':
      return 'future';
    case 'undated':
      return null;
    default: {
      const order = compareIsoDate(group.date as IsoDate, today);
      return order < 0 ? 'past' : order === 0 ? 'today' : 'future';
    }
  }
}
// Theme tokens: destructive red, the amber attention token, and the green "active" token.
const STATE_BORDER = {
  past: 'border-destructive',
  today: 'border-status-on-hold',
  future: 'border-status-active',
};
const DAY_CELL =
  'h-auto min-h-11 min-w-0 flex-col gap-0.5 px-0.5 py-1 data-[state=on]:shadow-[inset_0_-3px_0_0_var(--color-foreground)]';
// Weekend days are quieter than weekdays in the calendar and the agenda; today is never faded.
const WEEKEND_CELL = 'bg-muted/50 text-muted-foreground';
const FIRST_MONTH: IsoDate = monthStart(AGENDA_FIRST_WEEK);
const LAST_MONTH: IsoDate = monthStart(AGENDA_LAST_WEEK);
const groupKey = (group: AgendaGroup) =>
  group.kind === 'day' || group.kind === 'today' ? `${group.kind}-${group.date}` : group.kind;
const groupHeadingId = (group: AgendaGroup) => `agenda-group-${groupKey(group)}`;
/** Single-date groups (any day, past ones too) and the undated group keep the user's order. */
const isSortable = (group: AgendaGroup) =>
  group.kind === 'day' || group.kind === 'today' || group.kind === 'undated';

/** Count wording shared by the strip, the group headings and the accessible names. */
function useCountText() {
  const { t } = useTranslation('dashboard');
  return (count: number, complete: boolean) =>
    complete
      ? t('agenda.count', { count })
      : count > 0
        ? t('agenda.countAtLeast', { count })
        : t('agenda.notLoaded');
}

/**
 * "2 tasks (1 To do, 1 Doing)": the count text plus the count of each status, so the calendar's
 * coloured dots are never the only information.
 */
function useDayTasksText() {
  const { t } = useTranslation(['dashboard', 'tasks']);
  const countText = useCountText();
  return (day: AgendaDay) => {
    const base = countText(day.count, day.complete);
    const parts = TASK_STATUSES.map(
      (status) =>
        [status, day.statuses.filter((candidate) => candidate === status).length] as const,
    )
      .filter(([, count]) => count > 0)
      .map(([status, count]) =>
        t('dashboard:agenda.statusCount', { count, status: t(`tasks:status.${status}`) }),
      );
    return parts.length
      ? t('dashboard:agenda.withStatuses', { tasks: base, statuses: parts.join(', ') })
      : base;
  };
}

const MAX_DOTS = 4;

/**
 * One dot per task in the status palette, in status order, up to four and then a "+". A day whose
 * list may be incomplete ends in "+" too (at least this many), and "–" when nothing is known.
 */
function StatusDots({ day }: { day: AgendaDay }) {
  if (!day.complete && day.count === 0) return <span>–</span>;
  return (
    <>
      {day.statuses.slice(0, MAX_DOTS).map((status, index) => (
        <span
          key={index}
          aria-hidden="true"
          data-status={status}
          className={cn('size-1.5 rounded-full', TASK_STATUS_SWATCH[status])}
        />
      ))}
      {(day.count > MAX_DOTS || (!day.complete && day.count > 0)) && <span>+</span>}
    </>
  );
}

/**
 * The month as Monday-first week rows of day buttons. Markers use the loaded task list with the
 * agenda's own completeness rule (one `buildAgenda` per row), so a day that may be missing tasks
 * shows the same "not loaded" mark as the week strip; no extra request is made.
 */
function MonthGrid({
  month,
  monthLabel,
  selectedDay,
  today,
  items,
  limit,
  onGoto,
}: {
  month: IsoDate;
  monthLabel: string;
  selectedDay: IsoDate;
  today: IsoDate;
  items: readonly Task[] | null;
  limit: number;
  onGoto: (day: IsoDate) => void;
}) {
  const { t, i18n } = useTranslation('dashboard');
  const dayText = useDayTasksText();
  const next = addMonths(month, 1);
  const rows: IsoDate[] = [];
  for (let start = weekStartOf(month); compareIsoDate(start, next) < 0; start = addDays(start, 7))
    rows.push(start);
  const mondays = weekDays(rows[0]!);
  return (
    <div className="flex flex-col gap-1">
      <div
        aria-hidden="true"
        className="grid grid-cols-7 text-center text-[11px] text-muted-foreground"
      >
        {mondays.map((date) => (
          <span key={date}>{formatIsoDate(date, i18n.language, { weekday: 'short' })}</span>
        ))}
      </div>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={1}
        value={selectedDay}
        // A re-clicked day reports '' instead of a day; there is nothing to move to.
        onValueChange={(day) => day && onGoto(day)}
        aria-label={t('agenda.monthDays', { date: monthLabel })}
        className="grid w-full grid-cols-7"
      >
        {rows.flatMap((start) => {
          const days = items
            ? buildAgenda({ items, today, weekStart: start, limit }).days
            : undefined;
          return weekDays(start).map((date, index) => {
            const day = days?.[index];
            const inMonth = compareIsoDate(date, month) >= 0 && compareIsoDate(date, next) < 0;
            const longDate = formatIsoDate(date, i18n.language, {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            });
            const flagged = day !== undefined && day.overdue && day.count > 0;
            const labelParts = [
              day
                ? t('agenda.dayLabel', {
                    date: longDate,
                    tasks: dayText(day),
                  })
                : longDate,
            ];
            if (date === today) labelParts.push(t('agenda.today'));
            if (flagged) labelParts.push(t('agenda.overdue'));
            return (
              <ToggleGroupItem
                key={date}
                value={date}
                aria-label={labelParts.join(', ')}
                className={cn(
                  DAY_CELL,
                  isWeekend(date) && date !== today && WEEKEND_CELL,
                  !inMonth && 'text-muted-foreground opacity-60',
                  date === today && 'border-primary ring-1 ring-primary',
                )}
              >
                <span className="text-sm leading-tight font-semibold tabular-nums">
                  {formatIsoDate(date, i18n.language, { day: 'numeric' })}
                </span>
                <span className="flex h-3 items-center gap-0.5 text-[11px] leading-none tabular-nums">
                  {flagged && (
                    <TriangleAlert aria-hidden="true" className="size-3 text-destructive" />
                  )}
                  {day && <StatusDots day={day} />}
                </span>
              </ToggleGroupItem>
            );
          });
        })}
      </ToggleGroup>
    </div>
  );
}

/**
 * Week title, navigation and the seven-day strip. Counts come from the model; without an agenda
 * (the task list is loading or failed) the strip shows dates only.
 */
export function ScheduleHeader({
  weekStart,
  selectedDay,
  today,
  agenda,
  limit,
  announcement,
  onNavigate,
  onDay,
  onGoto,
  items,
}: {
  weekStart: IsoDate;
  selectedDay: IsoDate;
  today: IsoDate;
  agenda: Agenda | null;
  /** The task-list cap, named by the truncation banner. */
  limit: number;
  /** Polite live-region text: the week label after navigation. */
  announcement: string;
  onNavigate: (navigation: WeekNavigation) => void;
  onDay: (day: IsoDate) => void;
  /** A day picked on the month grid: the agenda moves to its week and day. */
  onGoto: (day: IsoDate) => void;
  /** The loaded task list the month markers are counted from; `null` while unavailable. */
  items: readonly Task[] | null;
}) {
  const { t, i18n } = useTranslation('dashboard');
  const dayText = useDayTasksText();
  const [view, setViewState] = useState<CalendarView>(readCalendarView);
  const setView = (next: CalendarView) => {
    setViewState(next);
    writeCalendarView(next);
  };
  // Month browsing is local to the grid; it follows the selected day again once that changes.
  const [browsed, setBrowsed] = useState<{ month: IsoDate; forDay: IsoDate } | null>(null);
  const month = browsed && browsed.forDay === selectedDay ? browsed.month : monthStart(selectedDay);
  const browse = (target: IsoDate) => setBrowsed({ month: target, forDay: selectedDay });
  const monthLabel = formatIsoDate(month, i18n.language, { month: 'long', year: 'numeric' });
  const weekLabel = formatIsoDate(weekStart, i18n.language, { dateStyle: 'medium' });
  return (
    <section aria-labelledby="dashboard-schedule" className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="dashboard-schedule" className="text-base font-semibold">
          {view === 'week'
            ? t('agenda.scheduleTitle', { date: weekLabel })
            : t('agenda.scheduleMonthTitle', { date: monthLabel })}
        </h2>
        <div className="flex flex-wrap items-center gap-1">
          <div role="group" aria-label={t('agenda.view')} className="flex gap-1">
            {(['week', 'month'] as const).map((choice) => (
              <Button
                key={choice}
                variant={view === choice ? 'default' : 'outline'}
                size="sm"
                aria-pressed={view === choice}
                onClick={() => setView(choice)}
              >
                {t(choice === 'week' ? 'agenda.viewWeek' : 'agenda.viewMonth')}
              </Button>
            ))}
          </div>
          {view === 'month' ? (
            <>
              <Button
                variant="outline"
                size="icon-sm"
                title={t('agenda.previousMonth')}
                aria-label={t('agenda.previousMonth')}
                disabled={month === FIRST_MONTH}
                onClick={() => browse(addMonths(month, -1))}
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                title={t('agenda.nextMonth')}
                aria-label={t('agenda.nextMonth')}
                disabled={month === LAST_MONTH}
                onClick={() => browse(addMonths(month, 1))}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={month === monthStart(today)}
                onClick={() => browse(monthStart(today))}
              >
                {t('agenda.thisMonth')}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="outline"
                size="icon-sm"
                title={t('agenda.previousWeek')}
                aria-label={t('agenda.previousWeek')}
                disabled={weekStart === AGENDA_FIRST_WEEK}
                onClick={() => onNavigate('previous')}
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                title={t('agenda.nextWeek')}
                aria-label={t('agenda.nextWeek')}
                disabled={weekStart === AGENDA_LAST_WEEK}
                onClick={() => onNavigate('next')}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={weekStart === weekStartOf(today)}
                onClick={() => onNavigate('thisWeek')}
              >
                {t('agenda.thisWeek')}
              </Button>
            </>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{t('agenda.scope')}</p>
      {view === 'month' ? (
        <MonthGrid
          month={month}
          monthLabel={monthLabel}
          selectedDay={selectedDay}
          today={today}
          items={items}
          limit={limit}
          onGoto={onGoto}
        />
      ) : (
        <ToggleGroup
          type="single"
          variant="outline"
          spacing={1}
          value={selectedDay}
          // A re-clicked item reports '' instead of a day; the reducer ignores it.
          onValueChange={onDay}
          aria-label={t('agenda.days', { date: weekLabel })}
          className="grid w-full grid-cols-7"
        >
          {weekDays(weekStart).map((date, index) => {
            const day = agenda?.days[index];
            const longDate = formatIsoDate(date, i18n.language, {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            });
            const isToday = date === today;
            const flagged = day !== undefined && day.overdue && day.count > 0;
            const labelParts = [
              day
                ? t('agenda.dayLabel', {
                    date: longDate,
                    tasks: dayText(day),
                  })
                : longDate,
            ];
            if (isToday) labelParts.push(t('agenda.today'));
            if (flagged) labelParts.push(t('agenda.overdue'));
            return (
              <ToggleGroupItem
                key={date}
                value={date}
                aria-label={labelParts.join(', ')}
                className={cn(
                  DAY_CELL,
                  isWeekend(date) && !isToday && WEEKEND_CELL,
                  isToday && 'border-primary ring-1 ring-primary',
                )}
              >
                <span className="text-[11px] leading-none text-muted-foreground">
                  {formatIsoDate(date, i18n.language, { weekday: 'short' })}
                </span>
                <span className="text-base leading-tight font-semibold tabular-nums">
                  {formatIsoDate(date, i18n.language, { day: 'numeric' })}
                </span>
                {day && (
                  <span className="flex h-3 items-center gap-0.5 text-[11px] leading-none tabular-nums">
                    {flagged && (
                      <TriangleAlert aria-hidden="true" className="size-3 text-destructive" />
                    )}
                    <StatusDots day={day} />
                  </span>
                )}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      )}
      {agenda?.banner && (
        <Alert role="status">
          <AlertDescription>
            {agenda.banner === 'unordered'
              ? t('agenda.unordered')
              : agenda.banner === 'truncatedUndated'
                ? t('agenda.truncatedUndated')
                : t('agenda.truncated', {
                    limit,
                    date: agenda.boundary
                      ? formatIsoDate(agenda.boundary, i18n.language, { dateStyle: 'medium' })
                      : '',
                  })}
          </AlertDescription>
        </Alert>
      )}
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </section>
  );
}

/**
 * Covers of the projects of every listed task, observed here so the observers outlive the rows:
 * week and day navigation only moves rows between groups, and a remounted row must not
 * revalidate its project. The set is the same one the rows used to observe one by one (every
 * listed task sits in some group), and the keys are the shared `['project', id]` ones, so
 * fetching, deduplication and invalidation are unchanged. A failed refetch drops the cached
 * cover instead of showing it.
 */
function useProjectCovers(agenda: Agenda | null) {
  const ids = new Set<string>();
  for (const group of agenda?.groups ?? []) for (const task of group.tasks) ids.add(task.projectId);
  const sorted = [...ids].sort();
  const results = useProjectsById(sorted);
  const covers = new Map<string, { assetId: string } | null>();
  sorted.forEach((id, index) => {
    const project = results[index];
    covers.set(id, project?.error ? null : (project?.data?.cover ?? null));
  });
  return covers;
}

function useEstimate() {
  const { t } = useTranslation(['dashboard', 'tasks']);
  return (minutes: number | null) =>
    minutes === null
      ? t('dashboard:agenda.noEstimate')
      : t('tasks:durationHours', { value: minutesToHours(minutes) });
}

/** A day group that accepts dropped tasks; groups without a drop date (null) never do. */
function DropGroup({
  date,
  children,
  ...props
}: { date: IsoDate | null; children: ReactNode } & ComponentProps<'section'>) {
  // dnd-kit needs unique ids: disabled groups use their unique heading id, never a date.
  const { setNodeRef, isOver } = useDroppable({
    id: date ?? `group:${props['aria-labelledby']}`,
    disabled: date === null,
  });
  return (
    <section
      {...props}
      ref={setNodeRef}
      className={cn(props.className, isOver && 'ring-2 ring-ring')}
    >
      {children}
    </section>
  );
}

/**
 * Sends one due-date change through the task editor's own update path (with its confirmations)
 * and shows a failure. Nothing moves optimistically: the row changes day when the refetch lands.
 */
function DueDateMove({ task, dueDate }: { task: Task; dueDate: IsoDate }) {
  const update = useConfirmedTaskUpdate(task.projectId);
  const sent = useRef(false);
  const { mutate } = update;
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    mutate({ id: task.id, dueDate });
  }, [mutate, task.id, dueDate]);
  return (
    <>
      <ApiErrorMessage error={update.error} />
      {update.dialog}
    </>
  );
}

/** The row's due date as the tasks list's date picker; saves like a drop, errors shown below. */
function DueDateEdit({ task }: { task: Task }) {
  const update = useConfirmedTaskUpdate(task.projectId);
  return (
    <>
      <DueDatePicker
        name={task.title}
        value={task.dueDate}
        readOnly={false}
        pending={update.isPending}
        highlight={false}
        onChange={(dueDate) => update.mutate({ id: task.id, dueDate })}
      />
      <ApiErrorMessage error={update.error} />
      {update.dialog}
    </>
  );
}

/** The row's status: the tasks list's selector for writable tasks, the plain badge otherwise. */
function StatusEdit({ task }: { task: Task }) {
  const { t } = useTranslation('tasks');
  const update = useConfirmedTaskUpdate(task.projectId);
  if (!task.canWrite) return <TaskStatusBadge status={task.status} />;
  return (
    <>
      <TaskStatusSelect
        value={task.status}
        disabled={update.isPending}
        onChange={(status) =>
          update.mutate({ id: task.id, status }, { previousStatus: task.status })
        }
        trigger={{
          'aria-label': t('statusFor', { title: task.title }),
          size: 'sm',
          className: 'h-8! w-24 min-w-0 px-1.5 text-xs [&>span]:truncate',
        }}
      />
      <ApiErrorMessage error={update.error} />
      {update.dialog}
    </>
  );
}

function AgendaRow({
  task,
  cover,
  overdue,
  selected,
  sortable,
  onOpen,
}: {
  task: Task;
  cover: { assetId: string } | null;
  overdue: boolean;
  selected: boolean;
  /** The row's group keeps a personal order, so the grip also reorders it. */
  sortable: boolean;
  onOpen: (taskId: string) => void;
}) {
  const { t, i18n } = useTranslation(['dashboard', 'projects']);
  const estimate = useEstimate();
  // Only a writable task has the grip; the grip is its own button, apart from the title. The
  // group's SortableContext decides whether other rows can be dropped on this one.
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    disabled: { draggable: !task.canWrite },
  });
  return (
    <li
      ref={setNodeRef}
      id={taskAnchor(task.id)}
      style={{
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
        transition,
      }}
      className={cn(
        'flex min-w-0 items-center gap-2 px-2 py-1.5',
        selected && 'bg-muted',
        // The drag overlay follows the pointer; the row stays as a placeholder.
        isDragging && 'opacity-50',
      )}
    >
      {task.canWrite && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0 cursor-grab touch-none"
          aria-label={t(sortable ? 'agenda.dragTaskSortable' : 'agenda.dragTask', {
            title: task.title,
          })}
          {...attributes}
          {...listeners}
        >
          <GripVertical aria-hidden="true" />
        </Button>
      )}
      <Link
        to={`/projects/${task.projectId}`}
        title={task.projectName}
        aria-label={t('projects:openProject', { name: task.projectName })}
        className="shrink-0 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <CoverThumb
          cover={cover}
          name={t('projects:cover.alt', { name: task.projectName })}
          className="h-[27px] w-12"
        />
      </Link>
      <div className="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          aria-haspopup="dialog"
          aria-current={selected || undefined}
          className="w-fit max-w-full rounded-sm text-left font-medium underline underline-offset-4 [overflow-wrap:anywhere] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          onClick={() => onOpen(task.id)}
        >
          {task.title}
        </button>
        {/* A div, not a p: the date editor renders errors and dialogs, which are block content. */}
        <div className="flex flex-wrap items-center gap-x-3 text-xs tabular-nums text-muted-foreground">
          {task.canWrite ? (
            <DueDateEdit task={task} />
          ) : (
            <span>
              {task.dueDate ? formatDateAge(task.dueDate, i18n.language) : t('tasks.undated')}
            </span>
          )}
          {overdue && (
            <span className="font-medium text-destructive">{t('agenda.overdueRow')}</span>
          )}
          <span>{estimate(task.durationMinutes)}</span>
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end justify-center">
        <StatusEdit task={task} />
      </div>
    </li>
  );
}

function groupTitle(
  group: AgendaGroup,
  t: ReturnType<typeof useTranslation<'dashboard'>>['t'],
  language: string,
): string {
  const label = (date: IsoDate) =>
    formatIsoDate(date, language, { weekday: 'short', day: 'numeric', month: 'short' });
  switch (group.kind) {
    case 'overdue':
      return t('agenda.groupOverdue');
    case 'beforeWeek':
      return t('agenda.groupBeforeWeek');
    case 'later':
      return t('agenda.groupLater');
    case 'undated':
      return t('tasks.undated');
    case 'today':
      return t('agenda.groupToday', { date: label(group.date as IsoDate) });
    case 'day':
      return group.isToday
        ? t('agenda.groupToday', { date: label(group.date as IsoDate) })
        : label(group.date as IsoDate);
  }
}

/** The dragged task's title under the pointer, in whichever group it is over. */
function DragPreview({ tasks }: { tasks: ReadonlyMap<string, Task> }) {
  const { active } = useDndContext();
  const task = active ? tasks.get(String(active.id)) : undefined;
  return (
    <DragOverlay>
      {task && (
        <div className="rounded-md border bg-background px-3 py-2 text-sm font-medium shadow-md">
          {task.title}
        </div>
      )}
    </DragOverlay>
  );
}

/**
 * Date-grouped agenda. Grouping, completeness and overdue flags all come from the model; this
 * component only renders them, owns the scroll effect of explicit requests and the task editor.
 */
export function AgendaGroups({
  agenda,
  isPending,
  error,
  selectedDay,
  today,
  selectedTaskId,
  scroll,
  onOpenTask,
  onReorder,
  reorderError,
}: {
  /** `null` while the task list is loading or failed: no rows, counts or empty text. */
  agenda: Agenda | null;
  isPending: boolean;
  error: unknown;
  selectedDay: IsoDate;
  today: IsoDate;
  selectedTaskId: string | null;
  scroll: AgendaScroll | null;
  onOpenTask: (taskId: string) => void;
  /** Personal order: moves the task before `beforeId` within its group (`null`: last). */
  onReorder: (id: string, beforeId: string | null) => void;
  reorderError: unknown;
}) {
  const { t, i18n } = useTranslation(['dashboard', 'common']);
  const countText = useCountText();
  const covers = useProjectCovers(agenda);
  const empty = agenda !== null && agenda.groups.every((group) => group.tasks.length === 0);
  const undated = agenda?.groups.find((group) => group.kind === 'undated');
  // Mouse after a short drag, touch after a press-and-hold so scrolling still works, and keys.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [move, setMove] = useState<{ task: Task; dueDate: IsoDate; seq: number } | null>(null);
  const moves = useRef(0);
  const tasks = new Map(
    (agenda?.groups ?? []).flatMap((group) => group.tasks.map((task) => [task.id, task] as const)),
  );
  const groupOf = new Map(
    (agenda?.groups ?? []).flatMap((group) => group.tasks.map((task) => [task.id, group] as const)),
  );
  // Today and future days accept dropped tasks; past days and the other groups do not.
  const dropDate = (group: AgendaGroup) =>
    (group.kind === 'day' || group.kind === 'today') && groupState(group, today) !== 'past'
      ? (group.date as IsoDate)
      : null;
  /**
   * What dropping `activeId` on `overId` does: another row of the same sortable group reorders
   * (the server needs the task now after it); a day group, or a row of one, sets that due date.
   */
  const outcome = (
    activeId: UniqueIdentifier,
    overId: UniqueIdentifier | undefined,
  ): { beforeId: string | null } | { dueDate: IsoDate } | null => {
    const task = tasks.get(String(activeId));
    if (!task || overId === undefined || overId === task.id) return null;
    const from = groupOf.get(task.id)!;
    const target = groupOf.get(String(overId));
    if (target === from) {
      if (!isSortable(from)) return null;
      const ids = from.tasks.map((row) => row.id);
      const next = arrayMove(ids, ids.indexOf(task.id), ids.indexOf(String(overId)));
      return { beforeId: next[next.indexOf(task.id) + 1] ?? null };
    }
    // Drop targets are day groups and their rows, so a non-task `over` is always a date.
    const date = target ? dropDate(target) : (overId as IsoDate);
    return date && date !== task.dueDate ? { dueDate: date } : null;
  };
  const dayLabel = (date: unknown) =>
    formatIsoDate(String(date), i18n.language, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
  const drop = ({ active, over }: DragEndEvent) => {
    const result = outcome(active.id, over?.id);
    if (!result) return;
    if ('beforeId' in result) return onReorder(String(active.id), result.beforeId);
    moves.current += 1;
    setMove({ task: tasks.get(String(active.id))!, dueDate: result.dueDate, seq: moves.current });
  };
  const titleOf = (id: UniqueIdentifier) => tasks.get(String(id))?.title;

  // Explicit day and "show in agenda" requests only: never on mount, refetch or rollover.
  useEffect(() => {
    if (!scroll) return;
    // Anchors may contain "+" (expanded years), so they are looked up by ID, not by selector.
    document
      .getElementById(scroll.target === 'day' ? dayAnchor(scroll.id) : taskAnchor(scroll.id))
      ?.scrollIntoView({ block: scroll.target === 'day' ? 'start' : 'nearest' });
  }, [scroll]);

  return (
    <section aria-labelledby="dashboard-agenda" className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="dashboard-agenda" className="text-base font-semibold">
          {t('agenda.agendaTitle')}
        </h2>
        {undated && undated.tasks.length > 0 && (
          <a
            href={`#${groupHeadingId(undated)}`}
            className="text-sm underline underline-offset-4 hover:no-underline"
            onClick={(event) => {
              event.preventDefault();
              const target = document.getElementById(groupHeadingId(undated));
              target?.scrollIntoView({ block: 'start' });
              target?.focus();
            }}
          >
            {undated.complete
              ? t('agenda.undatedLink', { count: undated.tasks.length })
              : t('agenda.undatedLinkAtLeast', { count: undated.tasks.length })}
          </a>
        )}
      </div>
      {isPending && <p>{t('common:loading')}</p>}
      <ApiErrorMessage error={error} />
      <ApiErrorMessage error={reorderError} />
      {move && <DueDateMove key={move.seq} task={move.task} dueDate={move.dueDate} />}
      {empty && <p className="text-sm text-muted-foreground">{t('tasks.empty')}</p>}
      {agenda && !empty && (
        <DndContext
          sensors={sensors}
          onDragEnd={drop}
          accessibility={{
            screenReaderInstructions: { draggable: t('agenda.dragInstructions') },
            announcements: {
              onDragStart: ({ active }) => t('agenda.dragPicked', { title: titleOf(active.id) }),
              onDragOver: ({ active, over }) => {
                if (!over) return undefined;
                const target = groupOf.get(String(over.id));
                const date = target ? dropDate(target) : over.id;
                return target && target === groupOf.get(String(active.id))
                  ? t('agenda.dragOverTask', { title: titleOf(active.id), other: titleOf(over.id) })
                  : date
                    ? t('agenda.dragOver', { title: titleOf(active.id), date: dayLabel(date) })
                    : undefined;
              },
              onDragEnd: ({ active, over }) => {
                const result = outcome(active.id, over?.id);
                return !result
                  ? t('agenda.dragUnchanged', { title: titleOf(active.id) })
                  : 'beforeId' in result
                    ? t('agenda.dragReordered', { title: titleOf(active.id) })
                    : t('agenda.dragDropped', {
                        title: titleOf(active.id),
                        date: dayLabel(result.dueDate),
                      });
              },
              onDragCancel: ({ active }) =>
                t('agenda.dragCancelled', { title: titleOf(active.id) }),
            },
          }}
        >
          <div className="flex flex-col gap-3">
            {agenda.groups.map((group) => {
              const headingId = groupHeadingId(group);
              const anchored = group.kind === 'day' || group.kind === 'today';
              const state = groupState(group, today);
              const weekend =
                group.kind === 'day' && !group.isToday && isWeekend(group.date as IsoDate);
              return (
                <DropGroup
                  key={groupKey(group)}
                  date={dropDate(group)}
                  id={anchored && group.date ? dayAnchor(group.date) : undefined}
                  aria-labelledby={headingId}
                  className={cn(
                    'min-w-0 rounded-md border',
                    state && STATE_BORDER[state],
                    weekend && 'bg-muted/30',
                  )}
                >
                  <div
                    className={cn(
                      'flex items-baseline justify-between gap-2 px-3 py-1.5 text-sm',
                      weekend ? 'bg-muted/50 text-muted-foreground' : 'bg-muted',
                      // An empty complete day shows only its header, so no divider under it.
                      (group.tasks.length > 0 || !group.complete) && 'border-b',
                      group.date === selectedDay &&
                        'shadow-[inset_4px_0_0_0_var(--color-foreground)]',
                    )}
                  >
                    <h3
                      id={headingId}
                      tabIndex={-1}
                      className="font-semibold outline-none [overflow-wrap:anywhere]"
                    >
                      {groupTitle(group, t, i18n.language)}
                    </h3>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {countText(group.tasks.length, group.complete)}
                    </span>
                  </div>
                  {group.tasks.length > 0 ? (
                    <SortableContext
                      id={groupKey(group)}
                      items={group.tasks.map((task) => task.id)}
                      strategy={verticalListSortingStrategy}
                      // Rows of mixed-date groups can still be dragged to a day, never reordered.
                      disabled={isSortable(group) ? false : { draggable: false, droppable: true }}
                    >
                      <ul className="flex flex-col divide-y">
                        {group.tasks.map((task) => (
                          <AgendaRow
                            key={task.id}
                            task={task}
                            cover={covers.get(task.projectId) ?? null}
                            overdue={group.kind === 'overdue' || group.overdue}
                            selected={task.id === selectedTaskId}
                            sortable={isSortable(group)}
                            onOpen={onOpenTask}
                          />
                        ))}
                      </ul>
                    </SortableContext>
                  ) : (
                    !group.complete && (
                      <p className="p-3 text-sm text-muted-foreground">
                        {t('agenda.notLoadedBody')}
                      </p>
                    )
                  )}
                </DropGroup>
              );
            })}
          </div>
          <DragPreview tasks={tasks} />
        </DndContext>
      )}
    </section>
  );
}
