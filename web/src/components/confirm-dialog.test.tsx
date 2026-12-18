import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { ApiClientError } from '@/lib/api';
import { ConfirmDialog } from './confirm-dialog';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount(props: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) {
  const onConfirm = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      title="Delete note?"
      description="The note is removed."
      actionLabel="Delete note"
      onConfirm={onConfirm}
      {...props}
    />,
  );
  return { onConfirm, onOpenChange };
}

it('names the object, offers Cancel and a verb button, and does not close itself on confirm', () => {
  const { onConfirm, onOpenChange } = mount();
  expect(screen.getByRole('alertdialog', { name: 'Delete note?' })).toHaveTextContent(
    'The note is removed.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete note' }));
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(onOpenChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('disables both buttons while pending and shows the translated API error', () => {
  mount({ pending: true, error: new ApiClientError('FORBIDDEN', 403) });
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Delete note' })).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'You do not have permission for this action.',
  );
});

it('stays destructive by default; the default variant adds a secondary answer and can disable the action', () => {
  const secondary = vi.fn();
  mount();
  expect(screen.getByRole('button', { name: 'Delete note' })).toHaveAttribute(
    'data-variant',
    'destructive',
  );
  cleanup();
  const { onConfirm } = mount({
    variant: 'default',
    actionDisabled: true,
    secondaryAction: { label: 'No', onClick: secondary },
  });
  const action = screen.getByRole('button', { name: 'Delete note' });
  expect(action).toHaveAttribute('data-variant', 'default');
  expect(action).toBeDisabled();
  fireEvent.click(action);
  expect(onConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'No' }));
  expect(secondary).toHaveBeenCalledOnce();
});

it('Escape closes it by default, never while pending, and onEscapeKeyDown can take it over', () => {
  const escape = () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  const first = mount();
  escape();
  expect(first.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  cleanup();
  const pending = mount({ pending: true });
  escape();
  expect(pending.onOpenChange).not.toHaveBeenCalled();
  cleanup();
  const seen = vi.fn();
  const observed = mount({ onEscapeKeyDown: seen });
  escape();
  expect(seen).toHaveBeenCalledOnce();
  expect(observed.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  cleanup();
  const handled = vi.fn((event: KeyboardEvent) => event.preventDefault());
  const taken = mount({ onEscapeKeyDown: handled });
  escape();
  expect(handled).toHaveBeenCalledOnce();
  expect(taken.onOpenChange).not.toHaveBeenCalled();
  expect(screen.getByRole('alertdialog', { name: 'Delete note?' })).toBeInTheDocument();
});

it('ignores outside clicks by default; the opt-in closes like Cancel, never while pending', async () => {
  const overlay = () => document.querySelector<HTMLElement>('[data-slot="alert-dialog-overlay"]')!;
  // Radix registers its outside-press listener a macrotask after mounting; each press waits for
  // that registration, so it reaches both Radix and the overlay click handler.
  const listeners = new Set<EventListenerOrEventListenerObject>();
  const { addEventListener, removeEventListener } = document;
  vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
    if (type === 'pointerdown' && listener) listeners.add(listener);
    addEventListener.call(document, type, listener, options);
  });
  vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (type === 'pointerdown' && listener) listeners.delete(listener);
    removeEventListener.call(document, type, listener, options);
  });
  const unrelated = listeners.size;
  const pressOverlay = async () => {
    await waitFor(() => expect(listeners.size).toBe(unrelated + 1));
    fireEvent.pointerDown(overlay());
    fireEvent.click(overlay());
  };
  const plain = mount();
  await pressOverlay();
  expect(plain.onOpenChange).not.toHaveBeenCalled();
  expect(screen.getByRole('alertdialog', { name: 'Delete note?' })).toBeInTheDocument();
  cleanup();
  const optIn = mount({ dismissOnOverlayClick: true });
  fireEvent.click(screen.getByRole('alertdialog'));
  expect(optIn.onOpenChange).not.toHaveBeenCalled();
  await pressOverlay();
  expect(optIn.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  expect(optIn.onConfirm).not.toHaveBeenCalled();
  cleanup();
  const pending = mount({ dismissOnOverlayClick: true, pending: true });
  await pressOverlay();
  expect(pending.onOpenChange).not.toHaveBeenCalled();
  expect(screen.getByRole('alertdialog', { name: 'Delete note?' })).toBeInTheDocument();
});
