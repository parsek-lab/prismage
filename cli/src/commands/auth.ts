import { hostname } from 'node:os';
import { z } from 'zod';
import {
  cliDeviceStartedSchema,
  cliDeviceTokenSchema,
  cliMeSchema,
  tokenLifetimeSchema,
  tokenScopeSchema,
} from 'shared';
import { CliError, saveProfile, writeConfig, type Config } from '../config';
import { allowFlags, Client } from '../context';
import { checked } from '../validation';

export async function login(client: Client, config: Config, profileName: string, path?: string) {
  const args = client.args;
  allowFlags(args, ['scope', 'days', 'with-token', 'no-browser']);
  if (args.positionals.length !== 1) throw new CliError('Unexpected login arguments.');
  const scope = checked(tokenScopeSchema, args.values.scope ?? 'read');
  const days = checked(
    tokenLifetimeSchema,
    args.values.days === undefined ? 90 : Number(args.values.days),
  );
  let token: string;
  let email: string;
  let name: string | null;
  if (args.values['with-token']) {
    const prompted = client.io.isTTY;
    token = prompted ? await client.io.secret('Token: ') : await client.io.stdin();
    if (!/^pmg_[A-Za-z0-9_-]{43}$/.test(token))
      throw new CliError(prompted ? 'Invalid token.' : 'Expected a token on stdin.');
    const identity = checked(
      cliMeSchema,
      await new Client({ ...client.profile, token }, args, client.io, client.fetcher).request(
        '/auth/me',
      ),
    );
    email = identity.email;
    name = identity.name;
  } else {
    const start = checked(
      cliDeviceStartedSchema,
      await client.request(
        '/cli/device',
        'POST',
        { clientName: hostname().slice(0, 93) || 'terminal' },
        false,
      ),
    );
    // Never send device credentials to another origin, even if the server is misconfigured.
    const verification = new URL(start.verificationUriComplete);
    if (verification.origin !== client.profile.url)
      throw new CliError('Device verification URL has the wrong origin.', 1);
    verification.searchParams.set('scope', scope);
    verification.searchParams.set('days', String(days));
    client.io.err(`Code: ${start.userCode}\nOpen: ${verification.toString()}`);
    if (!args.values['no-browser'])
      await client.io.openBrowser(verification.toString()).catch(() => {});
    let interval = start.interval * 1000;
    let remaining = start.expiresIn * 1000;
    let approved: z.infer<typeof cliDeviceTokenSchema> | undefined;
    while (remaining > 0) {
      await client.io.sleep(interval);
      remaining -= interval;
      try {
        approved = checked(
          cliDeviceTokenSchema,
          await client.request('/cli/token', 'POST', { deviceCode: start.deviceCode }, false),
        );
        break;
      } catch (error) {
        if (error instanceof CliError && error.message.startsWith('authorization_pending:'))
          continue;
        if (error instanceof CliError && error.message.startsWith('slow_down:')) {
          interval += 5000;
          continue;
        }
        throw error;
      }
    }
    if (!approved) throw new CliError('expired_token: Start login again.', 3);
    token = approved.token;
    email = approved.user.email;
    name = approved.user.name;
  }
  saveProfile(config, profileName, { url: client.profile.url, token, email });
  await writeConfig(config, path);
  // Login responses contain a secret: never serialize them, even with --json.
  client.lastJson = undefined;
  client.io.err(`Signed in as ${name ?? email}.`);
}
export async function logout(client: Client, config: Config, profileName: string, path?: string) {
  allowFlags(client.args, []);
  if (client.args.positionals.length !== 1) throw new CliError('Unexpected logout arguments.');
  await client.request('/cli/logout', 'POST');
  // Environment overrides cannot be removed from the parent shell.
  const saved = config.profiles[profileName];
  if (saved && saved.token === client.profile.token) {
    saveProfile(config, profileName, {
      url: saved.url,
      ...(saved.email ? { email: saved.email } : {}),
    });
    await writeConfig(config, path);
  }
  client.io.err('Token revoked. If PRISMAGE_TOKEN is set, unset it in your shell.');
}
