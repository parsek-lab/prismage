import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiErrorMessage } from '@/components/api-error';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

/**
 * Confirmation for a destructive action: title names the object, one-line consequence,
 * Cancel (focused first) and a verb button. The parent closes it on success. A non-destructive
 * question uses `variant="default"`; `secondaryAction` adds a second answer next to Cancel.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  actionLabel,
  onConfirm,
  pending = false,
  error,
  children,
  variant = 'destructive',
  actionDisabled = false,
  secondaryAction,
  onEscapeKeyDown,
  dismissOnOverlayClick = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  actionLabel: string;
  onConfirm: () => void;
  pending?: boolean;
  error?: unknown;
  children?: ReactNode;
  variant?: 'destructive' | 'default';
  actionDisabled?: boolean;
  secondaryAction?: { label: string; onClick: () => void };
  /** Runs before the default Escape dismissal; `preventDefault()` skips it. */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** Opt-in: an outside click closes through `onOpenChange`, like Cancel; never while pending. */
  dismissOnOverlayClick?: boolean;
}) {
  const { t } = useTranslation('common');
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <AlertDialogContent
        onEscapeKeyDown={onEscapeKeyDown}
        onOverlayClick={dismissOnOverlayClick ? () => !pending && onOpenChange(false) : undefined}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        <ApiErrorMessage error={error} />
        <AlertDialogFooter className="sm:flex-wrap">
          <AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
          {secondaryAction && (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={secondaryAction.onClick}
            >
              {secondaryAction.label}
            </Button>
          )}
          <AlertDialogAction
            variant={variant}
            disabled={pending || actionDisabled}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {actionLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
