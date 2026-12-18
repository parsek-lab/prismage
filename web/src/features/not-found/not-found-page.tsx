import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Page } from '@/components/page';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/states';
import { Button } from '@/components/ui/button';

/** Unknown route inside the app shell: localised message and a way back to the dashboard. */
export function NotFoundPage() {
  const { t } = useTranslation('common');
  return (
    <Page header={<PageHeader title={t('notFoundPage.title')} />}>
      <EmptyState
        title={t('notFoundPage.heading')}
        description={t('notFoundPage.description')}
        action={
          <Button asChild>
            <Link to="/">{t('notFoundPage.backToDashboard')}</Link>
          </Button>
        }
      />
    </Page>
  );
}
