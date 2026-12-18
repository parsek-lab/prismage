import { useTranslation } from 'react-i18next';
import type { ProjectStatus } from 'shared';
import { Badge } from '@/components/ui/badge';

import { STATUS_CLASS } from './status-classes';

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  const { t } = useTranslation('projects');
  return (
    <Badge variant="secondary" data-status={status} className={STATUS_CLASS[status]}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t(`status.${status}`)}
    </Badge>
  );
}
