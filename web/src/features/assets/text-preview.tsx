import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Asset } from 'shared';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ApiClientError } from '@/lib/api';
import { formatBytes } from '@/lib/bytes';
import { AssetError } from './asset-error';
import { assetDownloadUrl } from './asset-file';
import { parseCsv } from './csv';
import { readTextExcerpt, UndecodableError } from './text-excerpt';

/** At most this much of a file is fetched and rendered, whatever its size. */
export const TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;
/** CSV preview rows, the header included. */
export const CSV_PREVIEW_MAX_ROWS = 500;

function CsvTable({ rows, label }: { rows: string[][]; label: string }) {
  const [header = [], ...body] = rows;
  const columns = Math.max(0, ...rows.map((row) => row.length));
  const cells = (row: string[]) => Array.from({ length: columns }, (_, index) => row[index] ?? '');
  return (
    // The scroll container is the table's own wrapper, so the sticky header sticks inside it.
    <Table
      aria-label={label}
      containerClassName="max-h-[60vh] overflow-auto border"
      className="w-max min-w-full"
    >
      <TableHeader className="sticky top-0 z-10 bg-background shadow-[0_1px_0_var(--border)]">
        <TableRow>
          {cells(header).map((cell, index) => (
            <TableHead key={index} scope="col" className="whitespace-pre-wrap">
              {cell}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {body.map((row, rowIndex) => (
          <TableRow key={rowIndex}>
            {cells(row).map((cell, index) => (
              <TableCell
                key={index}
                className="max-w-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
              >
                {cell}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * Plain text (`text`) or CSV (`csv`) preview, read through the same authorized download path as
 * the other previews. The content is only ever rendered as text nodes, never as HTML.
 */
export function TextAssetPreview({ asset, kind }: { asset: Asset; kind: 'text' | 'csv' }) {
  const { t, i18n } = useTranslation(['assets', 'common']);
  const label = t('previewName', { name: asset.name });
  const excerpt = useQuery({
    queryKey: ['asset-preview', asset.id, kind],
    gcTime: 0,
    staleTime: 0,
    queryFn: async () => {
      const response = await fetch(assetDownloadUrl(asset.id), {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok)
        throw new ApiClientError(
          response.status === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR',
          response.status,
        );
      return readTextExcerpt(response, TEXT_PREVIEW_MAX_BYTES);
    },
  });
  const csv = useMemo(() => {
    if (kind !== 'csv' || !excerpt.data) return null;
    const parsed = parseCsv(excerpt.data.text, CSV_PREVIEW_MAX_ROWS);
    // Cut by the byte limit, the last record may be incomplete: show whole rows only.
    if (excerpt.data.truncated && !parsed.truncated && parsed.rows.length > 1) parsed.rows.pop();
    return parsed;
  }, [kind, excerpt.data]);
  const data = excerpt.error ? undefined : excerpt.data;
  const rowLimited = csv?.truncated === true;
  const byteLimited = data?.truncated === true;
  return (
    <div
      role="region"
      tabIndex={0}
      aria-label={label}
      aria-busy={excerpt.isPending}
      className="flex min-w-0 flex-col gap-2 text-sm"
    >
      {excerpt.isPending && <p>{t('common:loading')}</p>}
      {excerpt.error instanceof UndecodableError ? (
        <Alert variant="destructive">
          <CircleAlert aria-hidden="true" />
          <AlertDescription>{t('previewUndecodable')}</AlertDescription>
        </Alert>
      ) : (
        <AssetError error={excerpt.error} />
      )}
      {data && (rowLimited || byteLimited) && (
        <p role="status" className="text-muted-foreground">
          {rowLimited
            ? t('csvPreviewTruncated', { count: CSV_PREVIEW_MAX_ROWS })
            : t('textPreviewTruncated', {
                size: formatBytes(TEXT_PREVIEW_MAX_BYTES, i18n.language),
              })}
        </p>
      )}
      {data && data.text === '' && <p className="text-muted-foreground">{t('previewEmpty')}</p>}
      {data && data.text !== '' && kind === 'text' && (
        <pre className="max-h-[60vh] overflow-auto border p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
          {data.text}
        </pre>
      )}
      {csv && csv.rows.length > 0 && <CsvTable rows={csv.rows} label={label} />}
    </div>
  );
}
