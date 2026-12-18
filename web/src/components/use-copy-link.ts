import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

export function useCopyLink(path: string) {
  const { t } = useTranslation('common');
  return async () => {
    try {
      await navigator.clipboard.writeText(new URL(path, window.location.origin).href);
      toast.success(t('linkCopied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  };
}
