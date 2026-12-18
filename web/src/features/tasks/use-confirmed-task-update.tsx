import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type {
  AssigneeAccessError,
  CreateTaskInput,
  Task,
  TaskStatus,
  UpdateTaskInput,
} from 'shared';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { ApiClientError } from '@/lib/api';
import { useInvalidate } from '@/lib/use-invalidate';
import { useCreateTask, useUpdateTask } from './use-tasks';

type Input = UpdateTaskInput & { id: string };
type Options = {
  onSuccess?: (task: Task) => void;
  /** Status the task had before this request: archiving from it offers Undo back to it. */
  previousStatus?: TaskStatus;
};
type Request = { kind: 'create'; input: CreateTaskInput } | { kind: 'update'; input: Input };
type Decision = Pick<UpdateTaskInput, 'assigneeAccess' | 'accessPrecondition'>;

/** Server codes that turn into a confirmation, and the flag Confirm adds to the same request. */
const CONFIRMATIONS = {
  SUBTASKS_OPEN: { flag: 'completeSubtasks', text: 'completeSubtasks' },
  SUBTASKS_ARCHIVE_REQUIRED: { flag: 'archiveSubtasks', text: 'archiveSubtasks' },
} as const;
type Code = keyof typeof CONFIRMATIONS;

/**
 * The only task writer of the web UI. A `SUBTASKS_OPEN` or `SUBTASKS_ARCHIVE_REQUIRED` answer opens
 * a confirmation instead of an error; Confirm repeats the same request with `completeSubtasks` or
 * `archiveSubtasks`. An `ASSIGNEE_READ_ONLY` answer asks whether to make the task editable; Yes or
 * No repeats the captured request with the decision and its token. Cancel sends nothing. The input
 * and its callbacks are kept in state, so they survive the end of the first request, and every send
 * goes through the same handler. Archiving shows a toast whose Undo restores this task only.
 */
export function useConfirmedTaskUpdate(projectId: string) {
  const { t } = useTranslation(['tasks', 'common']);
  const update = useUpdateTask(projectId);
  const create = useCreateTask(projectId);
  const invalidate = useInvalidate();
  const [pending, setPending] = useState<{
    dialog: 'subtasks' | 'access';
    request: Request;
    options?: Options;
  } | null>(null);
  // Both kept after Cancel, so a closing dialog does not swap its text.
  const [code, setCode] = useState<Code>('SUBTASKS_OPEN');
  const [access, setAccess] = useState<AssigneeAccessError>({
    canMakeEditable: true,
    precondition: '',
  });
  const { mutateAsync, reset: resetUpdate } = update;
  const { reset: resetCreate } = create;
  const reset = useCallback(() => {
    resetUpdate();
    resetCreate();
  }, [resetUpdate, resetCreate]);
  const succeeded = (request: Request, task: Task, options?: Options) => {
    setPending(null);
    options?.onSuccess?.(task);
    if (request.kind === 'create') return;
    const sent = request.input;
    const previous = options?.previousStatus;
    if (sent.status !== 'archived' || !previous || previous === 'archived') return;
    toast.success(t(sent.archiveSubtasks ? 'archivedWithSubtasksToast' : 'archivedToast'), {
      action: {
        label: t('undo'),
        // The row that archived is usually gone by now: the promise still settles after unmount.
        onClick: () =>
          void mutateAsync({ id: sent.id, status: previous }).catch((error: unknown) =>
            toast.error(
              t(`common:errors.${error instanceof ApiClientError ? error.code : 'INTERNAL_ERROR'}`),
            ),
          ),
      },
    });
  };
  const failed = (request: Request, error: unknown, options?: Options) => {
    if (!(error instanceof ApiClientError)) return;
    if (error.code in CONFIRMATIONS) {
      reset();
      setCode(error.code as Code);
      setPending({ dialog: 'subtasks', request, options });
    } else if (error.code === 'ASSIGNEE_READ_ONLY' && error.details.assigneeAccess) {
      // Nothing was saved: the same captured request waits for Yes or No.
      reset();
      setAccess(error.details.assigneeAccess);
      setPending({ dialog: 'access', request, options });
    } else if (error.code === 'ACCESS_CHANGED') {
      // The error stays on the mutation, shown by the caller; the user reloads and answers again.
      setPending(null);
      invalidate(['tasks'], ...(request.kind === 'update' ? [['task', request.input.id]] : []));
    }
  };
  // `decision` is sent but never captured: a new question needs a new answer.
  const run = (request: Request, options?: Options, decision?: Decision) => {
    const callbacks = {
      onSuccess: (task: Task) => succeeded(request, task, options),
      onError: (error: unknown) => failed(request, error, options),
    };
    if (request.kind === 'create') {
      update.reset();
      create.mutate({ ...request.input, ...decision }, callbacks);
    } else {
      create.reset();
      update.mutate({ ...request.input, ...decision }, callbacks);
    }
  };
  const answer = (assigneeAccess: 'make-editable' | 'read-only') => {
    if (pending)
      run(pending.request, pending.options, {
        assigneeAccess,
        accessPrecondition: access.precondition,
      });
  };
  // Stable, so a form can hand it to its sheet while a confirmation is open.
  const close = useCallback(() => {
    setPending(null);
    reset();
  }, [reset]);
  const isPending = update.isPending || create.isPending;
  // A dialog that just closed keeps Radix's Escape listener for its exit animation until the next
  // one registers (observed in Chromium from "Complete all" to the access question): an Escape it
  // receives while the other dialog is the open one dismisses that one, as its own Escape would.
  const escapeFrom = (dialog: 'subtasks' | 'access') => (event: KeyboardEvent) => {
    if (!pending || pending.dialog === dialog) return;
    event.preventDefault();
    if (!isPending) close();
  };
  const error = update.error ?? create.error;
  const confirmation = CONFIRMATIONS[code];
  return {
    mutate: (input: Input, options?: Options) => run({ kind: 'update', input }, options),
    create: (input: CreateTaskInput, options?: Pick<Options, 'onSuccess'>) =>
      run({ kind: 'create', input }, options),
    isPending,
    /** A confirmation is open; `cancel` closes it like its Cancel button, sending nothing. */
    confirming: pending !== null,
    cancel: close,
    // While a dialog is open it owns the error (e.g. SUBTASKS_FORBIDDEN after Confirm).
    error: pending ? undefined : error,
    dialog: (
      <>
        <ConfirmDialog
          open={pending?.dialog === 'subtasks'}
          onOpenChange={close}
          onEscapeKeyDown={escapeFrom('subtasks')}
          title={t(`${confirmation.text}Title`)}
          description={t(confirmation.text)}
          actionLabel={t(`${confirmation.text}Action`)}
          pending={isPending}
          error={error}
          onConfirm={() => {
            if (pending?.request.kind !== 'update') return;
            const input = { ...pending.request.input, [confirmation.flag]: true };
            run({ kind: 'update', input }, pending.options);
          }}
        />
        <ConfirmDialog
          open={pending?.dialog === 'access'}
          onOpenChange={close}
          onEscapeKeyDown={escapeFrom('access')}
          variant="default"
          title={t('assigneeReadOnly.title')}
          description={t('assigneeReadOnly.description')}
          actionLabel={t('assigneeReadOnly.yes')}
          actionDisabled={!access.canMakeEditable}
          secondaryAction={{ label: t('assigneeReadOnly.no'), onClick: () => answer('read-only') }}
          pending={isPending}
          error={error}
          onConfirm={() => answer('make-editable')}
        >
          {access.reason && (
            <p className="text-sm text-muted-foreground">
              {t(
                access.reason === 'NO_ASSOCIATED_TEAMS'
                  ? 'assigneeReadOnly.noAssociatedTeams'
                  : 'assigneeReadOnly.notInTeams',
              )}
            </p>
          )}
        </ConfirmDialog>
      </>
    ),
  };
}
