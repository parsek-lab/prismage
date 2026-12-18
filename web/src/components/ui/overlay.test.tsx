import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  MODAL_OVERLAY_CLASS,
} from './dialog';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from './sheet';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from './alert-dialog';

afterEach(cleanup);

it.each([
  {
    slot: 'dialog',
    role: 'dialog',
    surface: (
      <Dialog open>
        <DialogContent>
          <DialogTitle>Dialog title</DialogTitle>
          <DialogDescription>Dialog description</DialogDescription>
        </DialogContent>
      </Dialog>
    ),
  },
  {
    slot: 'sheet',
    role: 'dialog',
    surface: (
      <Sheet open>
        <SheetContent>
          <SheetTitle>Sheet title</SheetTitle>
          <SheetDescription>Sheet description</SheetDescription>
        </SheetContent>
      </Sheet>
    ),
  },
  {
    slot: 'alert-dialog',
    role: 'alertdialog',
    surface: (
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>Alert title</AlertDialogTitle>
          <AlertDialogDescription>Alert description</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>
    ),
  },
])('$slot renders one shared backdrop before its visible content', ({ slot, role, surface }) => {
  render(surface);

  const overlays = document.querySelectorAll('[data-slot$="-overlay"]');
  expect(overlays).toHaveLength(1);
  const overlay = overlays.item(0);
  expect(overlay).toHaveAttribute('data-slot', `${slot}-overlay`);
  expect(overlay).toHaveClass(...MODAL_OVERLAY_CLASS.split(' '));
  expect(overlay).toHaveClass('bg-foreground/20', 'supports-backdrop-filter:backdrop-blur-sm');
  expect(overlay).not.toHaveClass('bg-black/10');

  const content = screen.getByRole(role);
  expect(content).toBeVisible();
  expect(content).toHaveAttribute('data-slot', `${slot}-content`);
  expect(content).toHaveClass('z-50');
  expect(overlay.nextElementSibling).toBe(content);
});

/**
 * The close control sits at `top-2 right-2` over the content, so a long asset or task name used to
 * run under it (measured title/close overlap in the asset details, preview and move dialogs).
 * The shared title must keep space on its right, wrap long unbroken names, and use a read-able
 * multi-line leading instead of `leading-none`.
 */
it('keeps dialog titles clear of the close control and readable on several lines', () => {
  render(
    <Dialog open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Master_Services_Agreement_v7_redlined_by_legal_FINAL(2).pdf</DialogTitle>
          <DialogDescription>Asset details</DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>,
  );
  const title = document.querySelector('[data-slot="dialog-title"]')!;
  expect(document.querySelector('[data-slot="dialog-header"]')).toHaveClass('min-w-0');
  expect(title).toHaveClass('me-8', 'min-w-0', 'leading-snug', 'break-words');
  expect(title).not.toHaveClass('leading-none');
  expect(title).not.toHaveClass('truncate');
  // The close control stays rendered, focusable and after the title in the same dialog.
  const close = document.querySelector('[data-slot="dialog-content"] [data-slot="dialog-close"]');
  expect(close).toBeInTheDocument();
  expect(close).toHaveAccessibleName('Close');
});
