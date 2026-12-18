import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { taskMovePreviewSchema, taskMoveSchema, type Task, type TaskMove } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { api } from '@/lib/api';
import { useInvalidate } from '@/lib/use-invalidate';
import {
  isStalePreviewError,
  useLifecyclePreview,
  useSingleFlight,
} from '@/features/assets/lifecycle';
import { LifecycleInventory } from '@/features/assets/lifecycle-inventory';
import { useProjects } from '@/features/projects/use-projects';
import { byName } from '@/lib/by-name';

type Preview = ReturnType<typeof taskMovePreviewSchema.parse> & { projectId: string };

/**
 * "Move to…" for a task. Choosing a destination previews the assets that move with the task; the
 * move is sent only on Move, with the fingerprint when assets move. A new destination or a new
 * check discards the previous preview at once.
 */
export function TaskMoveDialog({ task, close }: { task: Task; close: () => void }) {
  const { t } = useTranslation(['tasks', 'common']);
  const invalidate = useInvalidate();
  const projects = useProjects({});
  const [destination, setDestination] = useState('');
  const { state, load } = useLifecyclePreview<Preview>();
  const flight = useSingleFlight();
  const move = useMutation({
    mutationFn: (input: TaskMove) =>
      api(`/tasks/${task.id}/move`, {
        method: 'POST',
        body: JSON.stringify(taskMoveSchema.parse(input)),
      }),
    onSuccess: () => {
      invalidate(
        ['tasks'],
        ['notes'],
        ['properties'],
        ['project-assets'],
        ['task-assets'],
        ['assets'],
        ['project'],
        ['projects'],
        ['notifications'],
        ['suggestions'],
      );
      close();
    },
    onSettled: flight.settle,
  });
  const choose = (projectId: string) => {
    if (flight.busy()) return;
    move.reset();
    setDestination(projectId);
    load(async () => ({
      ...taskMovePreviewSchema.parse(
        await api(`/tasks/${task.id}/move-preview?${new URLSearchParams({ projectId })}`),
      ),
      projectId,
    }));
  };
  const pending = move.isPending;
  const unusable = state.status === 'error' || isStalePreviewError(move.error);
  const data = state.status === 'ready' && !unusable ? state.data : null;
  const projectName = (id: string) =>
    projects.data?.items.find((project) => project.id === id)?.name ?? '';
  const submit = () => {
    if (!data || !flight.start()) return;
    move.mutate(
      data.assets.length > 0
        ? { projectId: data.projectId, fingerprint: data.fingerprint }
        : { projectId: data.projectId },
    );
  };
  const dismiss = () => {
    if (!flight.busy()) close();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="break-words">
            {t('common:moveTitle', { name: task.title })}
          </DialogTitle>
          <DialogDescription>{t('common:moveDescription')}</DialogDescription>
        </DialogHeader>
        <Alert>
          <AlertDescription>{t('common:moveTaskWarning')}</AlertDescription>
        </Alert>
        <Select value={destination} onValueChange={choose} disabled={pending}>
          <SelectTrigger aria-label={t('common:moveDestination')}>
            <SelectValue placeholder={t('common:moveDestination')} />
          </SelectTrigger>
          <SelectContent>
            {projects.data?.items
              .filter((project) => project.id !== task.projectId)
              .toSorted(byName)
              .map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
        {state.status === 'loading' && (
          <p className="text-sm text-muted-foreground">{t('movePreviewLoading')}</p>
        )}
        {unusable && <p className="text-sm">{t('movePreviewUnavailable')}</p>}
        {data && data.assets.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('moveNoAssets')}</p>
        )}
        {data && data.assets.length > 0 && (
          <div className="flex min-w-0 flex-col gap-2">
            <Alert>
              <AlertDescription>
                {t('moveAssetsConfirm', { project: projectName(data.projectId) })}
              </AlertDescription>
            </Alert>
            <LifecycleInventory label={t('moveAssetsList')} assets={data.assets} />
          </div>
        )}
        <ApiErrorMessage
          error={projects.error ?? move.error ?? (state.status === 'error' ? state.error : null)}
        />
        {destination && (unusable || move.error) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            disabled={pending}
            onClick={() => choose(destination)}
          >
            {t('common:checkAgain')}
          </Button>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={dismiss}>
            {t('common:cancel')}
          </Button>
          <Button type="button" disabled={!data || pending} onClick={submit}>
            {t('common:moveAction')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
