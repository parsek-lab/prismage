import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Page template: header, then content sections 32 px apart (header to content: 24 px). */
export function Page({ header, children }: { header?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {header}
      {children && <div className="flex min-w-0 flex-col gap-8">{children}</div>}
    </div>
  );
}

/** Titled block of a page; the heading row carries optional actions at its end. */
export function Section({
  title,
  description,
  actions,
  className,
  headingLevel: Heading = 'h2',
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  headingLevel?: 'h2' | 'h3';
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={title ? id : undefined}
      className={cn('flex min-w-0 flex-col gap-3', className)}
    >
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {title && (
            <Heading id={id} className="text-base font-semibold">
              {title}
            </Heading>
          )}
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      {description && <p className="text-sm text-muted-foreground">{description}</p>}
      {children}
    </section>
  );
}
