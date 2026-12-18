import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { TaskStatusSelect } from './task-selects';

// jsdom has no scrollIntoView; Radix Select scrolls the selected option into view on open.
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

const mount = (onChange = vi.fn(), disabled = false) =>
  render(
    <TaskStatusSelect
      value="todo"
      disabled={disabled}
      onChange={onChange}
      trigger={{ 'aria-label': 'Status for Write docs', size: 'sm' }}
    />,
  );

it('shows the status as a closed combobox without mounting the Select', () => {
  const { container } = mount();
  const trigger = screen.getByRole('combobox', { name: 'Status for Write docs' });
  expect(trigger).toHaveTextContent('To do');
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(trigger).toHaveAttribute('data-size', 'sm');
  // Radix renders a hidden native select for forms; the stand-in does not.
  expect(container.querySelector('select')).toBeNull();
});

it('opens the options on click and reports the choice', async () => {
  const onChange = vi.fn();
  mount(onChange);
  fireEvent.click(screen.getByRole('combobox', { name: 'Status for Write docs' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Doing' }));
  expect(onChange).toHaveBeenCalledWith('doing');
});

it('opens the options from the keyboard', async () => {
  mount();
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Status for Write docs' }), {
    key: 'Enter',
  });
  expect(await screen.findByRole('listbox')).toBeInTheDocument();
});

it('stays closed while disabled', () => {
  mount(vi.fn(), true);
  const trigger = screen.getByRole('combobox', { name: 'Status for Write docs' });
  expect(trigger).toBeDisabled();
  fireEvent.click(trigger);
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('gives focus back after the save that disabled it', () => {
  const props = { value: 'todo', onChange: vi.fn(), trigger: { 'aria-label': 'Status' } } as const;
  const { rerender } = render(<TaskStatusSelect {...props} disabled={false} />);
  const trigger = screen.getByRole('combobox', { name: 'Status' });
  trigger.focus();
  rerender(<TaskStatusSelect {...props} disabled />);
  // jsdom keeps focus on disabled buttons; browsers move it to the body.
  trigger.blur();
  rerender(<TaskStatusSelect {...props} disabled={false} />);
  expect(trigger).toHaveFocus();
});

it('leaves focus alone when the user moved on during the save', () => {
  const props = { value: 'todo', onChange: vi.fn(), trigger: { 'aria-label': 'Status' } } as const;
  const { rerender } = render(
    <>
      <TaskStatusSelect {...props} disabled={false} />
      <input aria-label="Elsewhere" />
    </>,
  );
  screen.getByRole('combobox', { name: 'Status' }).focus();
  rerender(
    <>
      <TaskStatusSelect {...props} disabled />
      <input aria-label="Elsewhere" />
    </>,
  );
  const elsewhere = screen.getByRole('textbox', { name: 'Elsewhere' });
  elsewhere.focus();
  rerender(
    <>
      <TaskStatusSelect {...props} disabled={false} />
      <input aria-label="Elsewhere" />
    </>,
  );
  expect(elsewhere).toHaveFocus();
});

it('gives focus back after a pick even when the Select returns it late', async () => {
  const props = { value: 'todo', onChange: vi.fn(), trigger: { 'aria-label': 'Status' } } as const;
  const { rerender } = render(<TaskStatusSelect {...props} disabled={false} />);
  fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Doing' }));
  // The save disables the trigger before it ever regains focus.
  (document.activeElement as HTMLElement | null)?.blur();
  rerender(<TaskStatusSelect {...props} disabled />);
  rerender(<TaskStatusSelect {...props} disabled={false} />);
  expect(screen.getByRole('combobox', { name: 'Status' })).toHaveFocus();
});
