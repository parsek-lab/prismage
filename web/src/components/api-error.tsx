import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ApiClientError } from '@/lib/api';

export function ApiErrorMessage({ error }: { error: unknown }) {
  const { t } = useTranslation('common');
  if (!error) return null;
  return (
    <Alert variant="destructive">
      <CircleAlert aria-hidden="true" />
      <AlertDescription>
        {t(`errors.${error instanceof ApiClientError ? error.code : 'INTERNAL_ERROR'}`)}
      </AlertDescription>
    </Alert>
  );
}
