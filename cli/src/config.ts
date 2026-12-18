import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { chmod, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { ApiErrorDetails } from 'shared';

export type ApiError = ApiErrorDetails & { code: string };
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 2,
    readonly envelope?: unknown,
    /** The parsed API error, for command code only; never printed. */
    readonly details?: ApiError,
  ) {
    super(message);
  }
}
export const profileSchema = z.strictObject({
  url: z.string(),
  token: z.string().optional(),
  email: z.string().optional(),
});
const configSchema = z.strictObject({
  current: z.string(),
  profiles: z.record(z.string(), profileSchema),
});
export type Config = z.infer<typeof configSchema>;
export type Profile = z.infer<typeof profileSchema>;
export function configPath(env: NodeJS.ProcessEnv = process.env, platform = process.platform) {
  const base =
    platform === 'win32'
      ? (env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'))
      : (env.XDG_CONFIG_HOME ?? join(homedir(), '.config'));
  return join(base, 'prismage', 'config.json');
}
export function validateUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliError('URL must be an absolute HTTPS URL.');
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== '/' && url.pathname !== '')
  )
    throw new CliError('URL must be an origin, without credentials, path, query or fragment.');
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new CliError('HTTPS is required except for localhost, 127.0.0.1 or [::1].');
  return url.origin;
}
export async function readConfig(path = configPath()): Promise<Config> {
  try {
    const info = await stat(path);
    if (process.platform !== 'win32' && info.mode & 0o077)
      throw new CliError(`Config permissions are unsafe. Run: chmod 600 "${path}"`);
    const parsed = configSchema.safeParse(JSON.parse(await readFile(path, 'utf8')));
    if (!parsed.success) throw new CliError('Invalid config file.');
    return parsed.data;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')
      return { current: 'default', profiles: {} };
    if (error instanceof CliError) throw error;
    throw new CliError('Cannot read config file.');
  }
}
export async function writeConfig(config: Config, path = configPath()) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(directory, 0o700);
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(config, null, 2) + '\n');
    await file.close();
    await rename(temporary, path);
  } finally {
    await file.close();
    await unlink(temporary).catch(() => {});
  }
}
export function resolveProfile(
  config: Config,
  name: string,
  url?: string,
  env = process.env,
): Profile {
  const saved = Object.hasOwn(config.profiles, name) ? config.profiles[name] : undefined;
  const resolved = env.PRISMAGE_URL ?? url ?? saved?.url;
  if (!resolved) throw new CliError('Set --url or PRISMAGE_URL, or run config set-url <url>.');
  return {
    url: validateUrl(resolved),
    ...(saved?.email ? { email: saved.email } : {}),
    ...((env.PRISMAGE_TOKEN ?? saved?.token) ? { token: env.PRISMAGE_TOKEN ?? saved?.token } : {}),
  };
}
export function saveProfile(config: Config, name: string, profile: Profile) {
  Object.defineProperty(config.profiles, name, {
    value: profile,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}
