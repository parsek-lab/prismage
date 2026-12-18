import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { File, Link as LinkIcon, ZoomIn } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Asset, ProjectAsset, ProjectAssetV2 } from 'shared';
import { AgentBadge } from '@/components/agent-badge';
import { TeamOverrideMarker } from '@/components/team-override-marker';
import { EmptyState } from '@/components/states';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { MoveDialog } from '@/features/projects/move-dialog';
import { TagBadges, TagFilter } from '@/features/properties/tag-filter';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { formatBytes } from '@/lib/bytes';
import { RemoveAssetDialog, type RemoveTarget } from './asset-dialogs';
import { assetDownloadUrl, previewKind } from './asset-file';
import { AssetDetailsDialog } from './details-dialog';
import { AssetPreview } from './preview';
import { useRefreshAssets } from './use-assets';

/** The task list is small, so its tag bar filters the loaded rows. */
function filterByTag(all: ProjectAsset[], tag: string | undefined) {
  return {
    items: tag === undefined ? all : all.filter((row) => row.tags.includes(tag)),
    tags: [...new Set(all.flatMap((row) => row.tags))].sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * Presents already-fetched asset rows (tag filter, table, details and preview).
 * It never fetches: the project tab and the task Assets tab each pass their own rows.
 * `task` context omits the Task and Uploader columns and the project-only actions.
 */
export function AssetBrowser({
  rows,
  projectId,
  canWrite,
  context = 'project',
  serverFilter,
}: {
  rows: ProjectAssetV2[];
  projectId: string;
  canWrite: boolean;
  context?: 'project' | 'task';
  /** Rows are already filtered by the server; the tag options come from the facet endpoint. */
  serverFilter?: {
    tags: string[];
    tag: string | undefined;
    onTagChange: (tag: string | undefined) => void;
    active: boolean;
    clear: () => void;
  };
}) {
  const { t, i18n } = useTranslation(['assets', 'common']);
  const inTask = context === 'task';
  const refresh = useRefreshAssets();
  const [preview, setPreview] = useState<{ asset: Asset; projectId: string } | null>(null);
  const [remove, setRemove] = useState<RemoveTarget | null>(null);
  const [localTag, setLocalTag] = useState<string>();
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [moving, setMoving] = useState<ProjectAssetV2 | null>(null);
  // Task view keeps filtering its loaded rows; the project tab filters on the server.
  const local = filterByTag(rows, localTag);
  const items = serverFilter ? rows : local.items;
  const tags = serverFilter ? serverFilter.tags : local.tags;
  const tag = serverFilter ? serverFilter.tag : localTag;
  const setTag = serverFilter ? serverFilter.onTagChange : setLocalTag;
  const filtered = serverFilter ? serverFilter.active : tag !== undefined;
  const clearFilters = serverFilter ? serverFilter.clear : () => setLocalTag(undefined);
  const deletion = useMutation({
    mutationFn: (target: RemoveTarget) =>
      api(`/${target.kind === 'delete' ? 'assets' : 'project-assets'}/${target.id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      refresh();
      setRemove(null);
      setPreview(null);
    },
  });
  // The server downloads the image once and stores it as a project file: no client-side progress.
  const cover = useMutation({
    mutationFn: (linkId: string) =>
      api(`/project-assets/${linkId}/use-as-cover`, { method: 'POST' }),
    onSuccess: () => {
      refresh();
      toast.success(t('coverSet'));
    },
  });
  const details = rows.find((row) => row.id === detailsId);
  const canUseAsCover = (row: ProjectAssetV2) =>
    !inTask &&
    canWrite &&
    row.asset.kind === 'link' &&
    row.projectId === projectId &&
    !row.taskOwned;
  return (
    <>
      {tags.length > 0 && <TagFilter tags={tags} value={tag} onChange={setTag} />}
      {items.length === 0 &&
        (serverFilter && filtered ? (
          <EmptyState
            title={t('emptyFiltered')}
            action={
              <Button type="button" variant="outline" onClick={clearFilters}>
                {t('common:clearFilters')}
              </Button>
            }
          />
        ) : (
          rows.length === 0 && (
            <EmptyState
              title={t('empty')}
              description={canWrite ? t('emptyDescription') : undefined}
            />
          )
        ))}
      {!serverFilter && rows.length > 0 && items.length === 0 && (
        <EmptyState
          title={t('emptyFiltered')}
          action={
            <Button type="button" variant="outline" onClick={clearFilters}>
              {t('common:clearFilters')}
            </Button>
          }
        />
      )}
      {items.length > 0 && (
        <Table className={cn(inTask && 'table-fixed')}>
          <TableHeader>
            <TableRow>
              <TableHead className="w-16">
                <span className="sr-only">{t('thumbnail')}</span>
              </TableHead>
              <TableHead>{t('name')}</TableHead>
              {!inTask && <TableHead>{t('uploader')}</TableHead>}
              {/* The narrow task sheet shows tags under the name instead of a column. */}
              {!inTask && <TableHead className="min-w-28 max-sm:hidden">{t('tags')}</TableHead>}
              {!inTask && <TableHead>{t('task')}</TableHead>}
              <TableHead className={cn('text-right', inTask && 'w-28')}>{t('size')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((row) => {
              const asset = row.asset;
              const kind = previewKind(asset);
              return (
                <TableRow key={row.id}>
                  <TableCell>
                    {kind ? (
                      <button
                        type="button"
                        className="relative flex size-10 items-center justify-center overflow-hidden border"
                        aria-label={t('openPreview', { name: asset.name })}
                        onClick={() => setPreview({ asset, projectId: row.projectId })}
                      >
                        {kind === 'image' ? (
                          <img
                            src={assetDownloadUrl(asset.id)}
                            alt=""
                            loading="lazy"
                            className="size-full object-contain"
                          />
                        ) : (
                          <File className="size-4" aria-hidden />
                        )}
                        {/* Decorative magnifier: the whole translated button stays the hit area. */}
                        <ZoomIn
                          aria-hidden
                          className="absolute right-0.5 bottom-0.5 size-3.5 bg-background/80"
                        />
                      </button>
                    ) : asset.kind === 'file' ? (
                      <File className="size-4" aria-label={t('file')} />
                    ) : (
                      <LinkIcon className="size-4" aria-label={t('link')} />
                    )}
                  </TableCell>
                  <TableCell className={cn(inTask && 'overflow-hidden')}>
                    <Button
                      variant="link"
                      className={cn(
                        'h-auto max-w-48 justify-start p-0 font-medium',
                        inTask && 'max-w-full',
                        // The task sheet is narrower than the project page.
                        !inTask && 'md:max-w-xs',
                      )}
                      title={asset.name}
                      onClick={() => setDetailsId(row.id)}
                    >
                      <span className="truncate">{asset.name}</span>
                    </Button>
                    {inTask && (
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        <span
                          className="min-w-0 truncate"
                          title={asset.uploader.name ?? asset.uploader.email}
                        >
                          {asset.uploader.name ?? asset.uploader.email}
                        </span>
                        <AgentBadge user={asset.uploader} />
                      </div>
                    )}
                    {asset.url && (
                      <p
                        className={cn(
                          'truncate font-mono text-xs text-muted-foreground',
                          !inTask && 'max-w-64',
                        )}
                      >
                        {asset.url}
                      </p>
                    )}
                    {row.teamOverride && <TeamOverrideMarker />}
                    {row.projectId !== projectId && (
                      <Link
                        className="block text-xs underline-offset-4 hover:underline"
                        to={`/projects/${row.projectId}`}
                      >
                        {row.projectName}
                      </Link>
                    )}
                    <TagBadges tags={row.tags} className={cn('mt-1', !inTask && 'sm:hidden')} />
                  </TableCell>
                  {!inTask && (
                    <TableCell>
                      <div className="flex max-w-48 items-center gap-1 overflow-hidden">
                        <span
                          className="min-w-0 truncate"
                          title={asset.uploader.name ?? asset.uploader.email}
                        >
                          {asset.uploader.name ?? asset.uploader.email}
                        </span>
                        <AgentBadge user={asset.uploader} />
                      </div>
                    </TableCell>
                  )}
                  {!inTask && (
                    <TableCell className="whitespace-normal max-sm:hidden">
                      <TagBadges tags={row.tags} />
                    </TableCell>
                  )}
                  {!inTask && (
                    <TableCell className="whitespace-normal">
                      {row.task && (
                        <Link
                          className="text-primary underline"
                          to={`/projects/${row.projectId}?tab=tasks&task=${row.task.id}`}
                        >
                          {row.task.title}
                        </Link>
                      )}
                    </TableCell>
                  )}
                  <TableCell className="text-right tabular-nums">
                    {/* Links never carry a byte count, even if one is stored. */}
                    {asset.kind === 'link' || asset.sizeBytes === null
                      ? null
                      : formatBytes(asset.sizeBytes, i18n.language)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <AssetDetailsDialog
        row={details}
        canUseAsCover={details !== undefined && canUseAsCover(details)}
        coverPending={cover.isPending && cover.variables === details?.id}
        coverError={cover.error}
        onUseAsCover={() => {
          if (!details) return;
          cover.reset();
          cover.mutate(details.id);
        }}
        close={() => setDetailsId(null)}
        suggestions={tags}
        move={() => details && setMoving(details)}
        detach={() => {
          if (!details) return;
          deletion.reset();
          setRemove({ kind: 'detach', id: details.id, name: details.asset.name });
        }}
        remove={() => {
          if (!details) return;
          deletion.reset();
          setRemove({ kind: 'delete', id: details.asset.id, name: details.asset.name });
        }}
        nestedOpen={moving !== null || remove !== null}
      >
        {moving && (
          <MoveDialog
            name={moving.asset.name}
            path={`/project-assets/${moving.id}/move`}
            projectId={moving.projectId}
            close={() => setMoving(null)}
          />
        )}
        <RemoveAssetDialog
          target={remove}
          busy={deletion.isPending}
          error={deletion.error}
          close={() => setRemove(null)}
          confirm={() => {
            if (remove) deletion.mutate(remove);
          }}
        />
      </AssetDetailsDialog>
      <AssetPreview
        asset={preview?.asset ?? null}
        projectId={preview?.projectId ?? projectId}
        close={() => setPreview(null)}
      />
    </>
  );
}
