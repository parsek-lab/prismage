import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

type UnreadCountBadgeProps = {
  count: number | null;
  className?: string;
};

/**
 * Decorative unread counter capped at `99+`. It renders nothing for zero or an unknown count, so
 * the accessible count always stays on the interactive element that owns it.
 */
export function UnreadCountBadge({ count, className }: UnreadCountBadgeProps) {
  if (count === null || count <= 0) return null;
  return (
    <Badge
      aria-hidden="true"
      className={cn(
        'pointer-events-none h-4 min-w-4 rounded-full px-1 text-[10px] leading-none tabular-nums',
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </Badge>
  );
}
