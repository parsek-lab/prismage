import { auditQuerySchema, idSchema, searchQuerySchema } from 'shared';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';
import { checked } from '../validation';

export async function search(client: Client, args: Args) {
  const [, q, ...extra] = args.positionals;
  if (extra.length || !q) throw new CliError('Expected search <text>.');
  allowFlags(args, []);
  return client.request(`/search?${new URLSearchParams(checked(searchQuerySchema, { q }))}`);
}

/** Admin only: the API answers 403 for everyone else. */
export async function audit(client: Client, args: Args) {
  const [, ...extra] = args.positionals;
  if (extra.length) throw new CliError('Too many arguments.');
  allowFlags(args, ['actor', 'action', 'from', 'to']);
  const v = args.values;
  const query = checked(auditQuerySchema, {
    ...(v.actor !== undefined ? { actorId: checked(idSchema, v.actor) } : {}),
    ...(v.action !== undefined ? { action: v.action } : {}),
    ...(v.from !== undefined ? { from: v.from } : {}),
    ...(v.to !== undefined ? { to: v.to } : {}),
  });
  return client.request(`/audit?${new URLSearchParams(query)}`);
}
