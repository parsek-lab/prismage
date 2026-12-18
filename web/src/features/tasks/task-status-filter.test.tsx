import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TaskStatus } from 'shared';
import '@/i18n';
import { TaskStatusFilter } from './task-status-filter';

afterEach(cleanup);

function Harness({ initial = ['todo', 'doing', 'blocked'] }: { initial?: TaskStatus[] }) {
  const [value, setValue] = useState<TaskStatus[]>(initial);
  return (
    <TaskStatusFilter
      value={value}
      onChange={(next) => {
        calls.push(next);
        setValue(next);
      }}
    />
  );
}
let calls: TaskStatus[][] = [];
const trigger = () => screen.getByRole('button', { name: /^Status:/ });
const open = () => fireEvent.keyDown(trigger(), { key: 'Enter' });
const item = (name: string) =>
  screen.getByRole('menuitemcheckbox', { name: new RegExp(`^${name}`) });
const renderFilter = (initial?: TaskStatus[]) => {
  calls = [];
  return render(<Harness initial={initial} />);
};

it('summarizes the selection in the trigger and highlights a non-default one', () => {
  const { unmount } = renderFilter();
  expect(trigger()).toHaveTextContent('Status: To do, Doing, Blocked');
  expect(trigger()).not.toHaveClass('border-primary');
  unmount();
  renderFilter(['todo', 'doing', 'archived']);
  expect(trigger()).toHaveTextContent('Status: To do, Doing, Archived');
  expect(trigger()).toHaveClass('border-primary');
  cleanup();
  renderFilter(['todo', 'doing', 'blocked', 'done', 'archived']);
  expect(trigger()).toHaveTextContent('Status: All statuses');
});

it('opens with Enter on five checkbox items in a fixed order', async () => {
  renderFilter();
  open();
  const items = await screen.findAllByRole('menuitemcheckbox');
  expect(items.map((el) => el.textContent?.replace(/default$/, ''))).toEqual([
    'To do',
    'Doing',
    'Blocked',
    'Done',
    'Archived',
  ]);
  expect(items.map((el) => el.getAttribute('aria-checked'))).toEqual([
    'true',
    'true',
    'true',
    'false',
    'false',
  ]);
  expect(screen.getByText('3 of 5 selected')).toBeInTheDocument();
  expect(screen.getAllByText('default')).toHaveLength(3);
});

it('toggles with the keyboard and keeps the menu open', async () => {
  renderFilter();
  open();
  const done = await screen.findByRole('menuitemcheckbox', { name: /^Done/ });
  done.focus();
  fireEvent.keyDown(done, { key: ' ' });
  await waitFor(() => expect(calls).toEqual([['todo', 'doing', 'blocked', 'done']]));
  expect(screen.getByRole('menu')).toBeVisible();
  expect(item('Done')).toHaveAttribute('aria-checked', 'true');
});

it('refuses to uncheck the last status and explains why', async () => {
  renderFilter(['done']);
  open();
  const done = await screen.findByRole('menuitemcheckbox', { name: /^Done/ });
  expect(done).toHaveAttribute('aria-disabled', 'true');
  const hint = screen.getByText('At least one status stays selected.');
  expect(done).toHaveAttribute('aria-describedby', hint.id);
  fireEvent.click(done);
  expect(calls).toEqual([]);
  expect(item('Done')).toHaveAttribute('aria-checked', 'true');
  // Another status can be checked, which lifts the restriction and removes the hint.
  fireEvent.click(item('To do'));
  expect(calls).toEqual([['todo', 'done']]);
  expect(screen.queryByText('At least one status stays selected.')).not.toBeInTheDocument();
  expect(done).not.toHaveAttribute('aria-disabled');
});

it('resets to To do + Doing + Blocked, disabled at the default, and closes the menu', async () => {
  renderFilter();
  open();
  expect(
    await screen.findByRole('menuitem', { name: 'Reset to To do + Doing + Blocked' }),
  ).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(item('Archived'));
  const reset = screen.getByRole('menuitem', { name: 'Reset to To do + Doing + Blocked' });
  expect(reset).not.toHaveAttribute('aria-disabled');
  fireEvent.click(reset);
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  expect(calls.at(-1)).toEqual(['todo', 'doing', 'blocked']);
  expect(trigger()).toHaveTextContent('Status: To do, Doing, Blocked');
});

it('returns focus to the trigger on Escape', async () => {
  renderFilter();
  open();
  fireEvent.keyDown(await screen.findByRole('menu'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  expect(trigger()).toHaveFocus();
  vi.restoreAllMocks();
});
