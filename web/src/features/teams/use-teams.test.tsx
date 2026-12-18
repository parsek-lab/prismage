import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { PRIVATE_TEAM_NAME, type ProjectTeam, type Team } from 'shared';
import '@/i18n';
import { useTeamName, withCurrentTeams } from './use-teams';

it('keeps a normal team name exactly as stored, whatever owner name came along', () => {
  const { result } = renderHook(() => useTeamName());
  expect(result.current({ name: 'Alpha', ownerName: null })).toBe('Alpha');
  expect(result.current({ name: 'Alpha' })).toBe('Alpha');
});

it('labels a private team with its owner name', () => {
  const { result } = renderHook(() => useTeamName());
  expect(result.current({ name: PRIVATE_TEAM_NAME, ownerName: 'Ada Lovelace' })).toBe(
    'Ada Lovelace team (private)',
  );
});

it('falls back to the generic label when the owner name is missing or blank', () => {
  const { result } = renderHook(() => useTeamName());
  for (const team of [
    { name: PRIVATE_TEAM_NAME },
    { name: PRIVATE_TEAM_NAME, ownerName: null },
    { name: PRIVATE_TEAM_NAME, ownerName: '   ' },
  ]) {
    expect(result.current(team)).toBe('Private team');
  }
});

it('keeps the owner name and level of a current project team when merging the directory', () => {
  const directory: Team[] = [{ id: 'a', name: 'Alpha', ownerName: null }];
  const current: ProjectTeam[] = [
    { id: 'a', name: 'Alpha', ownerName: null, level: 'read' },
    { id: 'p', name: PRIVATE_TEAM_NAME, ownerName: 'Ada Lovelace', level: 'write' },
  ];
  const merged = withCurrentTeams(directory, current);
  expect(merged.map((team) => team.id)).toEqual(['a', 'p']);
  const foreign = merged.find((team) => team.id === 'p')!;
  // The already-granted foreign team is kept, with its owner label and level, not re-added.
  expect(foreign.ownerName).toBe('Ada Lovelace');
  expect((foreign as ProjectTeam).level).toBe('write');
});
