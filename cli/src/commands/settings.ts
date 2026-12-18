import { uploadSettingsSchema } from 'shared';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';
import { checked } from '../validation';

export const settingsHelp = `settings upload
settings set-upload <max-bytes> [<allowed-mime-type>...]`;
export async function settings(client: Client, args: Args) {
  const [, action, max, ...types] = args.positionals;
  allowFlags(args, []);
  if (action === 'upload' && max === undefined) return client.request('/settings/upload');
  if (action === 'set-upload' && max !== undefined) {
    const input = checked(uploadSettingsSchema, { maxBytes: Number(max), allowedTypes: types });
    return client.request('/settings/upload', 'PUT', input);
  }
  throw new CliError(settingsHelp);
}
