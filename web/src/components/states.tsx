import { useEffect, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiErrorMessage } from '@/components/api-error';
import { Page } from '@/components/page';
import { PageHeader, type Crumb } from '@/components/page-header';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiClientError } from '@/lib/api';

/** Empty region: title, one line, at most one action. Variants differ by copy, not style. */
export function EmptyState({
  title,
  description,
  icon: Icon,
  action,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: ReactNode;
}) {
  return (
    <Empty className="border py-8">
      <EmptyHeader>
        {Icon && (
          <EmptyMedia variant="icon">
            <Icon aria-hidden="true" />
          </EmptyMedia>
        )}
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

const SHAPES = {
  table: { rows: 5, row: 'h-10' },
  list: { rows: 3, row: 'h-14' },
  detail: { rows: 2, row: 'h-8' },
} as const;

/**
 * Skeleton shaped like the target. The `Loading…` text is announced at once; the skeleton
 * appears after 300 ms so fast responses cause no flash.
 */
export function LoadingState({ shape = 'list' }: { shape?: keyof typeof SHAPES }) {
  const { t } = useTranslation('common');
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 300);
    return () => clearTimeout(timer);
  }, []);
  const { rows, row } = SHAPES[shape];
  return (
    <div aria-busy="true" role="status" className="flex flex-col gap-2">
      <span className="sr-only">{t('loading')}</span>
      {visible &&
        Array.from({ length: rows }, (_, index) => (
          <Skeleton key={index} className={`${row} w-full`} />
        ))}
    </div>
  );
}

/** Page-level failure rendered inside the page template (a missing record gets its own title). */
export function PageError({
  error,
  breadcrumb,
  notFoundTitle,
}: {
  error: unknown;
  breadcrumb: Crumb[];
  notFoundTitle: string;
}) {
  const { t } = useTranslation('common');
  const missing = error instanceof ApiClientError && error.code === 'NOT_FOUND';
  return (
    <Page
      header={
        <PageHeader breadcrumb={breadcrumb} title={missing ? notFoundTitle : t('errorTitle')} />
      }
    >
      <ApiErrorMessage error={error} />
    </Page>
  );
}
