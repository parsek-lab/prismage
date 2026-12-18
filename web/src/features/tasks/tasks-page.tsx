import { useTranslation } from 'react-i18next';
import { PageHeader } from '@/components/page-header';
import { TasksTab } from './tasks-tab';

export function TasksPage() {
  const { t } = useTranslation(['tasks']);
  return (
    <div className="flex flex-col gap-8">
      <PageHeader area="tasks" title={t('title')} />
      <TasksTab />
    </div>
  );
}
