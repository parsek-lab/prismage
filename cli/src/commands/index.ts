import { allowFlags, type Args, type Client } from '../context';
import { CliError } from '../config';
import { projects } from './projects';
import { admin } from './admin';
import { teams } from './teams';
import { assets } from './assets';
import { settings } from './settings';
import { properties } from './properties';
import { notes } from './notes';
import { tasks } from './tasks';
import { notifications } from './notifications';
import { push } from './push';
import { profile, users } from './users';
import { audit, search } from './search';

export const commands: Record<string, (client: Client, args: Args) => Promise<unknown>> = {
  health: async (client, args) => {
    allowFlags(args, []);
    if (args.positionals.length !== 1) throw new CliError('Expected health.');
    return client.request('/health', 'GET', undefined, false);
  },
  projects,
  admin,
  teams,
  assets,
  settings,
  properties,
  notes,
  tasks,
  search,
  notifications,
  push,
  users,
  profile,
  audit,
  // Later features add one registration line here.
};
