import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { isAgent } from '@/lib/agent';

/** Marks a service identity wherever it appears as an actor; renders nothing for people. */
export function AgentBadge({ user }: { user: Parameters<typeof isAgent>[0] }) {
  const { t } = useTranslation('common');
  if (!isAgent(user)) return null;
  return (
    <Badge variant="secondary" className="shrink-0">
      {t('agent')}
    </Badge>
  );
}
