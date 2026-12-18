import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';
import { AppLayout } from '@/components/app-layout';
import { Button } from '@/components/ui/button';
import { useMe } from '@/features/auth/use-me';

/**
 * Layout for the public `/cli` guide.
 *
 * Signed-in users get the real application shell (top bar, navigation, user
 * menu); signed-out visitors keep the same guide in a standalone page. The
 * guide stays public: no guard redirects to the login page, and only a
 * confirmed authenticated response mounts the app shell. A failed auth query
 * is reported as an error instead of being shown as a signed-out page, so a
 * stale cached identity never displays the private navigation.
 */
export function CliGuideRoute() {
  const me = useMe();
  const { t } = useTranslation('common');
  if (me.isPending)
    return (
      <main className="mx-auto max-w-3xl px-4 py-6 md:px-6 md:py-8">
        <p role="status">{t('loading')}</p>
      </main>
    );
  if (me.isError)
    return (
      <main className="mx-auto max-w-3xl space-y-2 px-4 py-6 md:px-6 md:py-8">
        <div role="alert">
          <p>{t('errors.INTERNAL_ERROR')}</p>
          <Button onClick={() => void me.refetch()}>{t('retry')}</Button>
        </div>
      </main>
    );
  if (me.data) return <AppLayout />;
  return (
    <main className="mx-auto max-w-3xl px-4 py-6 md:px-6 md:py-8">
      <Outlet />
    </main>
  );
}
