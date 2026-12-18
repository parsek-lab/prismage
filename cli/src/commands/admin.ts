import {
  idSchema,
  replaceProjectTeamsSchema,
  replaceTeamMembersSchema,
  teamInputSchema,
} from 'shared';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';
import { checked } from '../validation';
import { parseTeams } from './teams';

async function adminTeams(client: Client, args: Args) {
  const [, , action, first, second, ...extra] = args.positionals;
  if (extra.length) throw new CliError('Too many arguments.');
  if (action === 'list' && !first) {
    allowFlags(args, []);
    return client.request('/admin/teams');
  }
  if (action === 'create' && !first) {
    allowFlags(args, ['name']);
    return client.request(
      '/admin/teams',
      'POST',
      checked(teamInputSchema, { name: args.values.name }),
    );
  }
  if (action === 'rename' && first && !second) {
    allowFlags(args, ['name']);
    checked(idSchema, first);
    return client.request(
      `/admin/teams/${first}`,
      'PATCH',
      checked(teamInputSchema, { name: args.values.name }),
    );
  }
  if (action === 'delete' && first && !second) {
    allowFlags(args, ['yes']);
    checked(idSchema, first);
    await client.confirm('Delete this team?');
    return client.request(`/admin/teams/${first}`, 'DELETE');
  }
  if (action === 'members' && first === 'set' && second) {
    allowFlags(args, ['user']);
    checked(idSchema, second);
    return client.request(
      `/admin/teams/${second}/members`,
      'PUT',
      checked(replaceTeamMembersSchema, { userIds: args.values.user ?? [] }),
    );
  }
  throw new CliError('Expected admin teams list|create|rename|delete|members set <id>.');
}

export async function admin(client: Client, args: Args) {
  const [, resource, action, sub, id, ...extra] = args.positionals;
  if (resource === 'teams') return adminTeams(client, args);
  if (resource !== 'projects')
    throw new CliError('Expected admin projects list|teams set or admin teams.');
  if (action === 'list' && !sub) {
    allowFlags(args, []);
    return client.request('/admin/projects');
  }
  if (action !== 'teams' || sub !== 'set' || !id || extra.length)
    throw new CliError('Expected admin projects teams set <id> --team <teamId>[:read|write]...');
  allowFlags(args, ['team']);
  checked(idSchema, id);
  if (!args.values.team?.length) throw new CliError('Pass at least one --team.');
  return client.request(
    `/admin/projects/${id}/teams`,
    'PUT',
    checked(replaceProjectTeamsSchema, { teams: parseTeams(args.values.team) }),
  );
}
