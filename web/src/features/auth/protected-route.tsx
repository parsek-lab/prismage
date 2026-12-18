import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import { useMe } from './use-me';
import { useAdminMode } from './admin-mode';

export function ProtectedRoute({ admin = false }: { admin?: boolean }) {
  const location = useLocation();
  const { t } = useTranslation('common');
  const me = useMe();
  const { enabled: adminMode } = useAdminMode();
  if (me.isPending) return <p role="status">{t('loading')}</p>;
  if (me.isError)
    return (
      <div role="alert">
        <p>{t('errors.INTERNAL_ERROR')}</p>
        <Button onClick={() => void me.refetch()}>{t('retry')}</Button>
      </div>
    );
  if (!me.data)
    return (
      <Navigate
        to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`}
        replace
      />
    );
  if (admin && !adminMode) return <Navigate to="/" replace />;
  return <Outlet />;
}
