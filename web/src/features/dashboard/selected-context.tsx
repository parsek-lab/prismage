import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Notification } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { MentionMarkdown } from '@/features/mentions/mention-markdown';
import { useNote } from '@/features/notes/use-notes';
import { useTask } from '@/features/tasks/use-tasks';

type TaskQuery = ReturnType<typeof useTask>;

function ContextRegion({ id, children }: { id: string; children: ReactNode }) {
  const { t } = useTranslation('dashboard');
  // Rendered inside the selected row: the heading names the accessibility region only.
  return (
    <div
      id={id}
      role="region"
      aria-labelledby="dashboard-context"
      className="relative flex flex-col gap-2 border-t p-3"
    >
      <h3 id="dashboard-context" className="sr-only">
        {t('context.title')}
      </h3>
      {children}
    </div>
  );
}

function Markdown({ children }: { children: string }) {
  return (
    <div className="markdown text-sm [overflow-wrap:anywhere]">
      <MentionMarkdown>{children}</MentionMarkdown>
    </div>
  );
}

function NoteBody({ id, notification }: { id: string; notification: Notification }) {
  const { t } = useTranslation('dashboard');
  const note = useNote(notification.projectId, notification.resourceId);
  // A failed refetch keeps cached data: it is never shown stale.
  const body = note.error ? undefined : note.data?.body;
  if (!note.isPending && !note.error && !body) return null;
  return (
    <ContextRegion id={id}>
      {note.isPending && <p className="text-sm">{t('context.loading')}</p>}
      <ApiErrorMessage error={note.error} />
      {body && <Markdown>{body}</Markdown>}
    </ContextRegion>
  );
}

function TaskDescription({ id, task }: { id: string; task: TaskQuery }) {
  const { t } = useTranslation('dashboard');
  const description = task.error ? undefined : task.data?.description;
  if (!task.isPending && !task.error && !description) return null;
  return (
    <ContextRegion id={id}>
      {task.isPending && <p className="text-sm">{t('context.loading')}</p>}
      <ApiErrorMessage error={task.error} />
      {description && <Markdown>{description}</Markdown>}
    </ContextRegion>
  );
}

/**
 * Expanded content of a notification: the note body for a note event, the task description for a
 * task mention. Every other type has none and renders nothing, not even an empty region.
 */
export function SelectedContext({
  notification,
  task,
  id = 'dashboard-context-detail',
}: {
  notification: Notification;
  task: TaskQuery;
  /** Target of the controlling row's `aria-controls`, so the detail is associated. */
  id?: string;
}) {
  if (notification.type === 'note_mentioned' || notification.type === 'task_note_added')
    return <NoteBody key={notification.resourceId} id={id} notification={notification} />;
  if (notification.type === 'task_mentioned') return <TaskDescription id={id} task={task} />;
  return null;
}
