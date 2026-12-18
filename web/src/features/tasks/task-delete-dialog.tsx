import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { taskDeletionPreviewSchema, type Task, type TaskDelete } from 'shared';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import {
  isStalePreviewError,
  useLifecyclePreview,
  useSingleFlight,
} from '@/features/assets/lifecycle';
import { LifecycleInventory } from '@/features/assets/lifecycle-inventory';
import type { useDeleteTask } from './use-tasks';

/**
 * Task deletion, mounted while open. It previews the task's own assets first: without assets the
 * confirmation sends no body; with assets the user picks Delete or Leave, sent with the previewed
 * fingerprint. Nothing is sent until the user confirms, and a refused inventory needs a new check.
 */
export function TaskDeleteDialog({
  task,
  remove,
  close,
}: {
  task: Task;
  remove: ReturnType<typeof useDeleteTask>;
  close: () => void;
}) {
  const { t } = useTranslation(['tasks', 'common']);
  const { state, load } = useLifecyclePreview<ReturnType<typeof taskDeletionPreviewSchema.parse>>();
  const flight = useSingleFlight();
  const preview = useCallback(
    () =>
      load(async () =>
        taskDeletionPreviewSchema.parse(await api(`/tasks/${task.id}/deletion-preview`)),
      ),
    [load, task.id],
  );
  useEffect(() => preview(), [preview]);

  const pending = remove.isPending;
  const unusable = state.status === 'error' || isStalePreviewError(remove.error);
  const data = state.status === 'ready' && !unusable ? state.data : null;
  const submit = (choice?: TaskDelete) => {
    if (!flight.start()) return;
    remove.mutate(choice ? { id: task.id, choice } : task.id, {
      onSuccess: close,
      onSettled: flight.settle,
    });
  };
  const refresh = () => {
    if (flight.busy()) return;
    remove.reset();
    preview();
  };
  const withAssets = data !== null && data.assets.length > 0;
  const description = unusable
    ? t('deletePreviewUnavailable')
    : !data
      ? t('deletePreviewLoading')
      : withAssets
        ? t('deleteWithAssets', { count: data.assets.length })
        : t('deleteNoAssets');

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !flight.busy()) close();
      }}
      dismissOnOverlayClick
      title={t('confirmDeleteTitle')}
      description={description}
      actionLabel={withAssets ? t('deleteAssetsAction') : t('deleteAction')}
      actionDisabled={!data}
      pending={pending}
      error={remove.error ?? (state.status === 'error' ? state.error : null)}
      onConfirm={() => {
        if (!data) return;
        submit(withAssets ? { assets: 'delete', fingerprint: data.fingerprint } : undefined);
      }}
      secondaryAction={
        withAssets
          ? {
              label: t('leaveAssetsAction'),
              onClick: () => data && submit({ assets: 'leave', fingerprint: data.fingerprint }),
            }
          : undefined
      }
    >
      {data && withAssets && (
        <div className="flex min-w-0 flex-col gap-2 text-sm">
          <LifecycleInventory label={t('deleteAssetsList')} assets={data.assets} />
          <p>{t('deleteAssetsEffect')}</p>
          <p>{t('leaveAssetsEffect')}</p>
        </div>
      )}
      {(unusable || remove.error) && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="justify-self-start"
          disabled={pending}
          onClick={refresh}
        >
          {t('common:checkAgain')}
        </Button>
      )}
    </ConfirmDialog>
  );
}
