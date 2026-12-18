import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { PRIVATE_TEAM_NAME, type TeamGrant } from 'shared';
import { TeamAccessControl, type TeamOption } from './team-access-control';

const teams: TeamOption[] = [
  { id: 'a', name: 'Alpha', level: 'write' },
  { id: 'b', name: 'Beta', level: 'read' },
];
const inherited: TeamGrant[] = [
  { teamId: 'a', level: 'write' },
  { teamId: 'b', level: 'read' },
];
function Harness({ initial, spy }: { initial: TeamGrant[]; spy?: (value: TeamGrant[]) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <TeamAccessControl
      teams={teams}
      value={value}
      onChange={(next) => {
        setValue(next);
        spy?.(next);
      }}
    />
  );
}
afterEach(cleanup);

it('always lists every team as a checkbox, for all or no teams', () => {
  render(<Harness initial={inherited} />);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
  expect(screen.getByRole('combobox', { name: 'Access for Beta' })).toHaveTextContent('Read only');
  cleanup();
  render(<Harness initial={[]} />);
  expect(screen.getByRole('checkbox', { name: 'Alpha' })).not.toBeChecked();
});
it('shows the list for a partial selection or a changed level', () => {
  render(<Harness initial={[{ teamId: 'a', level: 'write' }]} />);
  expect(screen.getByRole('checkbox', { name: 'Beta' })).not.toBeChecked();
  cleanup();
  render(<Harness initial={[{ ...inherited[0]! }, { teamId: 'b', level: 'write' }]} />);
  expect(screen.getByRole('checkbox', { name: 'Beta' })).toBeChecked();
});
it('starts a checked team at its default level', () => {
  const spy = vi.fn();
  render(<Harness initial={[{ teamId: 'a', level: 'write' }]} spy={spy} />);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Beta' }));
  expect(spy).toHaveBeenLastCalledWith(inherited);
  expect(screen.getByRole('checkbox', { name: 'Beta' })).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Beta' }));
  expect(spy).toHaveBeenLastCalledWith([]);
  expect(screen.getByRole('checkbox', { name: 'Alpha' })).toBeInTheDocument();
});
it('locks a private team to Can edit', () => {
  const spy = vi.fn();
  render(
    <TeamAccessControl
      teams={[{ id: 'p', name: PRIVATE_TEAM_NAME, level: 'read' }]}
      value={[]}
      onChange={spy}
    />,
  );
  fireEvent.click(screen.getByRole('checkbox', { name: 'Private team' }));
  expect(spy).toHaveBeenLastCalledWith([{ teamId: 'p', level: 'write' }]);
  cleanup();
  render(
    <TeamAccessControl
      teams={[{ id: 'p', name: PRIVATE_TEAM_NAME }]}
      value={[{ teamId: 'p', level: 'write' }]}
      onChange={spy}
    />,
  );
  const select = screen.getByRole('combobox', { name: 'Access for Private team' });
  expect(select).toBeDisabled();
  expect(select).toHaveTextContent('Can edit');
});
it('names the owner of a private team in the label and the level control', () => {
  const spy = vi.fn();
  render(
    <TeamAccessControl
      teams={[{ id: 'p', name: PRIVATE_TEAM_NAME, ownerName: 'Ada Lovelace', level: 'write' }]}
      value={[{ teamId: 'p', level: 'write' }]}
      onChange={spy}
    />,
  );
  expect(screen.getByRole('checkbox', { name: 'Ada Lovelace team (private)' })).toBeChecked();
  const select = screen.getByRole('combobox', { name: 'Access for Ada Lovelace team (private)' });
  // A private team keeps a write-only level even when the owner label changed.
  expect(select).toBeDisabled();
  expect(select).toHaveTextContent('Can edit');
});
it('shows markup and Unicode owner names as plain escaped text', () => {
  const name = '<img src=x> Zoë 名前';
  render(
    <TeamAccessControl
      teams={[{ id: 'p', name: PRIVATE_TEAM_NAME, ownerName: name }]}
      value={[]}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByRole('checkbox', { name: `${name} team (private)` })).toBeInTheDocument();
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.getByText(`${name} team (private)`).textContent).toBe(`${name} team (private)`);
});
it('falls back to the generic private label when the response has no owner name', () => {
  render(
    <TeamAccessControl
      teams={[{ id: 'p', name: PRIVATE_TEAM_NAME, ownerName: null, level: 'write' }]}
      value={[]}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByRole('checkbox', { name: 'Private team' })).toBeInTheDocument();
  expect(screen.queryByText(/__private__/)).toBeNull();
  expect(screen.queryByText(/undefined/)).toBeNull();
});
