import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Circle, Trash2, UserRound, X } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { TASK_LIST_LIMIT, type Notification } from 'shared';
import { ApiClientError } from '@/lib/api';
import { ApiErrorMessage } from '@/components/api-error';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  NOTIFICATION_BORDER,
  isNoteNotification,
  isTaskNotification,
  notificationContext,
  notificationTargetPath,
  notificationText,
  visibleNotifications,
} from '@/features/notifications/notification-presentation';
import { AssigneeAvatar } from '@/features/tasks/task-selects';
import { TaskSheet } from '@/features/tasks/task-sheet';
import {
  useDeleteNotification,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
} from '@/features/notifications/use-notifications';
import { useNote } from '@/features/notes/use-notes';
import { useNotification } from '@/features/notifications/use-notification';
import { notificationId } from '@/features/push/notification-link';
import {
  useMoveTask,
  useProjectTasks,
  useTask,
  type TaskFilters,
} from '@/features/tasks/use-tasks';
import { formatAge } from '@/lib/age';
import { patchSearchParams, readId } from '@/lib/search-params';
import { cn } from '@/lib/utils';
import { NewTaskBar } from '@/features/tasks/new-task-bar';
import { formatIsoDate } from './agenda-dates';
import { buildAgenda } from './agenda-model';
import { readNotificationsShown, writeNotificationsShown } from './notifications-shown';
import { SelectedContext } from './selected-context';
import { useAgendaSelection } from './use-agenda-selection';
import { useLocalToday } from './use-local-today';
import { AgendaGroups, ScheduleHeader, type WeekNavigation } from './weekly-agenda';

/** The agenda lists the open tasks assigned to the caller. */
const AGENDA_FILTERS: TaskFilters = { statuses: ['todo', 'doing', 'blocked'] };
const detailId = (id: string) => `dashboard-notification-detail-${id}`;

// Links sit above the row's stretched toggle button, so activating one never selects the row.
const LINK_CLASS =
  'relative z-10 text-left underline underline-offset-4 hover:no-underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none';

/** Button that opens the task side modal; Trans injects the escaped text as children. */
function OpenButton({
  onClick,
  bold,
  children,
}: {
  onClick: () => void;
  bold?: boolean;
  children?: ReactNode;
}) {
  return (
    <button type="button" aria-haspopup="dialog" onClick={onClick} className={LINK_CLASS}>
      {bold ? <strong>{children}</strong> : children}
    </button>
  );
}

/**
 * Rich dashboard summary: the actor is shown as an avatar, so the sentence keeps object data and
 * marks the notification object itself in bold. Values are escaped by Trans; no HTML injection.
 */
function NotificationSummary({
  notification,
  onOpenTask,
  onRead,
}: {
  notification: Notification;
  /** Opens the task side modal, on its Notes tab with `noteId` marked when given. */
  onOpenTask: (taskId: string, noteId?: string) => void;
  /** Called by every link: following one counts as reading the notification. */
  onRead: () => void;
}) {
  const { t } = useTranslation(['notifications', 'tasks', 'projects']);
  const noteEvent = isNoteNotification(notification);
  // The DTO carries the note id, not the task it belongs to.
  const note = useNote(notification.projectId, notification.resourceId, noteEvent);
  const noteTaskId = note.error ? undefined : note.data?.task?.id;
  const taskId = isTaskNotification(notification) ? notification.resourceId : noteTaskId;
  const values: Record<string, string> = {
    title: notification.context.taskTitle ?? '',
    project: notification.context.projectName,
    level: t(`projects:levels.${notification.context.projectLevel}`),
  };
  if (notification.type === 'task_status_changed') {
    values.oldStatus = t(`tasks:status.${notification.payload.oldStatus}`);
    values.newStatus = t(`tasks:status.${notification.payload.newStatus}`);
  }
  const projectLink = (to: string) => <Link to={to} onClick={onRead} className={LINK_CLASS} />;
  return (
    <Trans
      ns="notifications"
      i18nKey={`typesRich.${notification.type}`}
      context={notificationContext(notification)}
      values={values}
      components={{
        // A hidden task title (null) or a not yet resolved task stays plain bold text.
        task:
          taskId && notification.context.taskTitle !== null ? (
            <OpenButton
              bold
              onClick={() => {
                onRead();
                onOpenTask(taskId);
              }}
            />
          ) : (
            <strong />
          ),
        strong: <strong />,
        project: projectLink(`/projects/${notification.projectId}`),
        // A task's note opens in the side modal; a project note (or one still loading) on the page.
        note: noteTaskId ? (
          <OpenButton
            onClick={() => {
              onRead();
              onOpenTask(noteTaskId, notification.resourceId);
            }}
          />
        ) : (
          projectLink(
            `/projects/${notification.projectId}?tab=notes&note=${notification.resourceId}`,
          )
        ),
      }}
    />
  );
}

function NotificationSource({ notification }: { notification: Notification }) {
  const { t } = useTranslation('notifications');
  if (!notification.actor)
    return <UserRound aria-hidden="true" className="size-6 text-muted-foreground" />;
  return (
    <AssigneeAvatar
      user={notification.actor}
      label={t('source', { name: notification.actor.name ?? notification.actor.email })}
      title={notification.actor.name ?? notification.actor.email}
    />
  );
}

function NotificationListItem({
  notification,
  selected,
  read,
  markReadPending,
  onSelect,
  onMarkRead,
  onOpenTask,
  actions,
  children,
}: {
  notification: Notification;
  selected: boolean;
  read: boolean;
  markReadPending: boolean;
  onSelect: (n: Notification) => void;
  onMarkRead: (id: string) => void;
  onOpenTask: (taskId: string, noteId?: string) => void;
  /** Expanded-row controls rendered in the notification header, never inside the row toggle. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation(['dashboard', 'notifications', 'tasks', 'projects']);
  const text = notificationText(t, notification);
  const format = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return (
    <li
      data-selected={selected || undefined}
      className={cn(
        'flex min-w-0 flex-col border-l-4',
        NOTIFICATION_BORDER[notification.type],
        // The meaningful selection background never replaces the notification type border.
        selected && 'bg-muted',
      )}
    >
      {/* Hover covers the whole header row, gutters and action area included. */}
      <div className="flex min-w-0 items-start gap-2 hover:bg-muted">
        <span className="flex min-h-11 shrink-0 items-center pl-3">
          {!read && (
            <Circle
              role="img"
              aria-label={t('notifications:unread')}
              className="size-2.5 fill-primary text-primary"
            />
          )}
        </span>
        <div className="relative flex min-h-11 min-w-0 flex-1 flex-col gap-1 py-2 pr-2">
          {/* Stretched toggle: a sibling of the text, so task-title links are never nested in it. */}
          <button
            type="button"
            aria-expanded={selected}
            aria-controls={detailId(notification.id)}
            aria-label={t('notifications.select', { text })}
            className="absolute inset-0 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset focus-visible:outline-none"
            onClick={() => onSelect(notification)}
          />
          <span className="flex min-w-0 items-start gap-2">
            <span className="mt-0.5 flex shrink-0">
              <NotificationSource notification={notification} />
            </span>
            <span
              className={cn('text-sm [overflow-wrap:anywhere]', read && 'text-muted-foreground')}
            >
              <NotificationSummary
                notification={notification}
                onOpenTask={onOpenTask}
                onRead={() => {
                  if (!read) onMarkRead(notification.id);
                }}
              />
            </span>
          </span>
          {/* The shared project is already named, and linked, by the sentence itself. */}
          {notification.type !== 'project_shared' && (
            <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              <Link
                to={`/projects/${notification.projectId}`}
                onClick={() => {
                  if (!read) onMarkRead(notification.id);
                }}
                className={LINK_CLASS}
              >
                {notification.context.projectName}
              </Link>
            </span>
          )}
          <time
            dateTime={notification.createdAt}
            className="text-xs tabular-nums text-muted-foreground"
          >
            {format.format(new Date(notification.createdAt))}{' '}
            {formatAge(new Date(notification.createdAt))}
          </time>
        </div>
        {!read && (
          <Button
            variant="outline"
            size="sm"
            className="m-2 shrink-0"
            aria-label={t('notifications.markReadFor', { text })}
            disabled={markReadPending}
            onClick={() => onMarkRead(notification.id)}
          >
            {t('notifications.markRead')}
          </Button>
        )}
        {selected && actions}
      </div>
      {selected && children}
    </li>
  );
}

export function DashboardPage() {
  const { t, i18n } = useTranslation(['dashboard', 'common', 'notifications']);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // Same unfiltered query and cache as the bell, so both lists share one clock and one page.
  const list = useNotifications();
  // Cached rows from a failed refetch are not a valid list, so neither the bell policy nor a
  // copied notification snapshot is trusted after an error.
  const page = list.error ? [] : (list.data?.items ?? []);
  // The bell policy only caps read rows for display; the opened row is resolved against the page.
  const shownIds = new Set(visibleNotifications(page).map((n) => n.id));
  const unreadTotal = list.data?.unreadCount ?? 0;
  const markRead = useMarkNotificationRead();
  const markAll = useMarkAllNotificationsRead();
  const removeNotification = useDeleteNotification();
  // A synchronous guard plus the pending state prevent duplicate DELETE requests.
  const deletingId = useRef<string | null>(null);
  // A push click opens `/?notification=<id>`: resolve it by ID, not through the latest page.
  const deepLinkId = notificationId(searchParams.get('notification'));
  // Only the ID is kept: a selected row that leaves the list is re-resolved and re-authorized.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [readIds, setReadIds] = useState<ReadonlySet<string>>(new Set());
  const activeId = selectedId ?? deepLinkId;
  const [shown, setShown] = useState(readNotificationsShown);
  // A push deep link still opens its notification while the list is hidden.
  const listVisible = shown || activeId !== null;
  // Resolved against the page, not the display subset: a row the automatic read drops from the
  // read cap is still authorized, so its detail is not unmounted by the refetch that follows.
  const listed = activeId ? (page.find((n) => n.id === activeId) ?? null) : null;
  // Out-of-page events are looked up by ID; stale cached copies are revalidated (staleTime 0).
  const lookup = useNotification(activeId, {
    enabled: activeId !== null && listed === null,
  });
  const lookupMissing = lookup.error instanceof ApiClientError && lookup.error.code === 'NOT_FOUND';
  // A revoked or failed lookup invalidates the detail even if a cached list still contains it.
  // No active ID means no detail at all, even if a cached lookup result is still in memory.
  const current =
    activeId === null || lookup.error
      ? null
      : (listed ?? (list.isPending || lookup.isFetching ? null : (lookup.data ?? null)));
  // A known-failed ID is not a valid row, even while a stale page still lists it. The open row is
  // listed while it stays selected, so reading it cannot drop the detail from the list.
  const rows = page.filter((n) => (n.id === activeId ? !lookup.error : shownIds.has(n.id)));
  const standalone = current && current.id !== listed?.id ? current : null;
  const task = useTask(current && isTaskNotification(current) ? current.resourceId : null);
  // The API applies the assignee and status filters before its own row cap; the whole response is
  // grouped. A failed refetch keeps cached rows, which are suppressed rather than shown stale.
  const tasks = useProjectTasks(undefined, 'me', false, AGENDA_FILTERS);
  // Same key as the list, so the reorder shows at once and rolls back on failure.
  const rank = useMoveTask(undefined, 'me', false, AGENDA_FILTERS);
  const today = useLocalToday();
  const { selection, dispatch, scroll } = useAgendaSelection(today);
  const agenda = tasks.error
    ? null
    : tasks.data
      ? buildAgenda({
          items: tasks.data.items,
          today,
          weekStart: selection.weekStart,
          limit: TASK_LIST_LIMIT,
        })
      : null;
  // The one task editor of the dashboard, opened by agenda rows and notifications; no navigation.
  // The side modal lives in the URL (`task`, and `note` for its marked note on the Notes tab), so
  // an opened modal is shareable; closing removes both.
  const editId = readId(searchParams, 'task') ?? null;
  const editNoteId = editId ? readId(searchParams, 'note') : undefined;
  const setEditId = (id: string | null, noteId?: string) =>
    setSearchParams(
      patchSearchParams(searchParams, { task: id, note: id ? (noteId ?? null) : null }),
      {
        replace: id === null,
      },
    );
  // What the polite live region says: the week after navigating.
  const [announced, setAnnounced] = useState<'week' | null>(null);
  const navigateWeek = (navigation: WeekNavigation) => {
    dispatch({ type: navigation });
    setAnnounced('week');
  };
  const selectDay = (day: string) => {
    dispatch({ type: 'day', day });
    setAnnounced(null);
  };
  const gotoDay = (date: string) => {
    dispatch({ type: 'goto', date });
    setAnnounced(null);
  };
  const announcement =
    announced === 'week'
      ? t('agenda.scheduleTitle', {
          date: formatIsoDate(selection.weekStart, i18n.language, { dateStyle: 'medium' }),
        })
      : '';
  const isRead = (n: Notification) => readIds.has(n.id) || Boolean(n.readAt);
  const addRead = (ids: string[]) => setReadIds((prev) => new Set([...prev, ...ids]));
  // IDs with a read request in flight: a rerender, a refetch or a reopened detail cannot repeat it.
  const readRequests = useRef(new Set<string>());
  const markReadAsync = markRead.mutateAsync;
  const markOneRead = useCallback(
    (id: string) => {
      if (readRequests.current.has(id)) return;
      readRequests.current.add(id);
      void markReadAsync(id)
        .then(
          () => setReadIds((prev) => new Set([...prev, id])),
          // The failure stays visible through ApiErrorMessage; retries remain explicit.
          () => undefined,
        )
        .finally(() => readRequests.current.delete(id));
    },
    [markReadAsync],
  );
  const currentId = current?.id ?? null;
  const currentRead = current !== null && isRead(current);
  // An opened notification is read once, after its detail is resolved and authorized. The attempt
  // belongs to the open selection, not to the resolved detail: a loading, failed or refetched
  // authorization of the same open must never retry a read. Only closing the detail or selecting
  // another notification starts a new attempt; the manual controls stay explicit retries.
  const autoReadActiveId = useRef<string | null>(null);
  useEffect(() => {
    if (activeId === autoReadActiveId.current) return;
    if (activeId === null) {
      autoReadActiveId.current = null;
      return;
    }
    // Wait for the authorized detail before attempting anything for this open.
    if (currentId === null) return;
    autoReadActiveId.current = activeId;
    if (!currentRead) markOneRead(currentId);
  }, [activeId, currentId, currentRead, markOneRead]);
  const selectNotification = (n: Notification) => {
    setSelectedId(n.id);
    if (!deepLinkId) return;
    const next = new URLSearchParams(searchParams);
    next.delete('notification');
    setSearchParams(next, { replace: true });
  };
  const clearActive = () => {
    setSelectedId(null);
    // A push deep link is cleared too, otherwise the detail would reopen on the next render.
    if (!searchParams.has('notification')) return;
    const next = new URLSearchParams(searchParams);
    next.delete('notification');
    setSearchParams(next, { replace: true });
  };
  const closeDetail = () => {
    // Focus goes back to the controlling row when closing a selection that stays in the list.
    if (current && listed && current.id === listed.id)
      document
        .querySelector<HTMLButtonElement>(`button[aria-controls="${detailId(current.id)}"]`)
        ?.focus();
    clearActive();
  };
  const openTask = (n: Notification, taskId: string) => {
    // Opening the detail already read it; this stays the explicit retry after a failed request.
    if (!isRead(n)) markOneRead(n.id);
    setEditId(taskId);
  };
  const readableTask = task.error ? undefined : task.data;
  // The agenda link needs an authorized, dated task that the agenda actually lists; its date comes
  // from the task itself, never from the notification.
  const agendaDate =
    current &&
    isTaskNotification(current) &&
    readableTask?.dueDate &&
    !tasks.error &&
    tasks.data?.items.some((item) => item.id === readableTask.id)
      ? readableTask.dueDate
      : null;
  // Task notifications open the editor over the dashboard; the others navigate to their project.
  const openHref = current && !isTaskNotification(current) ? notificationTargetPath(current) : null;
  const openLabel = current
    ? t(
        isNoteNotification(current)
          ? 'context.openNotes'
          : isTaskNotification(current)
            ? 'context.openTask'
            : 'context.openProject',
      )
    : '';
  const deleteOne = (n: Notification) => {
    if (deletingId.current !== null || removeNotification.isPending) return;
    deletingId.current = n.id;
    removeNotification.mutate(n.id, {
      onSettled: () => {
        deletingId.current = null;
      },
      onSuccess: () => {
        if (activeId === n.id) clearActive();
      },
    });
  };
  const actions = current ? (
    <div className="flex shrink-0 items-start gap-1 pt-2 pr-2">
      {openHref && (
        <Button asChild variant="ghost" size="icon-sm" title={openLabel} aria-label={openLabel}>
          <Link to={openHref}>
            <ArrowUpRight aria-hidden="true" />
          </Link>
        </Button>
      )}
      {isTaskNotification(current) && readableTask && (
        <Button
          variant="ghost"
          size="icon-sm"
          title={openLabel}
          aria-label={openLabel}
          aria-haspopup="dialog"
          onClick={() => openTask(current, readableTask.id)}
        >
          <ArrowUpRight aria-hidden="true" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        title={t('context.close')}
        aria-label={t('context.close')}
        onClick={closeDetail}
      >
        <X aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-destructive"
        title={t('notifications.delete')}
        aria-label={t('notifications.delete')}
        disabled={removeNotification.isPending}
        onClick={() => deleteOne(current)}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    </div>
  ) : null;
  const context = current ? (
    <>
      <SelectedContext notification={current} task={task} id={detailId(current.id)} />
      {agendaDate && readableTask && (
        <div className="px-3 pb-3">
          <Button
            variant="outline"
            size="sm"
            onClick={() => dispatch({ type: 'show', date: agendaDate, taskId: readableTask.id })}
          >
            {t('agenda.showInAgenda', {
              date: formatIsoDate(agendaDate, i18n.language, { dateStyle: 'medium' }),
            })}
          </Button>
        </div>
      )}
    </>
  ) : null;

  return (
    <section className="flex flex-col gap-6">
      <PageHeader area="dashboard" title={t('title')} />
      <NewTaskBar
        onCreated={(created) =>
          void navigate(`/projects/${created.projectId}?tab=tasks&task=${created.id}`)
        }
      />
      <section aria-labelledby="dashboard-notifications" className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <h2 id="dashboard-notifications" className="text-base font-semibold">
              {!listVisible && unreadTotal > 0
                ? t('notifications.titleUnread', { count: unreadTotal })
                : t('notifications.title')}
            </h2>
            <Switch
              id="dashboard-notifications-shown"
              aria-label={t('notifications.show')}
              checked={shown}
              onCheckedChange={(checked) => {
                setShown(checked);
                writeNotificationsShown(checked);
              }}
            />
          </div>
          {listVisible && unreadTotal > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={markAll.isPending}
              onClick={() =>
                markAll.mutate(undefined, {
                  onSuccess: () =>
                    addRead([...rows.map((n) => n.id), ...(current ? [current.id] : [])]),
                })
              }
            >
              {t('notifications:markAllRead')}
            </Button>
          )}
        </div>
        {listVisible && (
          <>
            {list.isPending && <p>{t('notifications.loading')}</p>}
            <ApiErrorMessage
              error={list.error ?? markRead.error ?? markAll.error ?? removeNotification.error}
            />
            {unreadTotal > 0 && (
              <p className="text-xs text-muted-foreground">
                {t('notifications:title', { count: unreadTotal })}
              </p>
            )}
            {list.data && !list.error && rows.length === 0 && !standalone && !lookup.error && (
              <p className="text-sm text-muted-foreground">{t('notifications.empty')}</p>
            )}
            {(rows.length > 0 || standalone) && (
              // The page scrolls at every width: a scrolling list would trap the inline detail.
              <ul className="flex flex-col divide-y rounded-md border">
                {rows.map((n) => (
                  <NotificationListItem
                    key={n.id}
                    notification={n}
                    selected={n.id === current?.id}
                    read={isRead(n)}
                    markReadPending={markRead.isPending}
                    onSelect={selectNotification}
                    onMarkRead={markOneRead}
                    onOpenTask={setEditId}
                    actions={actions}
                  >
                    {context}
                  </NotificationListItem>
                ))}
                {standalone && (
                  <>
                    <li className="bg-muted/50 px-3 py-1 text-xs text-muted-foreground">
                      {t('notifications:resolved')}
                    </li>
                    <NotificationListItem
                      notification={standalone}
                      selected
                      read={isRead(standalone)}
                      markReadPending={markRead.isPending}
                      onSelect={selectNotification}
                      onMarkRead={markOneRead}
                      onOpenTask={setEditId}
                      actions={actions}
                    >
                      {context}
                    </NotificationListItem>
                  </>
                )}
              </ul>
            )}
            {activeId && lookupMissing && (
              <p role="status" className="text-sm text-muted-foreground">
                {t('notifications:deepLink.missing')}
              </p>
            )}
            {activeId && lookup.error && !lookupMissing && (
              <div className="flex flex-col items-start gap-2">
                <ApiErrorMessage error={lookup.error} />
                <Button variant="outline" size="sm" onClick={() => void lookup.refetch()}>
                  {t('common:retry')}
                </Button>
              </div>
            )}
          </>
        )}
      </section>
      <ScheduleHeader
        weekStart={selection.weekStart}
        selectedDay={selection.day}
        today={today}
        agenda={agenda}
        limit={TASK_LIST_LIMIT}
        announcement={announcement}
        onNavigate={navigateWeek}
        onDay={selectDay}
        onGoto={gotoDay}
        items={tasks.data && !tasks.error ? tasks.data.items : null}
      />
      <AgendaGroups
        agenda={agenda}
        isPending={tasks.isPending}
        error={tasks.error}
        selectedDay={selection.day}
        today={today}
        selectedTaskId={selection.taskId}
        scroll={scroll}
        onOpenTask={setEditId}
        onReorder={(id, beforeId) => rank.mutate({ id, beforeId })}
        reorderError={rank.error}
      />
      <TaskSheet
        id={editId}
        highlightNoteId={editNoteId}
        onOpenTask={setEditId}
        close={() => setEditId(null)}
      />
    </section>
  );
}
