import { idSchema, STALE_READ_DAYS, staleReadDaysSchema } from 'shared';
import { checked } from '../validation';
import { CliError } from '../config';
import { allowFlags, Client, type Args } from '../context';

export async function notifications(client: Client, args: Args) {
  const [, action, id, ...extra] = args.positionals;
  if (extra.length) throw new CliError('Too many arguments.');
  if (action === 'list' && !id) {
    allowFlags(args, ['unread']);
    return client.request(`/notifications${args.values.unread ? '?unread=true' : ''}`);
  }
  if (action === 'delete' && id) {
    allowFlags(args, ['yes']);
    checked(idSchema, id);
    await client.confirm(
      'Delete this notification? The task, note or project it refers to is not affected.',
    );
    return client.request(`/notifications/${id}`, 'DELETE');
  }
  if (action === 'prune' && !id) {
    allowFlags(args, ['yes', 'read-older-than']);
    const days =
      checked(staleReadDaysSchema.optional(), args.values['read-older-than']) ?? STALE_READ_DAYS;
    await client.confirm(
      `Delete your notifications read more than ${days} days ago? Unread notifications and the tasks, notes and projects they refer to are not affected.`,
    );
    return client.request(`/notifications/stale-read?olderThanDays=${days}`, 'DELETE');
  }
  allowFlags(args, []);
  if (action === 'show' && id) {
    checked(idSchema, id);
    return client.request(`/notifications/${id}`);
  }
  if (action === 'read' && id) {
    checked(idSchema, id);
    return client.request(`/notifications/${id}/read`, 'POST');
  }
  if (action === 'read-all' && !id) return client.request('/notifications/read-all', 'POST');
  throw new CliError(
    'Expected notifications list [--unread] | show <id> | read <id> | read-all | delete <id> | prune [--read-older-than <days>].',
  );
}
