import { CLI_VERSION, PUSH_TYPES, STALE_READ_DAYS, cliVersionSchema } from 'shared';
import {
  CliError,
  type Config,
  type Profile,
  configPath,
  readConfig,
  resolveProfile,
  saveProfile,
  validateUrl,
  writeConfig,
} from './config';
import { allowFlags, Client, human, parse, type IO } from './context';
import { commands } from './commands';
import { login, logout } from './commands/auth';
import { completion } from './completion';
import { assetsHelp } from './commands/assets';
import { settingsHelp } from './commands/settings';
import { responseError } from './validation';
import { propertyKeyCommand } from './property-crypto';
import { guide } from './guide';
import { summary, summaryText } from './commands/summary';

export const help = `prismage ${CLI_VERSION} — Node.js >=22
Usage: prismage <command> [options]
Global: --json --profile <name> --url <origin> --verbose --help --version
login [--scope read|write] [--days 1..365] [--with-token] [--no-browser]
logout | whoami | health
config list | use <profile> | set-url <url>
projects list [--status <status>] [--q <text>] [--has-open-tasks] [--has-todo-tasks] [--has-my-todo-tasks]
projects show <id>
projects create --name <name> [--description <text>] [--status <status>] [--team <teamId>[:level]...]
projects update <id> [--name <name>] [--description <text>|--clear-description] [--status <status>]
projects teams <id>
projects teams set <id> --team <teamId>[:level]...
projects cover <id> (--link <link-id> | --clear)
projects parent <id> (--project <parent-id> | --clear)
projects delete <id> [--assets delete|reassign --project <dest> [--transfer <asset-id>...]] [--yes]
teams list [--mine]
properties keygen --file <new-key-path>   (local only; keep an offline recovery copy)
properties key-export --encryption-key <key-path> --file <new-recovery-path>   (local only; never overwrites)
properties list <project-id> [--key <key>] [--tag <tag>] [--q <text>] [--include-children] [--decrypt --encryption-key <path>]
properties show <property-id> [--decrypt --encryption-key <path>]
properties filter-options <project-id> [--include-children]
properties create <project-id> --key <key> (--value <value>|--value-file <path>) [--encrypt --encryption-key <path>] [--tag <tag>...]
properties update <property-id> [--key <key>] [--value <value>|--value-file <path>] [--encrypt --encryption-key <path>] [--tag <tag>...|--clear-tags] [--teams <teamId>[:level]...|--clear-teams|--inherit-teams]
Encrypted writes require --value-file (UTF-8, exact contents); never pass secrets as arguments. Keys are local 600 files; key-export copies the secret for recovery/manual sharing. No automatic key sharing or Google recovery. --decrypt explicitly prints plaintext; default output stays encrypted.
properties delete <property-id> [--yes]
properties move <property-id> --project <project-id> [--allow-duplicate-key]
properties keys [--q <text>]
properties tags [--q <text>] [--project <id>] [--include-children]
notes list <project-id> [--q <text>] [--author <user-id>] [--include-children] [--hide-task-items]
notes filter-options <project-id> [--include-children] [--hide-task-items]
notes show <note-id>
notes create [<project-id>] --body <markdown> [--task <task-id>]
notes update <note-id> [--body <markdown>] [--teams <teamId>[:level]...|--clear-teams|--inherit-teams]
notes delete <note-id> [--yes]
notes move <note-id> --project <project-id>
tasks list [--project <id>] [--mine|--assignee <user-id>|unassigned] [--due-soon] [--archived] [--include-archived] [--q <text>] [--status <status>|--statuses <csv>] [--hide-done] [--tag <tag>...] [--include-children] [--task-project <id>]
Task --statuses replaces legacy status filters; --tag filters match any supplied tag. --include-children/--task-project require --project without --due-soon.
tasks show <task-id>
tasks create <project-id> --title <title> [--description <text>] [--status todo|doing|blocked|done|archived] [--assignee <user-id>|none] [--due <YYYY-MM-DD>|none] [--duration <hours>|none] [--parent <task-id>|none] [--tag <tag>...]
tasks update <task-id> [--title <title>] [--description <text>|--clear-description] [--status todo|doing|blocked|done|archived] [--assignee <user-id>|none] [--due <YYYY-MM-DD>|none] [--duration <hours>|none] [--parent <task-id>|none] [--tag <tag>...|--clear-tags] [--complete-subtasks] [--archive-subtasks] [--teams <teamId>[:level]...|--clear-teams|--inherit-teams]
Task --tag replaces the full tag list; repeat it for every tag to keep. Omit it to preserve tags; --clear-tags removes all tags.
Task create/update: if the assignee would only read the task, a terminal asks once (y makes it editable, n saves read-only, anything else cancels); without a terminal it exits 6 and saves nothing. --yes never answers it.
tasks subtasks <task-id>
tasks schedule <task-id>
tasks notes <task-id> | assets <task-id> | subscribers <task-id>
tasks assignees <project-id>
tasks filter-options [--project <id>] [--include-children]
tasks parent-options [--task <task-id>] [--project <id>]
tasks rank <task-id> (--before <task-id> | --last)
tasks attach <task-id> <http-url> --name <name> | --file <path>
tasks subscribe <task-id> [--user <user-id>]
tasks unsubscribe <task-id> [--user <user-id>]
tasks delete <task-id> [--assets delete|leave] [--yes]
tasks move <task-id> --project <project-id> [--yes]   (moves its subtasks too)
Asset-bearing deletes and moves preview the exact affected assets first: pass --assets for a delete, confirm a move.
search <text>
summary [--all-profiles]   (read-only; per profile: unread notifications and your overdue, due-soon, todo and doing task counts)
notifications list [--unread]   (--unread hides already-read notifications)
notifications show <notification-id>   (own, currently readable notification; never marks it read)
notifications read <notification-id> | read-all   (write scope; changes read state)
notifications delete <notification-id> [--yes]   (write scope; removes only your own notification, never the task, note or project it refers to)
notifications prune [--read-older-than <days>] [--yes]   (write scope; deletes your own notifications read more than <days> days ago, default ${STALE_READ_DAYS}; unread ones are kept)
push preferences show
push preferences update --revision <n> [--enabled true|false] [--type <type>=true|false...]   (write scope; --enabled records account consent only, browser enrollment stays in the web app)
Push types: ${PUSH_TYPES.join(', ')}. task_note_added push defaults off; notes create --task notifies authorized existing subscribers, with successful mentions taking precedence.
audit [--actor <user-id>] [--action <action>] [--from <ISO datetime>] [--to <ISO datetime>]   (admin only)
users list   (admin only; admin column)
users directory | mentionable   (server-filtered directories)
users invite --email <email> [--admin true|false]   (admin only)
users create-service --name <name>   (admin only; active agent identity, no private team; issue its tokens in the web app Users page)
users update <id> [--email <email>] [--name <name>|--clear-name] [--admin true|false] [--disabled true|false] [--team <id>...|--clear-teams] [--set-password] [--yes]   (admin only; confirmation required)
Password input: --set-password prompts without echo, or reads piped stdin. Never pass passwords as arguments.
profile update [--name <name>|--clear-name] [--locale en|it] [--theme light|dark|sgajo|system]
admin projects list
admin projects teams set <id> --team <teamId>[:read|write]...
admin teams list | create --name <name> | rename <id> --name <name> | delete <id> [--yes]
admin teams members set <id> --user <userId>...
${assetsHelp}
${settingsHelp}
completion bash|zsh|fish|powershell
update   (runs npm install -g <profile URL>/cli/prismage-cli.tgz; npm output goes to stderr)
guide [topic]   (local agent guide in Markdown; run it first when automating this CLI)
Token input: login --with-token prompts without echo, or reads piped stdin. Never pass tokens as arguments.`;

/** A saved token is never sent to an origin other than the one it was issued for. */
function assertTokenOrigin(config: Config, name: string, profile: Profile, env: NodeJS.ProcessEnv) {
  const saved = Object.hasOwn(config.profiles, name) ? config.profiles[name] : undefined;
  if (saved?.token && !env.PRISMAGE_TOKEN && saved.url !== profile.url)
    throw new CliError('The saved token belongs to another URL. Log in to this origin first.', 3);
}

export async function run(
  argv: string[],
  io: IO,
  options: {
    env?: NodeJS.ProcessEnv;
    path?: string;
    fetcher?: typeof fetch;
  } = {},
): Promise<number> {
  let json = argv.includes('--json');
  let verbose = false;
  try {
    const args = parse(argv);
    json = !!args.values.json;
    verbose = !!args.values.verbose;
    if (args.values.version) {
      io.out(CLI_VERSION);
      return 0;
    }
    if (args.values.help || !args.positionals.length) {
      io.out(help);
      return 0;
    }
    const [command, sub, value, ...extra] = args.positionals;
    if (command === 'completion') {
      allowFlags(args, []);
      if (value) throw new CliError('Too many arguments.');
      io.out(completion(sub));
      return 0;
    }
    if (command === 'guide') {
      allowFlags(args, []);
      if (value) throw new CliError('Too many arguments.');
      const result = guide(sub);
      io.out(json ? JSON.stringify(result) : result.content);
      return 0;
    }
    if (command === 'properties' && (sub === 'keygen' || sub === 'key-export')) {
      const result = await propertyKeyCommand(args);
      io.out(json ? JSON.stringify(result) : human(result));
      return 0;
    }
    const env = options.env ?? process.env;
    const path = options.path ?? configPath(env);
    const config = await readConfig(path);
    const name = args.values.profile ?? config.current;
    if (!name || name.length > 100) throw new CliError('Invalid profile name.');
    if (command === 'config') {
      allowFlags(args, []);
      if (extra.length) throw new CliError('Too many arguments.');
      if (sub === 'list' && !value) {
        const list = {
          current: config.current,
          profiles: Object.fromEntries(
            Object.entries(config.profiles).map(([key, profile]) => [
              key,
              { url: profile.url, email: profile.email ?? null },
            ]),
          ),
        };
        io.out(json ? JSON.stringify(list) : human(list));
        return 0;
      }
      if (sub === 'use' && value) {
        if (!Object.hasOwn(config.profiles, value)) throw new CliError('Profile not found.');
        config.current = value;
      } else if (sub === 'set-url' && value) {
        const url = validateUrl(value);
        const saved = config.profiles[name];
        // Changing origin must never carry a credential to the new server.
        saveProfile(config, name, saved?.url === url ? saved : { url });
      } else throw new CliError('Expected config list|use <profile>|set-url <url>.');
      await writeConfig(config, path);
      return 0;
    }
    if (command === 'update') {
      allowFlags(args, []);
      if (sub) throw new CliError('Too many arguments.');
      if (!io.installPackage) throw new CliError('Update is unavailable in this environment.');
      const tarball = `${resolveProfile(config, name, args.values.url, env).url}/cli/prismage-cli.tgz`;
      // The URL reaches npm through a shell on Windows: allow only plain origin characters.
      if (!/^https?:\/\/[A-Za-z0-9.:[\]-]+\/cli\/prismage-cli\.tgz$/.test(tarball))
        throw new CliError('Unsupported server URL for update.');
      let code: number;
      try {
        code = await io.installPackage(tarball);
      } catch {
        throw new CliError('npm could not be started. Run npm install -g ' + tarball, 1);
      }
      if (code !== 0) throw new CliError(`npm install failed with exit code ${code}.`, 1);
      const result = { updated: true, tarball };
      io.out(json ? JSON.stringify(result) : `Updated the CLI from ${tarball}`);
      return 0;
    }
    if (command === 'summary') {
      allowFlags(args, ['all-profiles']);
      if (sub) throw new CliError('Too many arguments.');
      const all = !!args.values['all-profiles'];
      // Environment overrides name one server; applying them to every profile would send one
      // token to every saved origin.
      if (all && (args.values.profile || args.values.url || env.PRISMAGE_URL || env.PRISMAGE_TOKEN))
        throw new CliError(
          '--all-profiles cannot be combined with --profile, --url, PRISMAGE_URL or PRISMAGE_TOKEN.',
        );
      const names = all ? Object.keys(config.profiles) : [name];
      if (!names.length) throw new CliError('No profiles configured. Run prismage login.');
      const profiles = names.map((profileName): [string, Profile] => {
        if (all) return [profileName, resolveProfile(config, profileName, undefined, {})];
        const profile = resolveProfile(config, profileName, args.values.url, env);
        assertTokenOrigin(config, profileName, profile, env);
        return [profileName, profile];
      });
      const result = await summary(profiles, args, io, options.fetcher);
      io.out(json ? JSON.stringify(result) : summaryText(result));
      return result.profiles.some((entry) => entry.ok) ? 0 : 1;
    }
    if (!(
      command &&
      (Object.hasOwn(commands, command) || ['login', 'logout', 'whoami', 'users'].includes(command))
    ))
      throw new CliError('Unknown command. Run prismage --help.');
    const profile = resolveProfile(config, name, args.values.url, env);
    if (command !== 'login') assertTokenOrigin(config, name, profile, env);
    const client = new Client(profile, args, io, options.fetcher);
    try {
      const version = cliVersionSchema.parse(
        await client.request('/cli/version', 'GET', undefined, false),
      );
      if (version.version !== CLI_VERSION)
        io.err(
          'VERSION_MISMATCH: CLI and server releases differ. Update the server or run prismage update to install its matching CLI.',
        );
    } catch {
      io.err('VERSION_CHECK_FAILED: Server version could not be checked.');
    }
    client.lastJson = undefined;
    let result: unknown;
    if (command === 'login') await login(client, config, name, path);
    else if (command === 'logout') await logout(client, config, name, path);
    else if (command === 'whoami') {
      allowFlags(args, []);
      if (sub) throw new CliError('Unexpected arguments.');
      result = await client.request('/auth/me');
    } else result = await commands[command]!(client, args);
    if (json) {
      if (client.lastJson) io.out(client.lastJson);
    } else if (result !== undefined) io.out(human(result));
    return 0;
  } catch (error) {
    const known =
      error instanceof CliError
        ? error
        : (responseError(error, verbose) ?? new CliError('Request failed.', 1));
    if (json)
      io.err(
        JSON.stringify(
          known.envelope ?? {
            error: {
              code: known.exitCode === 2 ? 'USAGE_ERROR' : 'CLI_ERROR',
              message: known.message,
            },
          },
        ),
      );
    else io.err(known.message);
    return known.exitCode;
  }
}
