import { Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCopyId } from '@/components/use-copy-id';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

export function CopyId({ id, show = false }: { id: string; show?: boolean }) {
  const { t } = useTranslation('common');
  const copy = useCopyId(id);
  return (
    <span className="inline-flex items-center gap-2">
      {show && <code className="break-all font-mono text-xs text-muted-foreground">{id}</code>}
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('copyId')}
              onClick={() => void copy()}
            >
              <Copy />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t('copyId')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </span>
  );
}
