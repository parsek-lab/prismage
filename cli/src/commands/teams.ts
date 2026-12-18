import { teamListQuerySchema, type TeamGrantInput } from 'shared';
import { querySuffix } from '../query';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';

export function parseTeams(values: string[] = []): TeamGrantInput[] {
  return values.map((value) => {
    const [teamId, level, ...extra] = value.split(':');
    if (extra.length || !teamId || level === '')
      throw new CliError('Expected <teamId>[:read|write].');
    return { teamId, level: (level ?? 'write') as TeamGrantInput['level'] };
  });
}

export const ITEM_TEAM_FLAGS = ['teams', 'inherit-teams', 'clear-teams'];

/** The `teams` field of an item update; empty when neither flag is passed. */
export function itemTeams(v: Args['values']) {
  if ([v.teams !== undefined, !!v['inherit-teams'], !!v['clear-teams']].filter(Boolean).length > 1)
    throw new CliError('Pass only one of --teams, --inherit-teams or --clear-teams.');
  if (v['clear-teams']) return { teams: [] };
  if (v['inherit-teams']) return { teams: null };
  return v.teams ? { teams: parseTeams(v.teams) } : {};
}

export async function teams(client: Client, args: Args) {
  const [, action, ...extra] = args.positionals;
  if (action !== 'list' || extra.length) throw new CliError('Expected teams list.');
  allowFlags(args, ['mine']);
  return client.request(
    `/teams${querySuffix(teamListQuerySchema, args.values.mine ? { mine: 'true' } : {})}`,
  );
}
