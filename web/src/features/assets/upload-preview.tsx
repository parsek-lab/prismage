import { useEffect, useState } from 'react';
import { FileIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '@/lib/bytes';
import { useObjectUrl } from './use-object-url';
import { uploadContentType } from './upload-utils';

const TEXT_EXCERPT_BYTES = 16384;

/** Local, side-effect-free preview (remount per selection) of a file chosen for upload. Never renders HTML. */
export function UploadPreview({ file }: { file: File }) {
  const { t, i18n } = useTranslation('assets');
  const type = uploadContentType(file);
  const media = type.startsWith('image/') || type === 'video/mp4' ? type : null;
  // Plain text, CSV and Markdown show their start as raw text; HTML is never interpreted.
  const isText = type === 'text/markdown' || type === 'text/plain' || type === 'text/csv';
  const url = useObjectUrl(media ? file : null);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (isText && file.size > 0) {
      let stale = false;
      void file
        .slice(0, TEXT_EXCERPT_BYTES)
        .text()
        .then((value) => !stale && setText(value))
        .catch(() => !stale && setFailed(true));
      return () => {
        stale = true;
      };
    }
  }, [file, isText]);
  const title = t('uploadPreviewTitle', { name: file.name });
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2 border p-3">
      <div className="flex min-w-0 max-h-64 items-center justify-center overflow-hidden bg-muted">
        {url && media?.startsWith('image/') ? (
          <img src={url} alt={title} className="max-h-64 max-w-full object-contain" />
        ) : url ? (
          <video
            src={url}
            controls
            preload="metadata"
            aria-label={title}
            className="max-h-64 max-w-full"
          />
        ) : text !== null ? (
          <pre
            tabIndex={0}
            aria-label={title}
            className="max-h-64 w-full overflow-auto whitespace-pre-wrap break-words p-2 font-mono text-xs"
          >
            {text}
          </pre>
        ) : (
          <div className="flex flex-col items-center gap-1 p-6 text-muted-foreground">
            <FileIcon aria-hidden="true" />
            {(!media && !isText) || failed ? (
              <p className="text-xs">{t('previewUnavailable')}</p>
            ) : null}
          </div>
        )}
      </div>
      {isText && text !== null && file.size > TEXT_EXCERPT_BYTES && (
        <p className="text-xs text-muted-foreground">
          {t('textTruncated', { size: formatBytes(TEXT_EXCERPT_BYTES, i18n.language) })}
        </p>
      )}
      <p className="break-all text-sm font-medium">{file.name}</p>
      <p className="break-all font-mono text-xs text-muted-foreground">
        {type} · {formatBytes(file.size, i18n.language)}
      </p>
    </section>
  );
}
