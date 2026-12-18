import { useTranslation } from 'react-i18next';
import type { TaskStatus } from 'shared';
import { Badge } from '@/components/ui/badge';

import { TASK_STATUS_CLASS } from './status-classes';

/** Read-only task status: the shared palette plus the translated name, never colour alone. */
export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const { t } = useTranslation('tasks');
  return (
    <Badge variant="secondary" data-status={status} className={TASK_STATUS_CLASS[status]}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t(`status.${status}`)}
    </Badge>
  );
}
