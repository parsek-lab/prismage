import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  projectDeletionPreviewSchema,
  type LifecycleAsset,
  type ProjectDelete,
  type ProjectDetail,
} from 'shared';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { api } from '@/lib/api';
import {
  isStalePreviewError,
  useLifecyclePreview,
  type useSingleFlight,
} from '@/features/assets/lifecycle';
import { LifecycleInventory } from '@/features/assets/lifecycle-inventory';
import { useProjects, useProjectsById } from './use-projects';
import { byName } from '@/lib/by-name';

/**
 * Projects the user can write, except the one being deleted (the server checks again). The
 * source's own detail query is never observed here, so its removal after deletion is final.
 */
function useWritableDestinations(sourceId: string) {
  const projects = useProjects({});
  const others = projects.data?.items.filter((project) => project.id !== sourceId) ?? [];
  const details = useProjectsById(others.map((project) => project.id));
  return {
    loading: projects.isPending || details.some((detail) => detail.isPending),
    error: projects.error,
    items: others.filter((_, index) => details[index]?.data?.myLevel === 'write'),
  };
}

function AssetGroup({
  title,
  selectAllLabel,
  deselectAllLabel,
  assets,
  selected,
  onChange,
  disabled,
}: {
  title: string;
  selectAllLabel: string;
  deselectAllLabel: string;
  assets: LifecycleAsset[];
  selected: ReadonlySet<string>;
  onChange: (next: ReadonlySet<string>) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation('projects');
  const ids = assets.map((asset) => asset.id);
  const set = (id: string, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    onChange(next);
  };
  return (
    <div role="group" aria-label={title} className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <p className="font-medium">{title}</p>
        <div className="flex gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={selectAllLabel}
            disabled={disabled}
            onClick={() => onChange(new Set([...selected, ...ids]))}
          >
            {t('selectAll')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={deselectAllLabel}
            disabled={disabled}
            onClick={() => onChange(new Set([...selected].filter((id) => !ids.includes(id))))}
          >
            {t('deselectAll')}
          </Button>
        </div>
      </div>
      <ul className="max-h-40 min-w-0 overflow-y-auto rounded-md border p-2">
        {assets.map((asset) => (
          <li key={asset.id}>
            <Label className="flex min-w-0 items-start gap-2 py-0.5 font-normal">
              <Checkbox
                checked={selected.has(asset.id)}
                disabled={disabled}
                onCheckedChange={(checked) => set(asset.id, checked === true)}
              />
              <span className="min-w-0 whitespace-normal break-all" title={asset.name}>
                {asset.name}
              </span>
            </Label>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Destination({
  sourceId,
  value,
  onChange,
  disabled,
}: {
  sourceId: string;
  value: string;
  onChange: (id: string, name: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation('projects');
  const destinations = useWritableDestinations(sourceId);
  return (
    <>
      <Select
        value={value}
        disabled={disabled || destinations.loading}
        onValueChange={(id) =>
          onChange(id, destinations.items.find((project) => project.id === id)?.name ?? '')
        }
      >
        <SelectTrigger aria-label={t('reassignDestination')}>
          <SelectValue placeholder={t('reassignDestination')} />
        </SelectTrigger>
        <SelectContent>
          {destinations.items.toSorted(byName).map((project) => (
            <SelectItem key={project.id} value={project.id}>
              {project.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!destinations.loading && !destinations.error && destinations.items.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('noWritableDestination')}</p>
      )}
    </>
  );
}

/**
 * Project deletion, mounted while open. It previews the project's assets first: without assets
 * the confirmation sends no body; otherwise the user deletes them too, or reassigns the checked
 * ones (free assets checked, task-linked unchecked by default) and deletes the rest. Nothing is
 * sent until the user confirms, and a refused inventory needs a new check.
 */
export function ProjectDeleteDialog({
  project,
  pending,
  error,
  flight,
  onConfirm,
  onReset,
  close,
}: {
  project: ProjectDetail;
  pending: boolean;
  error: unknown;
  flight: ReturnType<typeof useSingleFlight>;
  onConfirm: (choice?: ProjectDelete) => void;
  /** Clears the previous refusal before a new check. */
  onReset: () => void;
  close: () => void;
}) {
  const { t } = useTranslation(['projects', 'common']);
  const { state, load } =
    useLifecyclePreview<ReturnType<typeof projectDeletionPreviewSchema.parse>>();
  const [reassigning, setReassigning] = useState(false);
  const [destination, setDestination] = useState({ id: '', name: '' });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const preview = useCallback(
    () =>
      load(async () =>
        projectDeletionPreviewSchema.parse(await api(`/projects/${project.id}/deletion-preview`)),
      ),
    [load, project.id],
  );
  useEffect(() => preview(), [preview]);

  const unusable = state.status === 'error' || isStalePreviewError(error);
  const data = state.status === 'ready' && !unusable ? state.data : null;
  const inventory = data ? [...data.freeAssets, ...data.taskLinkedAssets] : [];
  const withAssets = inventory.length > 0;
  const view = !withAssets ? 'plain' : reassigning ? 'reassign' : 'choose';
  // Only previewed ids can be sent, in inventory order.
  const transferAssetIds = inventory
    .filter((asset) => selected.has(asset.id))
    .map((asset) => asset.id);
  const refresh = () => {
    if (flight.busy()) return;
    onReset();
    setReassigning(false);
    setSelected(new Set());
    preview();
  };
  const description = unusable
    ? t('deletePreviewUnavailable')
    : !data
      ? t('deletePreviewLoading')
      : view === 'plain'
        ? t('deleteNoAssets')
        : view === 'choose'
          ? t('deleteWithAssets', { count: inventory.length })
          : t('reassignDescription');

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !flight.busy()) close();
      }}
      dismissOnOverlayClick
      title={t('deleteProjectTitle', { name: project.name })}
      description={description}
      actionLabel={
        view === 'choose'
          ? t('deleteAssetsAction')
          : view === 'reassign'
            ? t('reassignAction')
            : t('deleteProject')
      }
      actionDisabled={!data || (view === 'reassign' && !destination.id)}
      pending={pending}
      error={error ?? (state.status === 'error' ? state.error : null)}
      onConfirm={() => {
        if (!data) return;
        if (view === 'plain') onConfirm();
        else if (view === 'choose') onConfirm({ assets: 'delete', fingerprint: data.fingerprint });
        else if (destination.id)
          onConfirm({
            assets: 'reassign',
            fingerprint: data.fingerprint,
            projectId: destination.id,
            transferAssetIds,
          });
      }}
      secondaryAction={
        view === 'choose'
          ? {
              label: t('reassignAssetsAction'),
              onClick: () => {
                if (!data || flight.busy()) return;
                setSelected(new Set(data.freeAssets.map((asset) => asset.id)));
                setReassigning(true);
              },
            }
          : view === 'reassign'
            ? {
                label: t('reassignBack'),
                onClick: () => {
                  if (!flight.busy()) setReassigning(false);
                },
              }
            : undefined
      }
    >
      {data && view === 'choose' && (
        <div className="flex min-w-0 flex-col gap-2 text-sm">
          {data.freeAssets.length > 0 && (
            <LifecycleInventory
              label={t('freeAssets', { count: data.freeAssets.length })}
              assets={data.freeAssets}
            />
          )}
          {data.taskLinkedAssets.length > 0 && (
            <LifecycleInventory
              label={t('taskLinkedAssets', { count: data.taskLinkedAssets.length })}
              assets={data.taskLinkedAssets}
            />
          )}
        </div>
      )}
      {data && view === 'reassign' && (
        <div className="flex min-w-0 flex-col gap-3 text-sm">
          <Destination
            sourceId={project.id}
            value={destination.id}
            disabled={pending}
            onChange={(id, name) => setDestination({ id, name })}
          />
          <p>{t('reassignTaskLinkedWarning')}</p>
          <p>{t('reassignPermissionsWarning')}</p>
          {data.freeAssets.length > 0 && (
            <AssetGroup
              title={t('freeAssets', { count: data.freeAssets.length })}
              selectAllLabel={t('selectAllFree')}
              deselectAllLabel={t('deselectAllFree')}
              assets={data.freeAssets}
              selected={selected}
              onChange={setSelected}
              disabled={pending}
            />
          )}
          {data.taskLinkedAssets.length > 0 && (
            <AssetGroup
              title={t('taskLinkedAssets', { count: data.taskLinkedAssets.length })}
              selectAllLabel={t('selectAllTaskLinked')}
              deselectAllLabel={t('deselectAllTaskLinked')}
              assets={data.taskLinkedAssets}
              selected={selected}
              onChange={setSelected}
              disabled={pending}
            />
          )}
          <div role="status" className="flex flex-col gap-0.5 font-medium">
            <p>
              {destination.id
                ? t('reassignSummaryDestination', { project: destination.name })
                : t('reassignNoDestination')}
            </p>
            <p>{t('transferCount', { count: transferAssetIds.length })}</p>
            <p>{t('deleteCount', { count: inventory.length - transferAssetIds.length })}</p>
          </div>
        </div>
      )}
      {(unusable || !!error) && (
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
