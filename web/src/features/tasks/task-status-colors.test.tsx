import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TaskStatus } from 'shared';
import '@/i18n';
import { TaskStatusBadge } from './task-status-badge';
import { TaskStatusFilter } from './task-status-filter';
import { TaskStatusSelect } from './task-selects';
import { TASK_STATUS_CLASS, TASK_STATUS_SWATCH } from './status-classes';

afterEach(cleanup);

const LABEL: Record<TaskStatus, string> = {
  todo: 'To do',
  doing: 'Doing',
  blocked: 'Blocked',
  done: 'Done',
  archived: 'Archived',
};
const STATUSES = Object.keys(LABEL) as TaskStatus[];

it.each(STATUSES)('gives the %s badge its own task status colour', (status) => {
  render(<TaskStatusBadge status={status} />);
  const badge = screen.getByText(LABEL[status]).closest('[data-slot="badge"]');
  expect(badge).toHaveAttribute('data-status', status);
  expect(badge).toHaveClass(`text-task-status-${status}`, `bg-task-status-${status}-bg`);
  // The name stays visible: colour is never the only label.
  expect(badge).toHaveTextContent(LABEL[status]);
});

it.each(STATUSES)('gives the %s task status select the default shared colour', (status) => {
  render(
    <TaskStatusSelect
      value={status}
      disabled={false}
      onChange={vi.fn()}
      trigger={{
        id: `status-${status}`,
        'aria-label': 'Task status',
        size: 'sm',
        className: 'w-full',
      }}
    />,
  );
  const trigger = screen.getByRole('combobox', { name: 'Task status' });
  expect(trigger).toHaveAttribute('id', `status-${status}`);
  expect(trigger).toHaveClass(
    'w-full',
    `bg-task-status-${status}-bg`,
    `text-task-status-${status}`,
  );
  // Every status keeps its own palette, never a generic trigger colour.
  for (const other of STATUSES.filter((item) => item !== status))
    expect(trigger).not.toHaveClass(`text-task-status-${other}`);
});

it('disables the task status select and still colours it when callers ask', () => {
  render(
    <TaskStatusSelect
      value="done"
      disabled
      onChange={vi.fn()}
      trigger={{ 'aria-label': 'Task status' }}
    />,
  );
  const trigger = screen.getByRole('combobox', { name: 'Task status' });
  expect(trigger).toBeDisabled();
  expect(trigger).toHaveClass('text-task-status-done', 'bg-task-status-done-bg');
});

it.each(STATUSES)('uses the shared mapping for the %s status filter swatch', async (status) => {
  function Harness() {
    const [value, setValue] = useState<TaskStatus[]>(STATUSES);
    return <TaskStatusFilter value={value} onChange={setValue} />;
  }
  render(<Harness />);
  fireEvent.keyDown(screen.getByRole('button', { name: /^Status:/ }), { key: 'Enter' });
  const item = await screen.findByRole('menuitemcheckbox', {
    name: new RegExp(`^${LABEL[status]}`),
  });
  const swatch = [...item.querySelectorAll('span')].find((el) =>
    el.className.includes('bg-task-status-'),
  );
  expect(swatch).toHaveClass(TASK_STATUS_SWATCH[status]);
});

it('keeps five distinct task status palettes, separate from the project status tokens', () => {
  expect(Object.keys(TASK_STATUS_CLASS).sort()).toEqual([...STATUSES].sort());
  expect(new Set(STATUSES.map((status) => TASK_STATUS_SWATCH[status])).size).toBe(5);
  for (const status of STATUSES) {
    expect(TASK_STATUS_CLASS[status]).toContain(`text-task-status-${status}`);
    for (const other of STATUSES.filter((item) => item !== status))
      expect(TASK_STATUS_CLASS[status]).not.toContain(`task-status-${other}`);
    // Project status tokens keep their own meaning.
    expect(TASK_STATUS_CLASS[status]).not.toMatch(/\b(bg|text|border)-status-/);
  }
});
