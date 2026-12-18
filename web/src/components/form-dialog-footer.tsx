import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { DialogClose, DialogFooter } from '@/components/ui/dialog';

export function FormDialogFooter({
  disabled,
  children,
}: {
  disabled: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation('common');
  return (
    <DialogFooter>
      <DialogClose asChild>
        <Button type="button" variant="outline">
          {t('cancel')}
        </Button>
      </DialogClose>
      <Button type="submit" disabled={disabled}>
        {children}
      </Button>
    </DialogFooter>
  );
}
