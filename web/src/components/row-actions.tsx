import type { ReactNode } from 'react';
import { MoreHorizontal, MoreVertical } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCopyId } from '@/components/use-copy-id';
import { useCopyLink } from '@/components/use-copy-link';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** `MoreHorizontal` (or `MoreVertical`) menu for the third and destructive row actions. */
export function RowActions({
  name,
  id,
  copyIdLabel,
  linkPath,
  vertical = false,
  children,
}: {
  name: string;
  /** When set, the menu offers a copy action for this UUID. */
  id?: string;
  /** Localized label identifying the copied entity; defaults to "Copy ID". */
  copyIdLabel?: string;
  /** When set, the menu offers with "Copy link" to this app path. */
  linkPath?: string;
  /** Vertical dots, for menus stacked under another icon button. */
  vertical?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation('common');
  const copyId = useCopyId(id ?? '');
  const copyLink = useCopyLink(linkPath ?? '');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-11 sm:size-8"
          aria-label={t('rowActions', { name })}
        >
          {vertical ? <MoreVertical /> : <MoreHorizontal />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {id && (
          <DropdownMenuItem onSelect={() => void copyId()}>
            {copyIdLabel ?? t('copyId')}
          </DropdownMenuItem>
        )}
        {linkPath && (
          <DropdownMenuItem onSelect={() => void copyLink()}>{t('copyLink')}</DropdownMenuItem>
        )}
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
