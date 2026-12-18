import { Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** Inherited access is the default and shows nothing. */
export function TeamOverrideMarker() {
  const { t } = useTranslation('common');
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Lock className="size-3" aria-hidden="true" />
      {t('teamOverride')}
    </span>
  );
}
