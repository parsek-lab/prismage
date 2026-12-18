import { useRef } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { COVER_CONTENT_TYPES, type ProjectDetail } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Button } from '@/components/ui/button';
import { FieldLegend, FieldSet } from '@/components/ui/field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { assetDownloadUrl } from '@/features/assets/asset-file';
import { useObjectUrl } from '@/features/assets/use-object-url';
import { isUploadable, uploadContentType } from '@/features/assets/upload-utils';
import { useProjectAssets, useUploadSettings } from '@/features/assets/use-assets';
import { cn } from '@/lib/utils';

const isCoverType = (type: string | null) =>
  COVER_CONTENT_TYPES.some((allowed) => allowed === type);

/**
 * Fixed 16:9 thumbnail. No background is painted, so the surrounding surface shows through in
 * light and dark mode; the inner padding keeps artwork away from the edges.
 */
export function CoverThumb({
  cover,
  name,
  className,
}: {
  cover: { assetId: string } | null;
  name: string;
  className: string;
}) {
  const { t } = useTranslation('projects');
  return cover ? (
    <img
      src={assetDownloadUrl(cover.assetId)}
      alt={name}
      loading="lazy"
      className={cn('aspect-video shrink-0 rounded-md p-1 object-contain', className)}
    />
  ) : (
    <div
      role="img"
      aria-label={t('cover.none')}
      className={cn(
        'flex aspect-video shrink-0 items-center justify-center rounded-md p-1',
        className,
      )}
    >
      <ImageIcon className="size-5 text-muted-foreground" />
    </div>
  );
}

/** Draft-only controls: uploads and cover changes are persisted by Save changes. */
export function CoverPicker({
  project,
  value,
  file,
  onChange,
  onFile,
  disabled,
}: {
  project: ProjectDetail;
  value: string | null;
  file: File | null;
  onChange: (id: string | null) => void;
  onFile: (file: File) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation('projects');
  const input = useRef<HTMLInputElement>(null);
  const assets = useProjectAssets(project.id);
  const settings = useUploadSettings();
  const eligible = (assets.data?.items ?? []).filter(
    (row) => !row.taskOwned && row.asset.kind === 'file' && isCoverType(row.asset.contentType),
  );
  const accept = (settings.data?.allowedTypes ?? []).filter(isCoverType);
  const selected = eligible.find((row) => row.id === value);
  const cover = selected
    ? { assetId: selected.asset.id }
    : value === project.cover?.linkId
      ? project.cover
      : null;
  // Only images that pass the upload settings are previewed locally; nothing is uploaded here.
  const previewable =
    file &&
    settings.data &&
    isCoverType(uploadContentType(file)) &&
    isUploadable(file, settings.data)
      ? file
      : null;
  const localUrl = useObjectUrl(previewable);
  return (
    <FieldSet className="gap-2" disabled={disabled}>
      <FieldLegend variant="label">{t('cover.title')}</FieldLegend>
      {file ? (
        localUrl ? (
          <img
            src={localUrl}
            alt={file.name}
            className="aspect-video h-[90px] w-40 shrink-0 rounded-md p-1 object-contain"
          />
        ) : (
          <CoverThumb cover={null} name={project.name} className="h-[90px] w-40" />
        )
      ) : (
        <CoverThumb cover={cover} name={project.name} className="h-[90px] w-40" />
      )}
      {file && <p className="break-all text-sm">{t('cover.pending', { name: file.name })}</p>}
      <Select
        value={file ? '' : (value ?? '')}
        disabled={disabled || eligible.length === 0}
        onValueChange={onChange}
      >
        <SelectTrigger aria-label={t('cover.set')} className="w-full">
          <SelectValue placeholder={t('cover.choose')} />
        </SelectTrigger>
        <SelectContent>
          {eligible.map((row) => (
            <SelectItem key={row.id} value={row.id}>
              {row.asset.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {assets.isSuccess && eligible.length === 0 && (
        <p className="text-xs text-muted-foreground">{t('cover.noEligible')}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !settings.data || accept.length === 0}
          onClick={() => input.current?.click()}
        >
          {t('cover.upload')}
        </Button>
        <input
          ref={input}
          type="file"
          aria-label={t('cover.upload')}
          accept={accept.join(',')}
          className="sr-only"
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.files?.[0];
            if (next) onFile(next);
            event.target.value = '';
          }}
        />
        {(value || file) && (
          <Button type="button" variant="ghost" disabled={disabled} onClick={() => onChange(null)}>
            {t('cover.remove')}
          </Button>
        )}
      </div>
      <ApiErrorMessage error={assets.error ?? settings.error} />
    </FieldSet>
  );
}
