import { Link, useNavigate } from 'react-router';
import { AgentBadge } from '@/components/agent-badge';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  TASK_DESCRIPTION_MAX,
  TASK_TITLE_MAX,
  type ItemTeamsInput,
  type Task,
  type TaskRef,
  type TaskStatus,
} from 'shared';
import { Archive, X } from 'lucide-react';
import { ApiErrorMessage } from '@/components/api-error';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { RowActions } from '@/components/row-actions';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { EmptyState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { MentionMarkdown } from '@/features/mentions/mention-markdown';
import { MentionTextarea } from '@/features/mentions/mention-textarea';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TagInput } from '@/features/properties/tag-input';
import { useSuggestions } from '@/features/properties/use-properties';
import { useProject } from '@/features/projects/use-projects';
import { NotesTab } from '@/features/notes/notes-tab';
import { ItemTeamAccess } from '@/features/teams/team-access-control';
import { useItemTeamsDraft } from '@/features/teams/use-teams';
import { useMe } from '@/features/auth/use-me';
import { AssigneeSelect, TaskStatusSelect } from './task-selects';
import { TaskParentPicker, TaskSubtasks } from './task-parent';
import { hoursToMinutes as toMinutes, minutesToHours } from './duration';
import { StartBy } from './task-schedule';
import { useConfirmedTaskUpdate } from './use-confirmed-task-update';
import { TaskSubscribers } from './task-subscribers';
import { AddLinkDialog } from '@/features/assets/asset-dialogs';
import { AssetBrowser } from '@/features/assets/asset-browser';
import { AssetError } from '@/features/assets/asset-error';
import { PasteActions } from '@/features/assets/paste-actions';
import { AssetUpload } from '@/features/assets/upload';
import { useUploadSettings } from '@/features/assets/use-assets';
import { TaskDeleteDialog } from './task-delete-dialog';
import { TaskMoveDialog } from './task-move-dialog';
import { useAssigneeDirectory, useDeleteTask, useTask, useTaskAssets } from './use-tasks';

/**
 * Whether the teams draft would change what is persisted: `undefined` is untouched, `null` inherits.
 * An inherited ACL restored after a selection change must not stay dirty, and an explicit override
 * must not be confused with inheritance even when the effective grants coincide.
 */
function teamAccessChanged(task: Task, input: ItemTeamsInput | undefined): boolean {
  if (input === undefined) return false;
  // Inheriting differs only from an explicit override: the effective grants are not the value.
  if (input === null) return task.teamOverride;
  if (!task.teamOverride) return true;
  // Explicit grants: compare by team and level, ignoring the order of the draft.
  if (input.length !== task.teams.length) return true;
  const saved = new Map(task.teams.map((grant) => [grant.teamId, grant.level]));
  return input.some((grant) => saved.get(grant.teamId) !== grant.level);
}

/** Edits `task`; without it, collects a new task in `projectId` that exists only once saved. */
function TaskForm({
  task,
  projectId,
  initialTitle = '',
  initialAssigneeId = null,
  initialParent = null,
  close,
  onCreated,
  onCancel,
  onAddSubtask,
  onOpenTask,
  onDirtyChange,
  onConfirmationChange,
  children,
  assets,
  notes,
  counts,
  openNotes,
}: {
  task?: Task;
  projectId: string;
  initialTitle?: string;
  initialAssigneeId?: string | null;
  /** Create mode: the parent the new task belongs to. */
  initialParent?: TaskRef | null;
  close: () => void;
  onCreated?: (task: Task) => void;
  /** Replaces the footer Cancel (which closes the sheet) when set. */
  onCancel?: () => void;
  /** Edit mode: receives the saved task once any pending changes are stored. */
  onAddSubtask?: (parent: Task) => void;
  onOpenTask?: (id: string) => void;
  /** Reports whether the form holds edits that closing would discard; create mode is never dirty. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Receives the cancel of the save confirmation while one is open, and `null` otherwise. */
  onConfirmationChange?: (cancel: (() => void) | null) => void;
  /** Main tab extras rendered after the form (subtasks, subscribers). */
  children?: ReactNode;
  /** Content of the Assets tab; omitted in create mode. */
  assets?: ReactNode;
  /** Content of the Notes tab; omitted in create mode. */
  notes?: ReactNode;
  /** Task DTO totals; a missing value is shown without a count. */
  counts?: { notes?: number; assets?: number };
  /** Starts on the Notes tab. */
  openNotes?: boolean;
}) {
  const { t } = useTranslation(['tasks', 'common']);
  const directory = useAssigneeDirectory(projectId);
  const update = useConfirmedTaskUpdate(projectId);
  const [title, setTitle] = useState(task?.title ?? initialTitle);
  const [description, setDescription] = useState(task?.description ?? '');
  // A loaded task without a description has nothing to preview, so it starts with its editor open
  // and without a toggle: the empty preview would only add a step before typing.
  const hasSavedDescription = (task?.description ?? '').trim() !== '';
  const [editingDescription, setEditingDescription] = useState(!task || !hasSavedDescription);
  const [status, setStatus] = useState<TaskStatus>(task?.status ?? 'todo');
  const [assigneeId, setAssigneeId] = useState(
    task ? (task.assignee?.id ?? null) : initialAssigneeId,
  );
  const [dueDate, setDueDate] = useState(task?.dueDate ?? '');
  const initialDuration = minutesToHours(task?.durationMinutes ?? null);
  const [duration, setDuration] = useState(initialDuration);
  const [tags, setTags] = useState(task?.tags ?? []);
  const initialParentId = task ? (task.parent?.id ?? null) : (initialParent?.id ?? null);
  const [parentId, setParentId] = useState(initialParentId);
  const [tagDraft, setTagDraft] = useState('');
  const tagSuggestions = useSuggestions('tags', tagDraft, {
    projectId: task?.projectId ?? projectId,
  });
  const teams = useItemTeamsDraft(projectId, task);
  const [tab, setTab] = useState(openNotes ? 'notes' : 'main');
  // The count appears only once it is known, so a pending list never reads as zero.
  const tabLabel = (value: 'assets' | 'notes', count?: number) =>
    count === undefined ? t(`tabs.${value}`) : t(`tabs.${value}WithCount`, { count });
  const canWrite = task?.canWrite ?? true;
  // Archived: read-only until restored, so the status select is the only control left (with write).
  const archived = task?.status === 'archived';
  const canEdit = canWrite && !archived;
  const disabled = !canWrite || update.isPending;
  const locked = disabled || archived;
  const showDescriptionToggle = !!task && hasSavedDescription;
  // Read-only and archived tasks keep the preview placeholder; an editable empty task shows only
  // the editor until the draft has content.
  const showDescriptionPreview =
    description.trim() !== '' || (!!task && (!canEdit || hasSavedDescription));
  const dirty =
    !!task &&
    (title !== task.title ||
      description !== (task.description ?? '') ||
      status !== task.status ||
      assigneeId !== (task.assignee?.id ?? null) ||
      dueDate !== (task.dueDate ?? '') ||
      duration !== initialDuration ||
      JSON.stringify(tags) !== JSON.stringify(task.tags) ||
      parentId !== initialParentId ||
      teamAccessChanged(task, teams.input));
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // An existing task has nothing to save without an edit; a create-mode draft always has one.
  const nothingToSave = !!task && !dirty;
  const { confirming, cancel } = update;
  useEffect(() => {
    if (!onConfirmationChange) return;
    const active = confirming ? cancel : null;
    if (!active) return;
    // Escape and outside clicks close the open confirmation, never the sheet behind it.
    onConfirmationChange(active);
    // Also on unmount: a form closed by a successful answer must not keep the sheet open.
    return () => onConfirmationChange(null);
  }, [confirming, cancel, onConfirmationChange]);
  // `parentId` is sent only when changed, so a parent the user cannot read stays intact.
  const save = (onSuccess: (saved: Task) => void) => {
    // Escape, Enter and any direct submit must not issue an update that changes nothing.
    if (nothingToSave) return;
    if (!task) {
      // Teams are not part of the create payload: the project defaults apply until the task is edited.
      update.create(
        {
          title,
          ...(description && { description }),
          status,
          assigneeId,
          ...(dueDate && { dueDate }),
          ...(duration && { durationMinutes: toMinutes(duration) }),
          tags,
          ...(parentId && { parentId }),
        },
        { onSuccess },
      );
      return;
    }
    // A restore sends the status only: the server refuses any other key on an archived task.
    if (archived) {
      update.mutate({ id: task.id, status }, { onSuccess });
      return;
    }
    update.mutate(
      {
        id: task.id,
        title,
        description: description || null,
        status,
        assigneeId,
        dueDate: dueDate || null,
        // Sent only when edited, so a rounded display never rewrites the stored minutes.
        ...(duration !== initialDuration && {
          durationMinutes: duration ? toMinutes(duration) : null,
        }),
        tags,
        teams: teams.input,
        ...(parentId !== initialParentId && { parentId }),
      },
      { onSuccess, previousStatus: task.status },
    );
  };
  return (
    // Both panels stay mounted (only hidden): the draft, the footer Save target and uploads survive tab switches.
    <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0">
      {task && (
        <TabsList
          variant="line"
          className="mx-4 mt-1 w-fit justify-start gap-0 p-0 group-data-horizontal/tabs:h-auto"
        >
          <TabsTrigger value="main" className="border-0 border-b-2 px-3 py-1.5 text-base">
            {t('tabs.main')}
          </TabsTrigger>
          <TabsTrigger value="assets" className="border-0 border-b-2 px-3 py-1.5 text-base">
            {tabLabel('assets', counts?.assets)}
          </TabsTrigger>
          <TabsTrigger value="notes" className="border-0 border-b-2 px-3 py-1.5 text-base">
            {tabLabel('notes', counts?.notes)}
          </TabsTrigger>
        </TabsList>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
        <TabsContent
          value="main"
          forceMount
          hidden={tab !== 'main'}
          className="flex flex-col gap-8"
        >
          <form
            id="task-form"
            onSubmit={(event) => {
              event.preventDefault();
              save(task ? () => close() : (created) => onCreated?.(created));
            }}
          >
            <FieldGroup>
              {archived && (
                <Alert role="status">
                  <Archive aria-hidden="true" />
                  <AlertDescription>{t('archivedNotice')}</AlertDescription>
                </Alert>
              )}
              <Field>
                <FieldLabel htmlFor="task-title">{t('fields.title')}</FieldLabel>
                <Input
                  id="task-title"
                  value={title}
                  // A new task starts at its title; an existing one keeps the sheet's default focus.
                  autoFocus={!task}
                  required
                  maxLength={TASK_TITLE_MAX}
                  disabled={locked}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </Field>
              <Field>
                {editingDescription && canEdit ? (
                  <FieldLabel htmlFor="task-description">{t('fields.description')}</FieldLabel>
                ) : (
                  <FieldTitle>{t('fields.description')}</FieldTitle>
                )}
                {showDescriptionToggle && canEdit && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={locked}
                    aria-expanded={editingDescription}
                    aria-controls="task-description-editor"
                    onClick={() => setEditingDescription((editing) => !editing)}
                  >
                    {t(editingDescription ? 'hideDescriptionEditor' : 'editDescription')}
                  </Button>
                )}
                <div id="task-description-editor" hidden={!editingDescription || !canEdit}>
                  {editingDescription && canEdit && (
                    <MentionTextarea
                      id="task-description"
                      value={description}
                      maxLength={TASK_DESCRIPTION_MAX}
                      disabled={locked}
                      autoFocus={!!task}
                      onValueChange={setDescription}
                    />
                  )}
                </div>
                {showDescriptionPreview && (
                  <div
                    role="region"
                    aria-label={t('descriptionPreview')}
                    tabIndex={0}
                    className="md-preview text-sm"
                  >
                    {description ? (
                      <MentionMarkdown>{description}</MentionMarkdown>
                    ) : (
                      <p>{t('emptyDescription')}</p>
                    )}
                  </div>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="task-status">{t('fields.status')}</FieldLabel>
                <TaskStatusSelect
                  value={status}
                  disabled={disabled}
                  onChange={setStatus}
                  trigger={{ id: 'task-status', className: 'w-full' }}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="task-assignee">{t('fields.assignee')}</FieldLabel>
                <AssigneeSelect
                  value={assigneeId}
                  users={directory.data?.items}
                  disabled={locked || directory.isPending || directory.isError}
                  onChange={setAssigneeId}
                  trigger={{ id: 'task-assignee', className: 'w-full' }}
                />
                <ApiErrorMessage error={directory.error} />
              </Field>
              <Field>
                <FieldLabel htmlFor="task-due-date">{t('dueDate')}</FieldLabel>
                <Input
                  id="task-due-date"
                  type="date"
                  value={dueDate}
                  disabled={locked}
                  onChange={(event) => setDueDate(event.target.value)}
                />
                {task && <StartBy task={task} />}
              </Field>
              <Field>
                <FieldLabel htmlFor="task-duration">{t('fields.duration')}</FieldLabel>
                <Input
                  id="task-duration"
                  type="number"
                  min="0"
                  step="any"
                  value={duration}
                  disabled={locked}
                  onChange={(event) => setDuration(event.target.value)}
                />
              </Field>
              {canEdit && (
                <TagInput
                  id="task-tag"
                  tags={tags}
                  onTagsChange={setTags}
                  draft={tagDraft}
                  onDraftChange={setTagDraft}
                  suggestions={tagSuggestions.data?.items}
                />
              )}
              <Field>
                <TaskParentPicker
                  id="task-parent"
                  taskId={task?.id}
                  projectId={task?.projectId ?? projectId}
                  current={task ? task.parent : initialParent}
                  value={parentId}
                  onChange={setParentId}
                  onOpenTask={onOpenTask}
                  disabled={disabled}
                  canEdit={canEdit}
                />
              </Field>
              {task && canEdit && <ItemTeamAccess draft={teams} disabled={update.isPending} />}
            </FieldGroup>
          </form>
          {children}
        </TabsContent>
        {task && (
          <TabsContent value="assets" forceMount hidden={tab !== 'assets'}>
            {assets}
          </TabsContent>
        )}
        {task && (
          <TabsContent value="notes" forceMount hidden={tab !== 'notes'}>
            {notes}
          </TabsContent>
        )}
      </div>
      {update.dialog}
      <div className="flex flex-col gap-2 border-t bg-background p-4">
        {/* Outside the panels so a failed save is visible from either tab. */}
        <ApiErrorMessage error={update.error} />
        <div className="flex justify-end gap-2">
          {task && onAddSubtask && !archived && (
            <Button
              type="button"
              variant="outline"
              className="mr-auto"
              disabled={update.isPending || (dirty && !title.trim())}
              onClick={() => (dirty ? save(onAddSubtask) : onAddSubtask(task))}
            >
              {t('addSubtask')}
            </Button>
          )}
          {onCancel ? (
            <Button type="button" variant="outline" onClick={onCancel}>
              {t('common:cancel')}
            </Button>
          ) : (
            <SheetClose asChild>
              <Button type="button" variant="outline">
                {t('common:cancel')}
              </Button>
            </SheetClose>
          )}
          {canWrite && (
            <Button
              type="submit"
              form="task-form"
              disabled={update.isPending || !title.trim() || nothingToSave}
            >
              {t(task ? 'saveChanges' : 'createTask')}
            </Button>
          )}
        </div>
      </div>
    </Tabs>
  );
}

/** Task-owned assets: the project Assets presentation without the Task column or task unlink. */
function TaskAssets({ task, projectCanWrite }: { task: Task; projectCanWrite: boolean }) {
  const { t } = useTranslation('assets');
  const list = useTaskAssets(task.id);
  const settings = useUploadSettings();
  const rest = (
    <>
      {list.isPending && <LoadingState shape="table" />}
      <ApiErrorMessage error={list.error} />
      {list.data && (
        <AssetBrowser
          rows={list.data.items}
          projectId={task.projectId}
          canWrite={projectCanWrite}
          context="task"
        />
      )}
    </>
  );
  return (
    <section className="flex flex-col gap-4" aria-label={t('title')}>
      {projectCanWrite ? (
        <AssetUpload
          projectId={task.projectId}
          settings={settings.data}
          taskId={task.id}
          actions={
            <>
              {settings.data && (
                <PasteActions
                  projectId={task.projectId}
                  settings={settings.data}
                  taskId={task.id}
                />
              )}
              <AddLinkDialog projectId={task.projectId} taskId={task.id} />
            </>
          }
        >
          <AssetError error={settings.error} />
          {rest}
        </AssetUpload>
      ) : (
        rest
      )}
    </section>
  );
}

/** Item override/creator rights do not grant project-level asset or note creation. */
function AuthorizedTaskForm({
  task,
  close,
  onAddSubtask,
  onOpenTask,
  onDirtyChange,
  onConfirmationChange,
  highlightNoteId,
}: {
  task: Task;
  close: () => void;
  highlightNoteId?: string;
  onAddSubtask: (parent: Task) => void;
  onOpenTask?: (id: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onConfirmationChange?: (cancel: (() => void) | null) => void;
}) {
  const project = useProject(task.projectId);
  // An archived task's notes and files are read-only too, whatever the project level.
  const projectCanWrite = project.data?.myLevel === 'write' && task.status !== 'archived';
  // The task counters are the searchable totals; the panels below list at most one page of rows.
  const counts = { notes: task.noteCount, assets: task.assetCount };
  return (
    <TaskForm
      key={task.id}
      task={task}
      projectId={task.projectId}
      close={close}
      onAddSubtask={projectCanWrite ? onAddSubtask : undefined}
      onOpenTask={onOpenTask}
      onDirtyChange={onDirtyChange}
      onConfirmationChange={onConfirmationChange}
      assets={<TaskAssets task={task} projectCanWrite={projectCanWrite} />}
      notes={
        <NotesTab
          projectId={task.projectId}
          taskId={task.id}
          canWrite={projectCanWrite}
          highlightNoteId={highlightNoteId}
        />
      }
      counts={counts}
      openNotes={!!highlightNoteId}
    >
      <ApiErrorMessage error={project.error} />
      <TaskSubtasks task={task} onOpenTask={onOpenTask} />
      <TaskSubscribers task={task} />
    </TaskForm>
  );
}

type TaskSheetProps = {
  id: string | null;
  close: () => void;
  draft?: { projectId: string; title: string; assigneeId: string | null } | null;
  onCreated?: (task: Task) => void;
  onOpenTask?: (id: string) => void;
  /** Opens the Notes tab with this note scrolled into view and marked. */
  highlightNoteId?: string;
};

/** `draft` opens an unsaved new task; navigation discards the previous task's local state. */
export function TaskSheet(props: TaskSheetProps) {
  return <TaskSheetContent key={props.id ?? 'draft'} {...props} />;
}

function TaskSheetContent({
  id,
  close,
  draft,
  onCreated,
  onOpenTask,
  highlightNoteId,
}: TaskSheetProps) {
  const { t } = useTranslation('tasks');
  const query = useTask(id);
  const me = useMe();
  // Bound to the task it was opened from, so a task switch or close drops it.
  const [subtaskDraft, setSubtaskDraft] = useState<{ forId: string; parent: Task } | null>(null);
  const subtask = subtaskDraft && subtaskDraft.forId === id ? subtaskDraft.parent : null;
  // Set by the edit form; a draft is discarded without asking.
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // Destination of a project-link click held back by the same unsaved-changes confirmation.
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const navigate = useNavigate();
  // Set by the open form while its save confirmation is open: the sheet then stays open.
  const cancelConfirmation = useRef<(() => void) | null>(null);
  const onConfirmationChange = useCallback((cancel: (() => void) | null) => {
    cancelConfirmation.current = cancel;
  }, []);
  // Move and delete open from the header menu, over the form.
  const [lifecycle, setLifecycle] = useState<'move' | 'delete' | null>(null);
  const remove = useDeleteTask();
  const closeSheet = () => {
    setSubtaskDraft(null);
    setConfirmDiscard(false);
    setLeaveTo(null);
    setDirty(false);
    close();
  };
  // Overlay click, Escape and both close buttons land here: unsaved edits need a confirmation.
  const requestClose = () => {
    if (cancelConfirmation.current) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    closeSheet();
  };
  // Resolve independently: a URL-linked task may be filtered out, capped, or in another project.
  const task = query.data;
  // Escape and outside clicks close the open move or delete dialog, never the sheet behind it.
  useEffect(() => {
    if (!lifecycle) return;
    onConfirmationChange(() => setLifecycle(null));
    return () => onConfirmationChange(null);
  }, [lifecycle, onConfirmationChange]);
  // A deleted task has nothing left to show: the whole sheet closes.
  // The parent drops the id, which remounts this content and resets its state.
  const deleted = remove.isSuccess;
  useEffect(() => {
    if (deleted) close();
  }, [deleted, close]);
  return (
    <Sheet
      open={!!id || !!draft}
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <SheetContent
        className="data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          // Radix can route an Escape pressed in the form's confirmation to this layer first
          // (observed in Chromium): close only that confirmation, never the sheet and its draft.
          const cancel = cancelConfirmation.current;
          if (!cancel) return;
          event.preventDefault();
          cancel();
        }}
        onInteractOutside={(event) => {
          if (cancelConfirmation.current) event.preventDefault();
        }}
      >
        <SheetHeader className="flex-row items-center gap-2 border-b py-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-baseline gap-3">
              <SheetTitle className="min-w-0 flex-1 break-words">
                {draft ? t('newTask') : subtask ? t('newSubtask') : (task?.title ?? t('detail'))}
              </SheetTitle>
              {task && !draft && !subtask && (
                <Link
                  to={`/projects/${task.projectId}`}
                  title={task.projectName}
                  onClick={(event) => {
                    // Unsaved edits are only discarded after a confirmation; otherwise follow the link.
                    if (!dirty) return;
                    event.preventDefault();
                    setLeaveTo(`/projects/${task.projectId}`);
                  }}
                  className="max-w-2/5 shrink-0 truncate text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  {task.projectName}
                </Link>
              )}
            </div>
            <SheetDescription className="min-w-0">
              {draft || subtask ? (
                t('draftDescription')
              ) : task ? (
                <>
                  {t('createdBy', { name: task.createdBy.name ?? task.createdBy.email })}{' '}
                  <AgentBadge user={task.createdBy} />
                </>
              ) : (
                t('detail')
              )}
            </SheetDescription>
          </div>
          {/* Close on top, the task menu right under it. */}
          <div className="flex shrink-0 flex-col items-center">
            <SheetClose asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t('close')} title={t('close')}>
                <X />
              </Button>
            </SheetClose>
            {/* Loaded task only: drafts, loading, errors and unauthorized tasks have no actions. */}
            {task && !query.isPending && !query.error && !draft && !subtask && (
              <RowActions
                name={task.title}
                id={task.id}
                linkPath={`/projects/${task.projectId}?tab=tasks&task=${task.id}`}
                vertical
              >
                {task.canWrite && task.status !== 'archived' && (
                  <>
                    <DropdownMenuItem onSelect={() => setLifecycle('move')}>
                      {t('common:moveTo')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => {
                        remove.reset();
                        setLifecycle('delete');
                      }}
                    >
                      {t('deleteTask')}
                    </DropdownMenuItem>
                  </>
                )}
              </RowActions>
            )}
          </div>
        </SheetHeader>
        {draft ? (
          <TaskForm
            projectId={draft.projectId}
            initialTitle={draft.title}
            initialAssigneeId={draft.assigneeId}
            close={close}
            onCreated={onCreated}
            onConfirmationChange={onConfirmationChange}
          />
        ) : subtask ? (
          // Only one form at a time: both use id="task-form".
          <TaskForm
            key={`draft-${subtask.id}`}
            projectId={subtask.projectId}
            initialParent={{
              id: subtask.id,
              title: subtask.title,
              projectName: subtask.projectName,
            }}
            initialAssigneeId={me.data?.id ?? null}
            close={closeSheet}
            onCancel={() => setSubtaskDraft(null)}
            onCreated={() => setSubtaskDraft(null)}
            onConfirmationChange={onConfirmationChange}
          />
        ) : task ? (
          <AuthorizedTaskForm
            task={task}
            close={closeSheet}
            onOpenTask={onOpenTask}
            highlightNoteId={highlightNoteId}
            onDirtyChange={setDirty}
            onConfirmationChange={onConfirmationChange}
            onAddSubtask={(parent) => setSubtaskDraft({ forId: parent.id, parent })}
          />
        ) : (
          <div className="flex flex-col gap-8 p-4">
            <ApiErrorMessage error={query.error} />
            {query.isPending ? (
              <LoadingState />
            ) : (
              !query.error && <EmptyState title={t('notFound')} />
            )}
          </div>
        )}
        {task && lifecycle === 'move' && (
          <TaskMoveDialog task={task} close={() => setLifecycle(null)} />
        )}
        {task && lifecycle === 'delete' && (
          <TaskDeleteDialog task={task} remove={remove} close={() => setLifecycle(null)} />
        )}
        <ConfirmDialog
          open={confirmDiscard || leaveTo !== null}
          onOpenChange={(open) => {
            if (open) return;
            setConfirmDiscard(false);
            setLeaveTo(null);
          }}
          title={t('discardChangesTitle')}
          description={t(leaveTo === null ? 'discardChanges' : 'discardChangesLeave')}
          actionLabel={t('discardChangesAction')}
          onConfirm={() => {
            const to = leaveTo;
            closeSheet();
            if (to) void navigate(to);
          }}
        />
      </SheetContent>
    </Sheet>
  );
}
