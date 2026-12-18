import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { AssigneePicker, type AssigneeUser } from './task-selects';

afterEach(cleanup);

const carlo: AssigneeUser = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Carlo',
  email: 'carlo@example.com',
  avatarUrl: null,
};

const giorgio: AssigneeUser = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Giorgio',
  email: 'service-22222222-2222-4222-8222-222222222222@agents.invalid',
  avatarUrl: null,
  isService: true,
};

/** A person whose label is long enough to truncate even in the wider popup. */
const longName: AssigneeUser = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Alexandria-Cassandra Montgomery-Fitzgerald',
  email: 'alexandria-cassandra.montgomery-fitzgerald@example.com',
  avatarUrl: null,
};

const users = [carlo, giorgio, longName];

function renderPicker(overrides: Partial<Parameters<typeof AssigneePicker>[0]> = {}) {
  const onChange = vi.fn();
  const view = () =>
    render(
      <AssigneePicker
        assignee={carlo}
        users={users}
        editable
        pending={false}
        label="Assignee for Ship release notes"
        onChange={onChange}
        {...overrides}
      />,
    );
  return { onChange, ...view() };
}

const trigger = () => screen.getByRole('button', { name: 'Assignee for Ship release notes' });
const openPicker = () => fireEvent.pointerDown(trigger());
const content = () => document.querySelector('[data-slot="dropdown-menu-content"]');
const options = () => screen.getAllByRole('menuitemradio');

it('lists every identity with its name and badges only the service agent', async () => {
  renderPicker();
  openPicker();
  await waitFor(() => expect(options()).toHaveLength(users.length + 1));
  // Avatar initials are decorative; the accessible name is the label plus the Agent badge.
  for (const text of ['Carlo', 'Giorgio', 'Alexandria-Cassandra Montgomery-Fitzgerald'])
    expect(screen.getByText(text)).toBeInTheDocument();
  const names = [
    'Unassigned',
    'Carlo',
    // The badge text is part of the item name, separated only by layout.
    'GiorgioAgent',
    'Alexandria-Cassandra Montgomery-Fitzgerald',
  ];
  for (const name of names)
    expect(
      screen.getByRole('menuitemradio', { name: new RegExp(`^${name}$`) }),
    ).toBeInTheDocument();
  expect(screen.getAllByText('Agent')).toHaveLength(1);
});

it('keeps the long name in the DOM even when the layout truncates it', async () => {
  renderPicker();
  openPicker();
  const label = await screen.findByText('Alexandria-Cassandra Montgomery-Fitzgerald');
  // Visual ellipsis only: the text content and the accessible name stay complete.
  expect(label).toHaveClass('truncate');
  expect(label.textContent).toBe('Alexandria-Cassandra Montgomery-Fitzgerald');
  expect(
    screen.getByRole('menuitemradio', { name: /^Alexandria-Cassandra Montgomery-Fitzgerald$/ }),
  ).toBeInTheDocument();
});

it('sizes the popup wider than its compact trigger, capped to the viewport', async () => {
  renderPicker();
  // Outside elements are aria-hidden while the menu is open, so keep the trigger first.
  const compactTrigger = trigger();
  openPicker();
  await waitFor(() => expect(content()).not.toBeNull());
  const popup = content()!;
  // A concrete preferred width (18rem) that no longer follows the 24px avatar trigger, with a cap
  // that keeps it inside a 320px viewport.
  expect(popup).toHaveClass('w-72');
  expect(popup).toHaveClass('max-w-[calc(100vw-1rem)]');
  // No min-width may win over the viewport cap.
  expect(popup).toHaveClass('min-w-0');
  expect(popup).not.toHaveClass('min-w-44');
  expect(popup.className).not.toContain('radix-dropdown-menu-trigger-width');
  // The task row keeps its narrow trigger.
  expect(compactTrigger).toHaveClass('sm:size-6');
  expect(compactTrigger).not.toHaveClass('w-72');
});

it('gives the name the flexible track and pins avatar, badge and indicator', async () => {
  renderPicker();
  openPicker();
  const label = await screen.findByText('Giorgio');
  expect(label).toHaveClass('min-w-0', 'flex-1', 'truncate');
  const item = label.closest('[role="menuitemradio"]')!;
  expect(item.querySelector('[data-slot="avatar"]')).not.toBeNull();
  expect(item.querySelector('[data-slot="badge"]')).not.toBeNull();
  // The radio indicator reserves its own space through the item padding.
  expect(item).toHaveClass('pr-8');
});

it('reports the picked identity and the cleared choice', async () => {
  const { onChange } = renderPicker();
  openPicker();
  fireEvent.click(await screen.findByRole('menuitemradio', { name: /^Giorgio/ }));
  expect(onChange).toHaveBeenCalledWith(giorgio.id);

  openPicker();
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Unassigned' }));
  expect(onChange).toHaveBeenLastCalledWith(null);
});

it('selects from the keyboard', async () => {
  const { onChange } = renderPicker();
  trigger().focus();
  fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
  await screen.findByRole('menuitemradio', { name: /^Carlo$/ });
  // Opening focuses the first item; walking down reaches the agent and Enter picks it.
  await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^Unassigned$/));
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^Carlo$/));
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^GiorgioAgent$/));
  fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
  expect(onChange).toHaveBeenCalledWith(giorgio.id);
});

it('shows no control when the task is read-only or has nobody to pick', () => {
  const { unmount } = renderPicker({ editable: false });
  expect(screen.queryByRole('button', { name: 'Assignee for Ship release notes' })).toBeNull();
  expect(screen.getByRole('img', { name: 'Carlo' })).toBeInTheDocument();
  unmount();

  renderPicker({ users: [] });
  expect(screen.queryByRole('button', { name: 'Assignee for Ship release notes' })).toBeNull();
});

it('disables the trigger while the assignment is pending', () => {
  renderPicker({ pending: true });
  expect(trigger()).toBeDisabled();
});
