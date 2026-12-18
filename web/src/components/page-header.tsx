import { Fragment, useContext, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { AppAreaContext, AREA_BORDER, type AppArea } from '@/components/app-area';
import { cn } from '@/lib/utils';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbList,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';

export type Crumb = { label: string; to: string };

/** Location (ancestors only; the title is the current page), title row with actions, meta, toolbar. */
export function PageHeader({
  breadcrumb,
  title,
  meta,
  actions,
  toolbar,
  area,
  titleExtra,
  description,
  media,
  aside,
}: {
  breadcrumb?: Crumb[];
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  toolbar?: ReactNode;
  area?: AppArea;
  titleExtra?: ReactNode;
  description?: ReactNode;
  media?: ReactNode;
  /** Actions beside the media on phones, below it in the right column on wide screens. */
  aside?: ReactNode;
}) {
  const inheritedArea = useContext(AppAreaContext);
  const currentArea = area ?? inheritedArea;
  return (
    <header
      data-area={currentArea}
      className={cn(
        'page-header flex min-w-0 flex-col gap-4',
        currentArea && ['border-t-2 p-3', AREA_BORDER[currentArea]],
      )}
    >
      {breadcrumb && breadcrumb.length > 0 && (
        <Breadcrumb>
          <BreadcrumbList className="text-xs">
            {breadcrumb.map((crumb, index) => (
              <Fragment key={crumb.to}>
                {index > 0 && <BreadcrumbSeparator />}
                <BreadcrumbItem>
                  <BreadcrumbLink asChild>
                    <Link to={crumb.to}>{crumb.label}</Link>
                  </BreadcrumbLink>
                </BreadcrumbItem>
              </Fragment>
            ))}
            <BreadcrumbSeparator />
            <BreadcrumbItem className="min-w-0">
              <BreadcrumbPage className="break-words [overflow-wrap:anywhere]">
                {title}
              </BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      )}
      <div
        className={cn(
          'grid min-w-0 gap-4 sm:items-start',
          (media || aside) && 'sm:grid-cols-[minmax(0,1fr)_auto]',
        )}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 max-sm:basis-full">
              <h1 className="min-w-0 text-2xl font-semibold tracking-tight break-words [overflow-wrap:anywhere]">
                {title}
              </h1>
              {titleExtra}
            </div>
            {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
          </div>
          {meta && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              {meta}
            </div>
          )}
          {description && (
            <p className="max-w-prose text-sm whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
              {description}
            </p>
          )}
        </div>
        {(media || aside) && (
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-3 sm:flex-col sm:items-end">
            {media && <div className="max-w-full [&>img]:max-w-full">{media}</div>}
            {aside && <div className="flex shrink-0 flex-wrap items-center gap-2">{aside}</div>}
          </div>
        )}
      </div>
      {toolbar}
    </header>
  );
}

/** Filters under the title. Controls: search `w-full sm:w-64`, selects `w-full sm:w-44`. */
export function FilterBar({
  children,
  active = false,
  onClear,
}: {
  children: ReactNode;
  active?: boolean;
  onClear?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      {children}
      {active && onClear && <ClearFiltersButton onClear={onClear} />}
    </div>
  );
}

export function ClearFiltersButton({ onClear }: { onClear: () => void }) {
  const { t } = useTranslation('common');
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={onClear}
      className="h-9 gap-1.5 whitespace-nowrap border-dashed text-muted-foreground hover:text-foreground"
    >
      <X className="size-4" aria-hidden />
      {t('clearFilters')}
    </Button>
  );
}
