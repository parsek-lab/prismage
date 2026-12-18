import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiErrorMessage } from '@/components/api-error';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ApiClientError } from '@/lib/api';

export function AssetError({ error }: { error: unknown }) {
  const { t } = useTranslation('assets');
  if (
    error instanceof ApiClientError &&
    (error.code === 'BLOB_DELETE_FAILED' || error.code === 'INVALID_COVER')
  )
    return (
      <Alert variant="destructive">
        <CircleAlert aria-hidden="true" />
        <AlertDescription>
          {t(error.code === 'INVALID_COVER' ? 'coverLinkFailed' : 'blobDeleteFailed')}
        </AlertDescription>
      </Alert>
    );
  return <ApiErrorMessage error={error} />;
}
