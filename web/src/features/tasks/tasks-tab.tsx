import { useId, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { ChevronRight, CornerDownRight, GripVertical, Lock } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { TaskSheet } from './task-sheet';
import { NewTaskBar } from './new-task-bar';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { TaskFilters } from './task-filters';
import {
  changeTaskFilters,
  clearTaskFilters,
  hasTaskFilters,
  readTaskFilters,
} from './task-filter-state';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { RowActions } from '@/components/row-actions';
import { EmptyState, LoadingState } from '@/components/states';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Item, ItemGroup, ItemTitle } from '@/components/ui/item';
import { ApiErrorMessage } from '@/components/api-error';
import { TeamOverrideMarker } from '@/components/team-override-marker';
import { formatDateAge } from '@/lib/age';
import { readId } from '@/lib/search-params';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { cn } from '@/lib/utils';
import { dueState, today } from './due-date';
import { minutesToHours } from './duration';
import { CLOSED_TASK_STATUSES, type Task, type TaskStatus } from 'shared';
import { AssigneePicker, TaskStatusSelect } from './task-selects';
import {
  useAssigneeDirectory,
  useDeleteTask,
  useMoveTask,
  useProjectTasks,
  useTaskFilterOptions,
} from './use-tasks';
import { useConfirmedTaskUpdate } from './use-confirmed-task-update';
import { TaskDeleteDialog } from './task-delete-dialog';
import { TaskMoveDialog } from './task-move-dialog';
import { buildTaskTree, siblingMove, visibleTaskRows, type TaskTreeRow } from './task-tree';

/**
 * Table columns: drag handle, status, title, project (only in lists that can mix projects), tags,
 * assignee, due date, effort, parent task, menu. Every track except the title is fixed, so the header
 * and the rows line up across both sections; the title owns the flexible track and never collapses.
 * The assignee track fits an avatar or the short "Assign" link. Below `sm` the same order wraps
 * into three rows and the header is read by screen readers only.
 */
const ROW_GRID = {
  withProject:
    'sm:grid-cols-[2rem_3.75rem_minmax(4.5rem,1fr)_3.5rem_2.75rem_3rem_5rem_3.5rem_3.5rem_2rem] md:grid-cols-[2rem_4.5rem_minmax(6.25rem,1fr)_4rem_3.5rem_3.5rem_6.5rem_4rem_5rem_2rem] xl:grid-cols-[2rem_5rem_minmax(11rem,1fr)_6.5rem_5.5rem_4rem_9rem_4.5rem_7.5rem_2rem]',
  withoutProject:
    'sm:grid-cols-[2rem_3.75rem_minmax(4.5rem,1fr)_2.75rem_3rem_5rem_3.5rem_3.5rem_2rem] md:grid-cols-[2rem_4.5rem_minmax(6.25rem,1fr)_3.5rem_3.5rem_6.5rem_4rem_5rem_2rem] xl:grid-cols-[2rem_5rem_minmax(11rem,1fr)_5.5rem_4rem_9rem_4.5rem_7.5rem_2rem]',
};
const rowGrid = (projectColumn: boolean) =>
  projectColumn ? ROW_GRID.withProject : ROW_GRID.withoutProject;
/** Gaps and padding shared by the header and the rows, so their tracks start at the same x. */
const ROW_SPACING = 'gap-x-2 px-2 sm:gap-x-1 sm:p-2 lg:gap-x-2';

/** Meta text of a row: muted, never the widest element in its column. */
const META_CLASS = 'shrink-0 text-xs text-muted-foreground tabular-nums';

/**
 * The row whose sheet is open: a subtle surface plus a left accent bar (theme tokens only), so the
 * highlight is not colour-only either (`aria-current` marks it for assistive tech). The bar is drawn
 * over the border, never inside the layout, so the row keeps its size and columns.
 */
const SELECTED_ROW_CLASS =
  "relative bg-primary/5 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary before:content-['']";

/**
 * Look of the due date in a row: plain text, no fill, border, shadow or icon, so the column reads as
 * data instead of a control. The whole cell still has a usable touch target on phones.
 */
const DUE_DATE_TEXT_CLASS =
  'inline-flex min-h-11 min-w-0 items-center rounded-sm text-xs tabular-nums sm:min-h-0 sm:py-0.5';

/**
 * Due date emphasis: theme tokens only, three distinct levels. Overdue is destructive (red), due
 * today is the amber "on hold" status token (the palette's attention colour in every theme) and
 * later dates keep the neutral foreground. Today also carries a visible label, so the state never
 * depends on colour alone.
 */
const DUE_TODAY_TEXT_CLASS = 'font-medium text-status-on-hold';

/** Deeper subtasks stop indenting here, so the title track never collapses on narrow screens. */
const MAX_INDENT_DEPTH = 3;

/** Place of a row in its section's task tree; absent when the section has no subtask nested. */
type RowNesting = {
  depth: number;
  /** Null without nested subtasks: the row gets a cue slot, not a toggle. */
  expanded: boolean | null;
  toggle: () => void;
};

export function DueDatePicker({
  value,
  readOnly,
  pending,
  highlight,
  name,
  onChange,
}: {
  name: string;
  value: string | null;
  /** No `canWrite` on the task: the date is shown as text, with no editable popover. */
  readOnly: boolean;
  /** A PATCH is in flight: the trigger is not clickable, but stays an accessible button. */
  pending: boolean;
  /** Overdue/today/soon emphasis; off for finished tasks. */
  highlight: boolean;
  onChange: (dueDate: string | null) => void;
}) {
  const { t, i18n } = useTranslation(['tasks', 'common']);
  const [open, setOpen] = useState(false);
  const selected = value ? new Date(`${value}T00:00:00`) : undefined;
  const state = highlight ? dueState(value) : 'later';
  const text = value ? formatDateAge(value, i18n.language) : null;
  const emphasis = cn(
    // An empty value is the quietest text in the row, not the loudest.
    !value && 'font-normal text-muted-foreground',
    state === 'overdue' && 'text-destructive',
    state === 'today' && DUE_TODAY_TEXT_CLASS,
    state === 'soon' && 'font-medium text-foreground',
  );
  // Read-only tasks get plain text only: no popover, no focus stop, no button semantics.
  if (readOnly)
    return <span className={cn(DUE_DATE_TEXT_CLASS, emphasis)}>{text ?? t('common:empty')}</span>;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={pending}
          aria-label={t('dueDateFor', { title: name })}
          className={cn(
            DUE_DATE_TEXT_CLASS,
            'shrink-0 bg-transparent p-0 text-left shadow-none outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50',
            emphasis,
          )}
        >
          {text ?? t('noDueDate')}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-0">
        <Calendar
          mode="single"
          selected={selected}
          onSelect={(day) => {
            onChange(day ? today(day) : null);
            setOpen(false);
          }}
        />
        {value && (
          <div className="border-t border-border p-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onChange(null);
                setOpen(false);
              }}
            >
              {t('clearDueDate')}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function TaskRow({
  task,
  showProject,
  projectColumn,
  selected,
  open,
  openParent,
  rowRef,
  rowStyle,
  handle,
  nesting,
}: {
  task: Task;
  /** Cross-project list: say which project the task belongs to. */
  showProject: boolean;
  /** The list can mix projects, so it has a project column. */
  projectColumn: boolean;
  /** This task is the one open in the sheet. */
  selected: boolean;
  open: () => void;
  /** Opens another task (the parent) in the sheet; navigation, never an edit of this row. */
  openParent: (id: string) => void;
  /** Set by `SortableTaskRow`: drag-and-drop wiring of the row. */
  rowRef?: Ref<HTMLDivElement>;
  rowStyle?: CSSProperties;
  handle?: ReactNode;
  nesting?: RowNesting;
}) {
  const { t } = useTranslation(['tasks', 'common']);
  const directory = useAssigneeDirectory(task.projectId).data?.items ?? [];
  const update = useConfirmedTaskUpdate(task.projectId);
  const remove = useDeleteTask();
  const [confirming, setConfirming] = useState(false);
  const [moving, setMoving] = useState(false);
  // `canWrite` is permission (it allows the restore); an archived task is read-only until then.
  const archived = task.status === 'archived';
  const editable = task.canWrite && !archived;
  // The row's access question and a lifecycle dialog are never open together.
  const lifecycleBlocked = update.isPending || update.confirming;
  const closed = (CLOSED_TASK_STATUSES as readonly TaskStatus[]).includes(task.status);
  // A closed task keeps its date in the row but is never emphasised as open.
  const state = closed ? 'later' : dueState(task.dueDate);
  // Rolled up by the server (same figure as the sheet): the grid never derives planning figures.
  const effort =
    task.effort.minutes === 0
      ? null
      : t('durationHours', { value: minutesToHours(task.effort.minutes) });
  const partialEffort =
    effort && task.effort.unestimated > 0
      ? t('effortPartial', { value: effort, count: task.effort.unestimated })
      : null;
  const parent = task.parent;
  const empty = <span aria-hidden="true">{t('common:empty')}</span>;

  return (
    <Item
      ref={rowRef}
      style={rowStyle}
      role="row"
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'grid grid-cols-[2.75rem_6rem_minmax(0,1fr)] items-center gap-y-0 rounded-none border-0 border-b border-border py-0.5 last:border-b-0 sm:gap-y-1',
        ROW_SPACING,
        rowGrid(projectColumn),
        selected && SELECTED_ROW_CLASS,
      )}
    >
      <div role="cell" className="min-w-0">
        {handle ?? <span aria-hidden="true" className="block w-11 shrink-0 sm:w-8" />}
      </div>
      <div role="cell" className="min-w-0">
        <TaskStatusSelect
          value={task.status}
          disabled={!task.canWrite || update.isPending}
          onChange={(status) =>
            update.mutate({ id: task.id, status }, { previousStatus: task.status })
          }
          trigger={{
            'aria-label': t('statusFor', { title: task.title }),
            size: 'sm',
            className: cn(
              'h-11! w-24 min-w-0 px-1 text-xs sm:h-8! sm:w-full sm:px-1.5 [&>span]:truncate',
            ),
          }}
        />
      </div>
      <ItemTitle
        role="cell"
        // `line-clamp-none` resets display to block; the toggle and the title share one flex row.
        className="flex! w-full min-w-0 items-baseline gap-2 line-clamp-none"
        style={
          nesting && {
            paddingInlineStart: `${Math.min(nesting.depth, MAX_INDENT_DEPTH) * 0.75}rem`,
          }
        }
      >
        {nesting &&
          (nesting.expanded === null ? (
            // Same width as the toggle, so sibling titles line up; a subtask gets the tree corner.
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center self-center text-muted-foreground sm:size-6"
            >
              {nesting.depth > 0 && <CornerDownRight className="size-3.5" />}
            </span>
          ) : (
            <Button
              variant="ghost"
              size="icon-xs"
              className="size-8 shrink-0 self-center sm:size-6"
              aria-expanded={nesting.expanded}
              aria-label={t(nesting.expanded ? 'collapseSubtasks' : 'expandSubtasks', {
                title: task.title,
              })}
              title={t(nesting.expanded ? 'collapseSubtasks' : 'expandSubtasks', {
                title: task.title,
              })}
              onClick={nesting.toggle}
            >
              <ChevronRight
                aria-hidden="true"
                className={cn('transition-transform', nesting.expanded && 'rotate-90')}
              />
            </Button>
          ))}
        <button
          type="button"
          // Two lines before clipping: the title is the column that matters most.
          className={cn(
            'line-clamp-2 min-h-6 w-full min-w-0 text-left wrap-anywhere hover:underline focus-visible:outline-ring',
            archived && 'text-muted-foreground',
          )}
          title={task.title}
          onClick={open}
        >
          {task.title}
        </button>
        {(archived || task.noteCount > 0 || task.assetCount > 0 || task.teamOverride) && (
          <span className="flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 max-sm:max-w-1/2">
            {archived && (
              <span className={cn(META_CLASS, 'inline-flex items-center gap-1')}>
                <Lock aria-hidden="true" className="size-3" />
                {t('archivedReadOnly')}
              </span>
            )}
            {task.noteCount > 0 && (
              <span className={META_CLASS}>{t('noteCount', { count: task.noteCount })}</span>
            )}
            {task.assetCount > 0 && (
              <span className={META_CLASS}>{t('assetCount', { count: task.assetCount })}</span>
            )}
            {task.teamOverride && <TeamOverrideMarker />}
          </span>
        )}
      </ItemTitle>
      {/*
       * Phones: the remaining cells flow as one wrapping line under the status and title, so no
       * value spills into a neighbour's track. From `sm` the wrapper disappears (`contents`) and
       * every cell sits in its own table track.
       */}
      <div className="col-span-full flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pb-1 pl-13 sm:contents">
        {projectColumn && (
          <div role="cell" className="min-w-0 max-sm:empty:hidden">
            {showProject && (
              <Link
                to={`/projects/${task.projectId}`}
                className="inline-flex min-h-6 min-w-6 max-w-full min-w-0 items-center truncate text-xs text-muted-foreground underline-offset-4 hover:underline max-sm:max-w-32"
              >
                {/* The ellipsis needs a block box: `truncate` on the inline-flex link only clips. */}
                <span className="truncate">{task.projectName}</span>
              </Link>
            )}
          </div>
        )}
        <div role="cell" className="min-w-0 max-sm:empty:hidden">
          {task.tags.length > 0 && (
            <>
              {/* Phones wrap chips; the table column shows one truncated line, so no half-clipped chip. */}
              <div className="flex min-w-0 flex-wrap gap-1 overflow-hidden sm:hidden">
                {task.tags.map((tag) => (
                  <Badge key={tag} variant="outline" className="max-w-full wrap-anywhere">
                    {tag}
                  </Badge>
                ))}
              </div>
              <span
                className="hidden min-w-0 truncate text-xs text-muted-foreground sm:block"
                title={task.tags.join(', ')}
              >
                {task.tags.join(', ')}
              </span>
            </>
          )}
        </div>
        <div role="cell" className="flex min-w-0">
          <AssigneePicker
            assignee={task.assignee}
            users={directory}
            editable={editable}
            pending={update.isPending}
            label={t('assigneeFor', { title: task.title })}
            onChange={(assigneeId) => update.mutate({ id: task.id, assigneeId })}
          />
        </div>
        <div role="cell" className="flex min-w-0 flex-wrap items-center gap-x-2">
          {state === 'overdue' && (
            <span className="shrink-0 text-xs font-medium text-destructive">{t('overdue')}</span>
          )}
          {state === 'today' && (
            <span className={cn('shrink-0 text-xs', DUE_TODAY_TEXT_CLASS)}>{t('dueToday')}</span>
          )}
          <DueDatePicker
            name={task.title}
            value={task.dueDate}
            readOnly={!editable}
            pending={update.isPending}
            highlight={!closed}
            onChange={(dueDate) => update.mutate({ id: task.id, dueDate })}
          />
        </div>
        {/* Phones have no visible header: a short prefix names the value, and empty values drop out. */}
        <div
          role="cell"
          className={cn(
            META_CLASS,
            // The right padding keeps the right-aligned number apart from the next column.
            'min-w-0 truncate sm:pr-3 sm:text-right',
            !effort && 'max-sm:hidden',
          )}
          title={partialEffort ?? undefined}
        >
          {effort ? (
            <>
              <span aria-hidden="true" className="sm:hidden">
                {t('columns.effort')}{' '}
              </span>
              {partialEffort ? (
                <>
                  <span aria-hidden="true">{`${effort}+`}</span>
                  <span className="sr-only">{partialEffort}</span>
                </>
              ) : (
                effort
              )}
            </>
          ) : (
            empty
          )}
        </div>
        <div
          role="cell"
          className={cn(
            META_CLASS,
            'min-w-0 truncate max-sm:max-w-full',
            !parent && 'max-sm:hidden',
          )}
        >
          {parent ? (
            <>
              <span aria-hidden="true" className="sm:hidden">
                {t('columns.parent')}{' '}
              </span>
              {/*
               * The parent is another task and stays readable from here, also for a read-only or
               * archived child: this only navigates, so it never depends on `canWrite`.
               */}
              <button
                type="button"
                className="inline-flex min-h-11 max-w-full min-w-0 items-center rounded-sm text-left underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:min-h-0 sm:py-0.5"
                onClick={() => openParent(parent.id)}
              >
                <span className="truncate" title={`${parent.title} — ${parent.projectName}`}>
                  {parent.title}
                </span>
              </button>
            </>
          ) : (
            empty
          )}
        </div>
        <div
          role="cell"
          className="flex min-w-11 shrink-0 items-center justify-self-end max-sm:ml-auto sm:min-w-0 sm:justify-self-stretch"
        >
          <RowActions
            name={task.title}
            id={task.id}
            linkPath={`/projects/${task.projectId}?tab=tasks&task=${task.id}`}
          >
            {editable && (
              <DropdownMenuItem disabled={lifecycleBlocked} onSelect={() => setMoving(true)}>
                {t('common:moveTo')}
              </DropdownMenuItem>
            )}
            {editable && (
              <DropdownMenuItem
                variant="destructive"
                disabled={lifecycleBlocked}
                onSelect={() => {
                  remove.reset();
                  setConfirming(true);
                }}
              >
                {t('common:delete')}
              </DropdownMenuItem>
            )}
          </RowActions>
        </div>
      </div>
      {(update.error || remove.error) && (
        <div role="cell" aria-colspan={projectColumn ? 10 : 9} className="col-span-full">
          <ApiErrorMessage error={update.error ?? remove.error} />
        </div>
      )}
      {moving && <TaskMoveDialog task={task} close={() => setMoving(false)} />}
      {update.dialog}
      {confirming && (
        <TaskDeleteDialog task={task} remove={remove} close={() => setConfirming(false)} />
      )}
    </Item>
  );
}

/**
 * Column headers of one section, on the same tracks as its rows. Plain text: the rows keep the
 * server order (and the drag order), nested by parent, so nothing here sorts. Phones keep it for
 * screen readers only.
 */
function TaskTableHeader({
  projectColumn,
  sortable,
}: {
  projectColumn: boolean;
  /** The section has drag handles in its first column. */
  sortable: boolean;
}) {
  const { t } = useTranslation(['tasks', 'common']);
  const header = (label: string, className?: string) => (
    <div role="columnheader" className={cn('min-w-0 truncate', className)} title={label}>
      {label}
    </div>
  );
  return (
    <div
      role="row"
      className={cn(
        'grid items-center border-b border-border py-1.5 text-xs font-medium text-muted-foreground max-sm:sr-only',
        ROW_SPACING,
        rowGrid(projectColumn),
      )}
    >
      <div role="columnheader">
        {sortable && <span className="sr-only">{t('columns.reorder')}</span>}
      </div>
      {header(t('columns.status'))}
      {header(t('columns.title'))}
      {projectColumn && header(t('columns.project'))}
      {header(t('columns.tags'))}
      {header(t('columns.assignee'))}
      {header(t('columns.due'))}
      {header(t('columns.effort'), 'sm:pr-3 sm:text-right')}
      {header(t('columns.parent'))}
      <div role="columnheader">
        <span className="sr-only">{t('common:actions')}</span>
      </div>
    </div>
  );
}

/** An undated task row with a keyboard-accessible drag handle (Space/Enter, arrows, Space/Enter). */
function SortableTaskRow(props: {
  task: Task;
  showProject: boolean;
  projectColumn: boolean;
  selected: boolean;
  open: () => void;
  openParent: (id: string) => void;
  nesting?: RowNesting;
}) {
  const { t } = useTranslation('tasks');
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.task.id,
  });
  return (
    <TaskRow
      {...props}
      rowRef={setNodeRef}
      rowStyle={{
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
        transition,
        position: 'relative',
        zIndex: isDragging ? 1 : undefined,
      }}
      handle={
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-11 min-w-11 shrink-0 cursor-grab touch-none sm:size-8 sm:min-w-0"
          aria-label={t('reorder', { title: props.task.title })}
          {...attributes}
          {...listeners}
        >
          <GripVertical />
        </Button>
      }
    />
  );
}

/** One project's tasks, or the caller's tasks across all projects when `projectId` is omitted. */
/** Loaded rows (at most the API cap), right-aligned on the first group heading. */
function TasksShown({ count }: { count: number }) {
  const { t } = useTranslation('tasks');
  return (
    <span className="text-xs text-muted-foreground tabular-nums">{t('tasksShown', { count })}</span>
  );
}

export function TasksTab({
  projectId,
  canWrite = false,
  includeChildren = false,
}: {
  projectId?: string;
  canWrite?: boolean;
  includeChildren?: boolean;
}) {
  const { t } = useTranslation(['tasks', 'common']);
  const [params, setParams] = useSearchParams();
  const filters = readTaskFilters(params, projectId, includeChildren);
  // The URL keeps the typed text at once: only the request waits for the typing to pause.
  const debouncedQ = useDebouncedValue(filters.q ?? '');
  const queries = { ...filters, q: debouncedQ || undefined };
  const tasks = useProjectTasks(projectId, filters.assignee, includeChildren, queries);
  const options = useTaskFilterOptions({ projectId, includeChildren });
  // Same filters as the list, so the optimistic move lands in the key that is on screen.
  const move = useMoveTask(projectId, filters.assignee, includeChildren, queries);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const patchParams = (change: (current: URLSearchParams) => void) =>
    setParams((current) => {
      change(current);
      return current;
    });
  const openTask = (id: string) =>
    patchParams((current) => {
      if (projectId) current.set('tab', 'tasks');
      current.set('task', id);
      // A marked note belongs to the task that was open.
      current.delete('note');
    });
  const openId = params.get('task');
  // A single-project list never shows another project, so it spends no track on it.
  const projectColumn = !projectId || includeChildren;
  const datedHeading = useId();
  const undatedHeading = useId();
  // The server lists dated tasks first (nearest due date), then undated ones in the user's order.
  const items = tasks.data?.items ?? [];
  // Each section nests its own subtasks: a parent in the other section stays a link in the row.
  const datedTree = buildTaskTree(items.filter((task) => task.dueDate));
  const undatedTree = buildTaskTree(items.filter((task) => !task.dueDate));
  // Parents start expanded; the choice lasts while the list is open, across filter changes.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const dated = visibleTaskRows(datedTree, collapsed);
  const undated = visibleTaskRows(undatedTree, collapsed);
  const nestingFor = (tree: TaskTreeRow[]) => {
    const nested = tree.some((row) => row.parentId);
    return (row: TaskTreeRow): RowNesting | undefined =>
      nested
        ? {
            depth: row.depth,
            expanded: row.childIds.length ? !collapsed.has(row.task.id) : null,
            toggle: () => toggle(row.task.id),
          }
        : undefined;
  };
  const datedNesting = nestingFor(datedTree);
  const undatedNesting = nestingFor(undatedTree);
  const titleOf = (id: string | number) => items.find((task) => task.id === id)?.title ?? '';
  const reorder = ({ active, over }: DragEndEvent) => {
    if (!over) return;
    // Only the visible neighbour matters: hidden (filtered) tasks keep their place on the server.
    const change = siblingMove(undatedTree, String(active.id), String(over.id));
    if (change) move.mutate(change);
  };
  // A failed load without rows shows only the error above, never the empty state.
  const loadFailed = tasks.isError && !tasks.data?.items.length;
  const clearFilters = () => setParams(clearTaskFilters(params));
  const changeFilters = (patch: Record<string, string | null>, replace = false) =>
    setParams(changeTaskFilters(params, patch), { replace });

  return (
    <div className="flex flex-col gap-4">
      {(!projectId || canWrite) && (
        <NewTaskBar projectId={projectId} onCreated={(t) => openTask(t.id)} />
      )}
      <TaskFilters
        filters={filters}
        search={params.get('q')?.slice(0, 100) ?? ''}
        options={options.data}
        projectScoped={!!projectId}
        projectId={projectId}
        includeChildren={includeChildren}
        change={changeFilters}
        clear={clearFilters}
      />
      <ApiErrorMessage error={tasks.error ?? options.error} />
      {tasks.isPending ? (
        <LoadingState />
      ) : loadFailed ? null : (tasks.data?.items.length ?? 0) === 0 ? (
        <EmptyState
          title={t(
            hasTaskFilters(filters) ? 'emptyFiltered' : projectId ? 'emptyProject' : 'emptyAll',
          )}
          description={
            projectId && canWrite && !hasTaskFilters(filters)
              ? t('emptyProjectDescription')
              : undefined
          }
          action={
            hasTaskFilters(filters) ? (
              <Button variant="outline" onClick={clearFilters}>
                {t('common:clearFilters')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="flex flex-col gap-6">
          {dated.length > 0 && (
            <section className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <h3 id={datedHeading} className="text-sm font-medium">
                  {t('withDueDate')}
                </h3>
                <TasksShown count={items.length} />
              </div>
              <ItemGroup role="table" aria-labelledby={datedHeading} className="gap-0! border">
                <TaskTableHeader projectColumn={projectColumn} sortable={false} />
                {dated.map((row) => (
                  <TaskRow
                    key={row.task.id}
                    nesting={datedNesting(row)}
                    task={row.task}
                    showProject={row.task.projectId !== projectId}
                    projectColumn={projectColumn}
                    selected={row.task.id === openId}
                    open={() => openTask(row.task.id)}
                    openParent={openTask}
                  />
                ))}
              </ItemGroup>
            </section>
          )}
          {undated.length > 0 && (
            <section className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <h3 id={undatedHeading} className="text-sm font-medium">
                  {t('withoutDueDate')}
                </h3>
                {dated.length === 0 && <TasksShown count={items.length} />}
              </div>
              <ApiErrorMessage error={move.error} />
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={reorder}
                accessibility={{
                  screenReaderInstructions: { draggable: t('reorderInstructions') },
                  announcements: {
                    onDragStart: ({ active }) => t('reorderPicked', { title: titleOf(active.id) }),
                    onDragOver: ({ active, over }) =>
                      over ? t('reorderMoved', { title: titleOf(active.id) }) : undefined,
                    onDragEnd: ({ active }) => t('reorderDropped', { title: titleOf(active.id) }),
                    onDragCancel: ({ active }) =>
                      t('reorderCancelled', { title: titleOf(active.id) }),
                  },
                }}
              >
                <SortableContext
                  items={undated.map(({ task }) => task.id)}
                  strategy={verticalListSortingStrategy}
                >
                  <ItemGroup
                    role="table"
                    aria-labelledby={undatedHeading}
                    className="gap-0! border"
                  >
                    <TaskTableHeader projectColumn={projectColumn} sortable />
                    {undated.map((row) => (
                      <SortableTaskRow
                        key={row.task.id}
                        nesting={undatedNesting(row)}
                        task={row.task}
                        showProject={row.task.projectId !== projectId}
                        projectColumn={projectColumn}
                        selected={row.task.id === openId}
                        open={() => openTask(row.task.id)}
                        openParent={openTask}
                      />
                    ))}
                  </ItemGroup>
                </SortableContext>
              </DndContext>
            </section>
          )}
        </div>
      )}
      <TaskSheet
        id={openId}
        highlightNoteId={openId ? readId(params, 'note') : undefined}
        onOpenTask={openTask}
        close={() =>
          patchParams((current) => {
            current.delete('task');
            current.delete('note');
          })
        }
      />
    </div>
  );
}
