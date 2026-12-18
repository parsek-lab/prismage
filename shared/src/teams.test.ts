import { describe, expect, it } from 'vitest';
import {
  PRIVATE_TEAM_NAME,
  adminTeamSchema,
  projectTeamSchema,
  teamSchema,
  teamsSchema,
} from './teams';

const id = '00000000-0000-4000-8000-000000000001';
const person = {
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Ada Lovelace',
  email: 'ada@test.invalid',
  avatarUrl: null,
};

describe('team owner display name', () => {
  it('keeps the stored name and accepts an explicit null owner name', () => {
    expect(teamSchema.parse({ id, name: 'Alpha', ownerName: null })).toEqual({
      id,
      name: 'Alpha',
      ownerName: null,
    });
  });

  it('defaults a missing owner name to null, so an older server still parses', () => {
    expect(teamSchema.parse({ id, name: 'Alpha' })).toEqual({ id, name: 'Alpha', ownerName: null });
    expect(teamsSchema.parse({ items: [{ id, name: 'Alpha' }] }).items[0]!.ownerName).toBeNull();
  });

  it('never rewrites the stored private name into the owner name', () => {
    const parsed = projectTeamSchema.parse({
      id,
      name: PRIVATE_TEAM_NAME,
      ownerName: 'Ada Lovelace',
      level: 'write',
    });
    expect(parsed.name).toBe(PRIVATE_TEAM_NAME);
    expect(parsed.ownerName).toBe('Ada Lovelace');
  });

  it('keeps the administrative owner and member metadata alongside the display name', () => {
    const parsed = adminTeamSchema.parse({
      id,
      name: PRIVATE_TEAM_NAME,
      ownerName: 'Ada Lovelace',
      createdAt: '2026-01-01T00:00:00.000Z',
      owner: person,
      members: [person],
    });
    expect(parsed.owner).toEqual(person);
    expect(parsed.members).toEqual([person]);
    expect(parsed.ownerName).toBe('Ada Lovelace');
  });

  it('rejects unknown team fields, keeping the directory projection closed', () => {
    expect(teamSchema.safeParse({ id, name: 'Alpha', owner: person }).success).toBe(false);
  });
});
