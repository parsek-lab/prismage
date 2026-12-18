import { z } from 'zod';
import { PUSH_TYPES, pushPreferencePatchSchema } from 'shared';
import { checked } from '../validation';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';

const bool = z.enum(['true', 'false']);

/** Parses repeated `TYPE=true|false`; unknown and duplicate types are usage errors. */
function typeChanges(values: string[]) {
  const types: Record<string, boolean> = {};
  for (const entry of values) {
    const [type, value, ...rest] = entry.split('=');
    if (!PUSH_TYPES.includes(type as (typeof PUSH_TYPES)[number]) || rest.length)
      throw new CliError('Invalid --type. Use TYPE=true|false with a known notification type.');
    if (Object.hasOwn(types, type!)) throw new CliError(`Duplicate --type ${type}.`);
    types[type!] = checked(bool, value) === 'true';
  }
  return types;
}

export async function push(client: Client, args: Args) {
  const [, area, action, ...extra] = args.positionals;
  const v = args.values;
  if (area !== 'preferences' || extra.length)
    throw new CliError('Expected push preferences show | update.');
  if (action === 'show') {
    allowFlags(args, []);
    return client.request('/push/preferences');
  }
  if (action === 'update') {
    allowFlags(args, ['revision', 'enabled', 'type']);
    if (v.revision === undefined || !/^\d{1,10}$/.test(v.revision))
      throw new CliError('Provide --revision N from push preferences show.');
    const types = typeChanges(v.type ?? []);
    // --enabled true records account consent only; the browser still grants permission itself.
    return client.request(
      '/push/preferences',
      'PATCH',
      checked(pushPreferencePatchSchema, {
        revision: Number(v.revision),
        ...(v.enabled === undefined ? {} : { pushEnabled: checked(bool, v.enabled) === 'true' }),
        ...(Object.keys(types).length ? { types } : {}),
      }),
    );
  }
  throw new CliError('Expected push preferences show | update.');
}
