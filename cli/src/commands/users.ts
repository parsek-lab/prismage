import { z } from 'zod';
import { idSchema, inviteUserSchema, updateProfileSchema, updateUserSchema } from 'shared';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';
import { checked } from '../validation';

const booleanValue = (value: string) => checked(z.enum(['true', 'false']), value) === 'true';

function nameField(v: Args['values']) {
  if (v.name !== undefined && v['clear-name'])
    throw new CliError('Provide either --name or --clear-name, not both.');
  return v['clear-name'] ? { name: null } : v.name === undefined ? {} : { name: v.name };
}

export async function profile(client: Client, args: Args) {
  const [, action, ...extra] = args.positionals;
  if (action !== 'update' || extra.length) throw new CliError('Expected profile update.');
  const v = args.values;
  allowFlags(args, ['name', 'clear-name', 'locale', 'theme']);
  return client.request(
    '/users/me',
    'PATCH',
    checked(updateProfileSchema, {
      ...nameField(v),
      ...(v.locale === undefined ? {} : { locale: v.locale }),
      ...(v.theme === undefined ? {} : { theme: v.theme }),
    }),
  );
}

export async function users(client: Client, args: Args) {
  const [, action, id, ...extra] = args.positionals;
  const v = args.values;
  if (extra.length) throw new CliError('Too many arguments.');
  if (['list', 'directory', 'mentionable'].includes(action!) && !id) {
    allowFlags(args, []);
    // Keep the established admin-only list; expose the server-filtered directory separately.
    return client.request(
      action === 'list' ? '/admin/users' : action === 'directory' ? '/users' : '/users/mentionable',
    );
  }
  if (action === 'invite' && !id) {
    allowFlags(args, ['email', 'admin']);
    return client.request(
      '/users',
      'POST',
      checked(inviteUserSchema, {
        email: v.email,
        isAdmin: v.admin === undefined ? false : booleanValue(v.admin),
      }),
    );
  }
  if (action === 'create-service' && !id) {
    allowFlags(args, ['name']);
    // Creation never returns a credential; tokens are issued by an admin in the web app only.
    return client.request(
      '/users',
      'POST',
      checked(inviteUserSchema, { kind: 'service', name: v.name }),
    );
  }
  if (action === 'update' && id) {
    allowFlags(args, [
      'email',
      'name',
      'clear-name',
      'admin',
      'disabled',
      'team',
      'clear-teams',
      'set-password',
      'yes',
    ]);
    checked(idSchema, id);
    if (v.team !== undefined && v['clear-teams'])
      throw new CliError('Provide either --team or --clear-teams, not both.');
    // Validate all non-secret inputs before prompting or performing a request.
    const input = {
      ...nameField(v),
      ...(v.email === undefined ? {} : { email: v.email }),
      ...(v.admin === undefined ? {} : { isAdmin: booleanValue(v.admin) }),
      ...(v.disabled === undefined ? {} : { disabled: booleanValue(v.disabled) }),
      ...(v['clear-teams'] ? { teamIds: [] } : v.team === undefined ? {} : { teamIds: v.team }),
    };
    if (!v['set-password'] || Object.keys(input).length > 0) checked(updateUserSchema, input);
    await client.confirm(
      'Update this user? Admin/status changes revoke their sessions and tokens; --team replaces all memberships; --set-password resets password login.',
    );
    const secretInput = v['set-password']
      ? {
          password: client.io.isTTY
            ? await client.io.secret('New password: ')
            : await client.io.stdin(),
        }
      : {};
    return client.request(
      `/users/${id}`,
      'PATCH',
      checked(updateUserSchema, { ...input, ...secretInput }),
    );
  }
  throw new CliError(
    'Expected users list|directory|mentionable|invite|create-service|update <id>.',
  );
}
