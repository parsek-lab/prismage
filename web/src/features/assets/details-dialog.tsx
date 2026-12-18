import { AgentBadge } from '@/components/agent-badge';
import { useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  assetDetailV2Schema,
  assetRenameSchema,
  storedFilename,
  type ProjectAssetV2,
} from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { CopyId } from '@/components/copy-id';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { formatDateAge } from '@/lib/age';
import { AssetDownloadButton } from './asset-download-button';
import { AssetError } from './asset-error';
import { EditTagsForm } from './edit-tags-dialog';
import { useRefreshAssets } from './use-assets';

/** The immutable stored file name, or null when the metadata cannot provide one. */
function safeStoredFilename(blobPathname: string | null): string | null {
  if (!blobPathname) return null;
  try {
    return storedFilename(blobPathname);
  } catch {
    return null;
  }
}

function Detail({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={className}>{children}</dd>
    </div>
  );
}

/**
 * One asset with its management actions. Capabilities are server hints: an absent field means
 * "not granted", so nothing is enabled from the uploader, the admin flag or the client alone.
 */
export function AssetDetailsDialog({
  row,
  canUseAsCover,
  coverPending,
  coverError,
  onUseAsCover,
  close,
  suggestions,
  move,
  detach,
  remove,
  nestedOpen = false,
  children,
}: {
  row: ProjectAssetV2 | undefined;
  canUseAsCover: boolean;
  coverPending: boolean;
  coverError: unknown;
  onUseAsCover: () => void;
  close: () => void;
  suggestions: string[];
  move: () => void;
  detach: () => void;
  remove: () => void;
  /** A nested asset dialog is open: it owns the interaction, so this layer must not dismiss. */
  nestedOpen?: boolean;
  /** Nested asset dialogs, kept inside this layer so they never dismiss it on focus. */
  children?: ReactNode;
}) {
  return (
    <Dialog open={row !== undefined} onOpenChange={(open) => !open && close()}>
      {/* The dialog has a title only: no boilerplate description. */}
      <DialogContent
        aria-describedby={undefined}
        className="sm:max-w-lg"
        // Keep the initial focus on the dialog, not on the Copy ID tooltip trigger:
        // an open tooltip would consume the first Escape meant for this dialog.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.target as HTMLElement).focus();
        }}
        onFocusOutside={(event) => {
          if (nestedOpen) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (nestedOpen) event.preventDefault();
        }}
      >
        {row && row.asset && (
          <DetailsBody
            key={row.id}
            row={row}
            canUseAsCover={canUseAsCover}
            coverPending={coverPending}
            coverError={coverError}
            onUseAsCover={onUseAsCover}
            suggestions={suggestions}
            close={close}
            move={move}
            detach={detach}
            remove={remove}
          />
        )}
        {children}
      </DialogContent>
    </Dialog>
  );
}

function DetailsBody({
  row,
  canUseAsCover,
  coverPending,
  coverError,
  onUseAsCover,
  suggestions,
  move,
  detach,
  remove,
  close,
}: {
  row: ProjectAssetV2;
  canUseAsCover: boolean;
  coverPending: boolean;
  coverError: unknown;
  onUseAsCover: () => void;
  suggestions: string[];
  move: () => void;
  detach: () => void;
  remove: () => void;
  close: () => void;
}) {
  const { t, i18n } = useTranslation(['assets', 'common']);
  const refresh = useRefreshAssets();
  const asset = row.asset;
  const [draft, setDraft] = useState('');
  const [editingName, setEditingName] = useState(false);
  // Tags/access save in flight: no conflicting move, detach or delete meanwhile.
  const [saving, setSaving] = useState(false);
  // Synchronous single-flight guard: a second click can arrive before React re-renders the
  // pending state, so the render-time disable alone cannot prevent a duplicate PATCH.
  const renameInFlight = useRef(false);
  const parsedName = assetRenameSchema.safeParse({ name: draft });
  const rename = useMutation({
    mutationFn: async (name: string) =>
      assetDetailV2Schema.parse(
        await api(`/assets/${asset.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ name }),
        }),
      ),
    onSuccess: (updated) => {
      refresh();
      setDraft(updated.name);
      setEditingName(false);
    },
    // Released only when the request has really settled, so an error keeps the draft usable
    // and a later intended submit is accepted.
    onSettled: () => {
      renameInFlight.current = false;
    },
  });
  const filename = asset.kind === 'file' ? safeStoredFilename(asset.blobPathname) : null;
  const startRename = () => {
    rename.reset();
    setDraft(asset.name);
    setEditingName(true);
  };
  const cancelRename = () => {
    rename.reset();
    setDraft(asset.name);
    setEditingName(false);
  };
  const canSave = parsedName.success && !rename.isPending && draft !== asset.name;
  const submitRename = () => {
    if (!parsedName.success || renameInFlight.current) return;
    renameInFlight.current = true;
    rename.mutate(parsedName.data.name);
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words">{asset.name}</DialogTitle>
      </DialogHeader>
      <dl className="grid grid-cols-1 gap-3 text-sm">
        <Detail label={t('assetId')}>
          <CopyId id={asset.id} show />
        </Detail>
        <Detail label={t('name')}>
          {asset.canRename === true ? (
            editingName ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  autoFocus
                  aria-label={t('name')}
                  value={draft}
                  maxLength={255}
                  disabled={rename.isPending}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                    // Keep Enter from submitting a parent form or dismissing the dialog.
                    event.preventDefault();
                    event.stopPropagation();
                    if (canSave) submitRename();
                  }}
                />
                <Button type="button" size="sm" disabled={!canSave} onClick={submitRename}>
                  {t('common:save')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={rename.isPending}
                  onClick={cancelRename}
                >
                  {t('common:cancel')}
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="break-words">{asset.name}</span>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="outline"
                  aria-label={t('common:edit')}
                  title={t('common:edit')}
                  onClick={startRename}
                >
                  <Pencil aria-hidden />
                </Button>
              </div>
            )
          ) : (
            <span className="break-words">{asset.name}</span>
          )}
          <ApiErrorMessage error={rename.error} />
        </Detail>
        {asset.kind === 'file' && (
          <Detail label={t('filename')}>
            {filename === null ? (
              <span className="text-muted-foreground">{t('filenameUnavailable')}</span>
            ) : (
              <span className="break-all font-mono text-xs">{filename}</span>
            )}
          </Detail>
        )}
        <Detail label={t('uploader')} className="break-all">
          <span title={asset.uploader.name ?? asset.uploader.email}>
            {asset.uploader.name ?? asset.uploader.email}
          </span>{' '}
          <AgentBadge user={asset.uploader} />
        </Detail>
        <Detail label={t('date')} className="tabular-nums">
          {formatDateAge(new Date(asset.createdAt), i18n.language, {
            dateStyle: 'medium',
            timeStyle: 'short',
          })}
        </Detail>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <AssetDownloadButton assetId={asset.id} variant="outline" size="sm" />
        {canUseAsCover && (
          <Button variant="outline" size="sm" disabled={coverPending} onClick={onUseAsCover}>
            {coverPending ? t('settingCover') : t('useAsCover')}
          </Button>
        )}
        {!row.taskOwned && row.canMove === true && (
          <Button variant="outline" size="sm" disabled={saving} onClick={move}>
            {t('common:moveTo')}
          </Button>
        )}
        {row.canDetach === true && (
          <Button variant="outline" size="sm" disabled={saving} onClick={detach}>
            {t('removeFromTask')}
          </Button>
        )}
        {asset.canDelete && (
          <Button variant="outline" size="sm" disabled={saving} onClick={remove}>
            {t('delete')}
          </Button>
        )}
      </div>
      <AssetError error={coverError} />
      {/* Same server gate as before: no team fetch and no editor for denied readers. */}
      {row.canUnlink && (
        <EditTagsForm
          link={row}
          suggestions={suggestions}
          onSaved={close}
          onPendingChange={setSaving}
        />
      )}
    </>
  );
}
