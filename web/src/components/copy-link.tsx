import { Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCopyLink } from '@/components/use-copy-link';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

/** Copies the absolute URL of `path` (an app path such as `/projects/<id>?tab=notes`). */
export function CopyLink({ path }: { path: string }) {
  const { t } = useTranslation('common');
  const copy = useCopyLink(path);
  return (
    <span className="inline-flex items-center gap-2">
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('copyLink')}
              onClick={() => void copy()}
            >
              <Copy />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t('copyLink')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </span>
  );
}
