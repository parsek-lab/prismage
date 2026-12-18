import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

export function useCopyId(id: string) {
  const { t } = useTranslation('common');
  return async () => {
    try {
      await navigator.clipboard.writeText(id);
      toast.success(t('idCopied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  };
}
