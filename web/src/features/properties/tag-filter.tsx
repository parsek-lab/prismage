import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function TagBadges({ tags, className }: { tags: string[]; className?: string }) {
  return (
    <div className={cn('flex flex-wrap gap-1', className)}>
      {tags.map((entry) => (
        <Badge
          key={entry}
          variant="outline"
          className="max-w-full font-mono whitespace-normal [overflow-wrap:anywhere]"
        >
          {entry}
        </Badge>
      ))}
    </div>
  );
}

/** Single-select tag bar; `undefined` means all. */
export function TagFilter({
  tags,
  value,
  onChange,
}: {
  tags: string[];
  value: string | undefined;
  onChange: (tag: string | undefined) => void;
}) {
  const { t } = useTranslation('properties');
  return (
    <div role="group" aria-label={t('tagFilter')} className="flex flex-wrap items-center gap-1">
      <Button
        type="button"
        size="sm"
        variant={value === undefined ? 'secondary' : 'ghost'}
        onClick={() => onChange(undefined)}
      >
        {t('allTags')}
      </Button>
      {tags.map((entry) => (
        <Button
          key={entry}
          type="button"
          size="sm"
          variant={value === entry ? 'secondary' : 'ghost'}
          // Wrap long tags inside the container instead of widening the page.
          className="h-auto min-h-7 max-w-full py-1 text-left font-mono whitespace-normal [overflow-wrap:anywhere]"
          onClick={() => onChange(entry)}
        >
          {entry}
        </Button>
      ))}
    </div>
  );
}
