import { useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { FileIcon } from 'lucide-react';
import { normalizeTerm, PROPERTY_TAGS_MAX, type UploadSettings } from 'shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia } from '@/components/ui/item';
import { TagInput } from '@/features/properties/tag-input';
import { formatBytes } from '@/lib/bytes';
import { UploadPreview } from './upload-preview';
import { useFileDrop } from './use-file-drop';
import {
  isRetryable,
  MAX_QUEUE_ROWS,
  stageOf,
  type FailReason,
  type QueueRow,
  type RejectReason,
  type RowStatus,
} from './upload-queue';
import { allowedExtensions } from './upload-utils';
import { useUploadQueue } from './use-upload-queue';

type UploadProps = {
  projectId: string;
  settings?: UploadSettings;
  taskId?: string;
  /** Extra toolbar buttons, shown after the upload button. */
  actions?: ReactNode;
  /** The rest of the tab: dropping files adds them to the queue without uploading. */
  children?: ReactNode;
};

/** Keyed by destination so a selected file never carries over to another project or task. */
export function AssetUpload({ settings, ...props }: UploadProps) {
  if (!settings)
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">{props.actions}</div>
        {props.children}
      </>
    );
  return (
    <UploadForm key={`${props.projectId}:${props.taskId ?? ''}`} settings={settings} {...props} />
  );
}

/** Phone rows keep the 44px tap target; the tighter horizontal padding lets three row actions share one line. */
const ROW_BUTTON = 'min-h-11 max-sm:px-2 sm:min-h-8';

function UploadForm({
  projectId,
  settings,
  taskId,
  actions,
  children,
}: UploadProps & { settings: UploadSettings }) {
  const { t, i18n } = useTranslation('assets');
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const scope = useRef<HTMLDivElement>(null);
  const queue = useUploadQueue({ projectId, taskId, settings });
  const [batchTags, setBatchTags] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const { rows, skipped, summary } = queue;
  const disabled = settings.allowedTypes.length === 0;
  const active = summary.active > 0;
  const retryable = rows.filter((row) => row.status === 'failed' && isRetryable(row)).length;
  const allUploaded = rows.length > 0 && rows.every((row) => row.status === 'uploaded');

  const rejectText: Record<RejectReason, string> = {
    name: t('queue.reject.name'),
    type: t('queue.reject.type'),
    size: t('queue.reject.size', { size: formatBytes(settings.maxBytes, i18n.language) }),
  };
  const failText: Record<FailReason, string> = {
    validation: t('queue.fail.validation'),
    permission: t('queue.fail.permission'),
    archived: t('queue.fail.archived'),
    unavailable: t('queue.fail.unavailable'),
    unconfirmed: t('queue.fail.unconfirmed'),
    failed: t('queue.fail.failed'),
  };
  const plainStatus: Record<Exclude<RowStatus, 'failed' | 'rejected'>, string> = {
    queued: t('queue.status.queued'),
    waiting: t('queue.status.waiting'),
    uploading: t('queue.status.uploading'),
    completing: t('queue.status.completing'),
    tagging: t('queue.status.tagging'),
    uploaded: t('queue.status.uploaded'),
    cancelled: t('queue.status.cancelled'),
  };

  function statusText(row: QueueRow) {
    if (row.status === 'rejected')
      return t('queue.status.rejected', {
        reason: rejectText[row.rejectReason ?? 'type'],
      });
    if (row.status === 'failed') {
      const reason = failText[row.failReason ?? 'failed'];
      return stageOf(row) === 'tags'
        ? t('queue.status.tagsFailed', { reason })
        : t('queue.status.failed', { reason });
    }
    return plainStatus[row.status];
  }

  /** Adds a pending tag draft to the batch before a start or a retry. */
  function committedTags(): string[] {
    const tag = normalizeTerm(draft);
    const next =
      tag && !batchTags.includes(tag) && batchTags.length < PROPERTY_TAGS_MAX
        ? [...batchTags, tag]
        : batchTags;
    if (draft !== '') {
      setBatchTags(next);
      setDraft('');
    }
    return next;
  }

  const focusTrigger = () => trigger.current?.focus();
  const drop = (files: File[]) => queue.add(files);
  useFileDrop(scope, drop);
  const percent = new Intl.NumberFormat(i18n.language, {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(summary.percent / 100);

  return (
    <div ref={scope} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            ref={trigger}
            type="button"
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            {t('upload')}
          </Button>
          {actions}
          <Input
            ref={input}
            id={id}
            aria-label={t('upload')}
            type="file"
            multiple
            accept={[
              ...settings.allowedTypes,
              ...allowedExtensions(settings.allowedTypes).map((extension) => `.${extension}`),
            ].join(',')}
            className="sr-only w-px"
            disabled={disabled}
            onChange={(event) => {
              queue.add(Array.from(event.target.files ?? []));
              event.target.value = '';
            }}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          <label htmlFor={id}>{t('dropFile')}</label>{' '}
          {t('uploadLimit', { size: formatBytes(settings.maxBytes, i18n.language) })} ·{' '}
          <span className="break-all font-mono">
            {allowedExtensions(settings.allowedTypes).join(', ')}
          </span>
        </p>
        {skipped > 0 && (
          <p role="status" className="text-xs text-muted-foreground">
            {t('queue.skipped', { count: skipped, max: MAX_QUEUE_ROWS })}
          </p>
        )}
        {rows.length > 0 && (
          <ItemGroup aria-label={t('queue.title')} className="gap-0 divide-y border">
            {rows.map((row) => {
              const open = preview === row.id;
              return (
                <Item key={row.id} role="listitem" size="sm">
                  <ItemMedia>
                    <FileIcon aria-hidden="true" />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <span className="break-all font-medium">{row.file.name}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {formatBytes(row.file.size, i18n.language)}
                    </span>
                    <span className="text-xs">{statusText(row)}</span>
                    {row.status === 'uploading' && (
                      <progress
                        className="h-2 w-full"
                        aria-label={t('queue.fileProgress', { name: row.file.name })}
                        max={100}
                        value={row.progress}
                      />
                    )}
                    {(row.status === 'completing' || row.status === 'tagging') && (
                      <progress
                        className="h-2 w-full"
                        aria-label={t('queue.fileProgress', { name: row.file.name })}
                        max={100}
                      />
                    )}
                  </ItemContent>
                  <ItemActions className="flex-wrap max-sm:basis-full">
                    {row.status !== 'rejected' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className={ROW_BUTTON}
                        aria-expanded={open}
                        aria-controls={`${row.id}-preview`}
                        aria-label={t('queue.previewLabel', { name: row.file.name })}
                        onClick={() => setPreview(open ? null : row.id)}
                      >
                        {t('queue.preview')}
                      </Button>
                    )}
                    {(row.status === 'queued' || row.status === 'waiting') && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className={ROW_BUTTON}
                        aria-label={t('queue.removeLabel', { name: row.file.name })}
                        onClick={() => {
                          queue.remove(row.id);
                          setPreview(null);
                          focusTrigger();
                        }}
                      >
                        {t('queue.remove')}
                      </Button>
                    )}
                    {row.status === 'uploading' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className={ROW_BUTTON}
                        aria-label={t('queue.cancelLabel', { name: row.file.name })}
                        onClick={() => queue.cancel(row.id)}
                      >
                        {t('queue.cancel')}
                      </Button>
                    )}
                    {(row.status === 'cancelled' ||
                      (row.status === 'failed' && isRetryable(row))) && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className={ROW_BUTTON}
                        aria-label={t('queue.retryLabel', { name: row.file.name })}
                        onClick={() => queue.retry(row.id, committedTags())}
                      >
                        {t('queue.retry')}
                      </Button>
                    )}
                    {(row.status === 'cancelled' ||
                      (row.status === 'failed' && stageOf(row) !== 'tags')) && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className={ROW_BUTTON}
                        aria-label={t('queue.removeLabel', { name: row.file.name })}
                        onClick={() => {
                          queue.remove(row.id);
                          setPreview(null);
                          focusTrigger();
                        }}
                      >
                        {t('queue.remove')}
                      </Button>
                    )}
                    {row.status === 'rejected' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className={ROW_BUTTON}
                        aria-label={t('queue.dismissLabel', { name: row.file.name })}
                        onClick={() => {
                          queue.remove(row.id);
                          setPreview(null);
                          focusTrigger();
                        }}
                      >
                        {t('queue.dismiss')}
                      </Button>
                    )}
                  </ItemActions>
                  {open && (
                    <div id={`${row.id}-preview`} className="basis-full">
                      <UploadPreview key={row.id} file={row.file} />
                    </div>
                  )}
                </Item>
              );
            })}
          </ItemGroup>
        )}
        {rows.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <p role="status" className="text-sm">
              {t('queue.uploadedOf', { uploaded: summary.uploaded, total: summary.total })}
              {summary.failed > 0 && ` · ${t('queue.failedCount', { count: summary.failed })}`}
              {summary.cancelled > 0 &&
                ` · ${t('queue.cancelledCount', { count: summary.cancelled })}`}
              {summary.rejected > 0 &&
                ` · ${t('queue.rejectedCount', { count: summary.rejected })}`}
            </p>
            {summary.started && (
              <div className="flex items-center gap-2">
                <progress
                  className="h-2 w-24"
                  aria-label={t('queue.totalProgress')}
                  max={100}
                  value={summary.percent}
                />
                <span aria-hidden="true" className="font-mono text-xs">
                  {percent}
                </span>
              </div>
            )}
            <fieldset className="flex min-w-0 flex-wrap items-center gap-2 border-0 p-0">
              <legend className="text-xs text-muted-foreground">{t('queue.batchTags')}</legend>
              {active ? (
                <div className="flex flex-wrap items-center gap-2">
                  {batchTags.length > 0 ? (
                    <ul className="flex flex-wrap gap-1">
                      {batchTags.map((tag) => (
                        <li key={tag}>
                          <Badge variant="outline" className="font-mono">
                            {tag}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-xs text-muted-foreground">{t('queue.noTags')}</span>
                  )}
                  <span className="text-xs text-muted-foreground">{t('queue.tagsFrozen')}</span>
                </div>
              ) : (
                <TagInput
                  id={`${id}-tags`}
                  tags={batchTags}
                  onTagsChange={setBatchTags}
                  draft={draft}
                  onDraftChange={setDraft}
                />
              )}
            </fieldset>
            {summary.queued > 0 && (
              <Button type="button" size="sm" onClick={() => queue.start(committedTags())}>
                {t('queue.start')}
              </Button>
            )}
            {active && (
              <Button type="button" size="sm" variant="outline" onClick={queue.cancelAll}>
                {t('queue.cancelAll')}
              </Button>
            )}
            {retryable > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => queue.retryFailed(committedTags())}
              >
                {t('queue.retryFailed', { n: retryable })}
              </Button>
            )}
            {!active &&
              rows.length > 0 &&
              (allUploaded ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    queue.clear();
                    setPreview(null);
                    focusTrigger();
                  }}
                >
                  {t('queue.done')}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    queue.clear();
                    setPreview(null);
                    focusTrigger();
                  }}
                >
                  {t('queue.clear')}
                </Button>
              ))}
          </div>
        )}
        {active && <p className="text-xs text-muted-foreground">{t('queue.keepOpen')}</p>}
      </div>
      {children}
    </div>
  );
}
