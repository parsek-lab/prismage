import { CalendarClock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMyTasks } from './use-tasks';

/** Header count of tasks due within two days (overdue included). */
export function DueSoonBadge() {
  const { t } = useTranslation('tasks');
  const dueSoon = useMyTasks({ dueSoon: true });
  const count = dueSoon.data?.items.length ?? 0;
  if (count === 0) return null;
  return (
    <Link
      to="/tasks"
      aria-label={t('dueSoonCount', { count })}
      className="flex items-center gap-1 border border-border px-2 py-1 text-xs whitespace-nowrap tabular-nums text-muted-foreground hover:text-foreground"
    >
      <CalendarClock className="size-3.5 lg:hidden" aria-hidden="true" />
      <span className="lg:hidden">{count}</span>
      <span className="max-lg:hidden">{t('dueSoonCount', { count })}</span>
    </Link>
  );
}
