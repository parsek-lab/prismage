import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { apiErrorSchema, ASSET_CONTRACT_HEADER, IDENTITY_KIND_HEADER } from 'shared';
import { CliError, type Profile } from './config';

export const options = {
  json: { type: 'boolean' },
  verbose: { type: 'boolean' },
  help: { type: 'boolean' },
  version: { type: 'boolean' },
  profile: { type: 'string' },
  url: { type: 'string' },
  scope: { type: 'string' },
  days: { type: 'string' },
  'with-token': { type: 'boolean' },
  'no-browser': { type: 'boolean' },
  yes: { type: 'boolean' },
  assets: { type: 'string' },
  transfer: { type: 'string', multiple: true },
  name: { type: 'string' },
  description: { type: 'string' },
  status: { type: 'string' },
  team: { type: 'string', multiple: true },
  teams: { type: 'string', multiple: true },
  'inherit-teams': { type: 'boolean' },
  link: { type: 'string' },
  file: { type: 'string' },
  task: { type: 'string' },
  clear: { type: 'boolean' },
  q: { type: 'string' },
  user: { type: 'string', multiple: true },
  key: { type: 'string' },
  value: { type: 'string' },
  'value-file': { type: 'string' },
  'encryption-key': { type: 'string' },
  encrypt: { type: 'boolean' },
  decrypt: { type: 'boolean' },
  tag: { type: 'string', multiple: true },
  'clear-tags': { type: 'boolean' },
  body: { type: 'string' },
  title: { type: 'string' },
  assignee: { type: 'string' },
  due: { type: 'string' },
  duration: { type: 'string' },
  'due-soon': { type: 'boolean' },
  archived: { type: 'boolean' },
  'include-archived': { type: 'boolean' },
  parent: { type: 'string' },
  'complete-subtasks': { type: 'boolean' },
  'archive-subtasks': { type: 'boolean' },
  'allow-duplicate-key': { type: 'boolean' },
  mine: { type: 'boolean' },
  unread: { type: 'boolean' },
  'all-profiles': { type: 'boolean' },
  'read-older-than': { type: 'string' },
  project: { type: 'string' },
  actor: { type: 'string' },
  action: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  'include-children': { type: 'boolean' },
  'hide-task-items': { type: 'boolean' },
  'hide-done': { type: 'boolean' },
  statuses: { type: 'string' },
  'task-project': { type: 'string' },
  author: { type: 'string' },
  kind: { type: 'string' },
  before: { type: 'string' },
  last: { type: 'boolean' },
  'has-open-tasks': { type: 'boolean' },
  'has-todo-tasks': { type: 'boolean' },
  'has-my-todo-tasks': { type: 'boolean' },
  'clear-description': { type: 'boolean' },
  'clear-teams': { type: 'boolean' },
  'clear-name': { type: 'boolean' },
  email: { type: 'string' },
  admin: { type: 'string' },
  disabled: { type: 'string' },
  locale: { type: 'string' },
  theme: { type: 'string' },
  'set-password': { type: 'boolean' },
  revision: { type: 'string' },
  enabled: { type: 'string' },
  type: { type: 'string', multiple: true },
} as const;
export function parse(argv: string[]) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch {
    throw new CliError('Invalid arguments. Run prismage --help.');
  }
}
export type Args = ReturnType<typeof parse>;
export type Choice = 'yes' | 'no' | 'cancel';
export const parseChoice = (answer: string): Choice =>
  /^y(es)?$/i.test(answer.trim()) ? 'yes' : /^no?$/i.test(answer.trim()) ? 'no' : 'cancel';
export interface IO {
  out: (text: string) => void;
  err: (text: string) => void;
  stdin: () => Promise<string>;
  secret: (message: string) => Promise<string>;
  confirm: (message: string) => Promise<boolean>;
  /** One answer to a yes/no/cancel question; anything unrecognised, EOF or abort is `cancel`. */
  choose: (message: string) => Promise<Choice>;
  isTTY: boolean;
  sleep: (milliseconds: number) => Promise<void>;
  openBrowser: (url: string) => Promise<void>;
  /** Runs `npm install -g <tarball>` and resolves to npm's exit code. */
  installPackage?: (tarball: string) => Promise<number>;
}
export const terminalIO: Omit<IO, 'openBrowser'> = {
  out: (text) => process.stdout.write(text + '\n'),
  err: (text) => process.stderr.write(text + '\n'),
  stdin: async () => {
    let value = '';
    for await (const chunk of process.stdin) value += String(chunk);
    return value.trim();
  },
  secret: async (message) => {
    // Typed secrets are read without echo so they never land in the terminal scrollback.
    let muted = false;
    const output = new Writable({
      write: (chunk, _encoding, done) => {
        if (!muted) process.stderr.write(chunk);
        done();
      },
    });
    const prompt = createInterface({
      input: process.stdin,
      output,
      terminal: !!process.stdin.isTTY,
    });
    try {
      process.stderr.write(message);
      muted = true;
      return (await prompt.question('')).trim();
    } finally {
      prompt.close();
      process.stderr.write('\n');
    }
  },
  confirm: async (message) => {
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return /^y(es)?$/i.test((await prompt.question(`${message} [y/N] `)).trim());
    } finally {
      prompt.close();
    }
  },
  choose: async (message) => {
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    // EOF / Ctrl-D closes the interface and Ctrl-C aborts it: both answer an empty line.
    const closed = new Promise<string>((resolve) => prompt.once('close', () => resolve('')));
    prompt.once('SIGINT', () => prompt.close());
    try {
      return parseChoice(await Promise.race([prompt.question(message), closed]));
    } catch {
      return 'cancel';
    } finally {
      prompt.close();
    }
  },
  isTTY: !!process.stdin.isTTY,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
const exitForStatus = (status: number) => ({ 401: 3, 403: 4, 404: 5, 400: 6, 409: 6 })[status] ?? 1;
export class Client {
  lastJson: string | undefined;
  constructor(
    readonly profile: Profile,
    readonly args: Args,
    readonly io: IO,
    readonly fetcher: typeof fetch = fetch,
  ) {}
  async request(
    path: string,
    method = 'GET',
    body?: unknown,
    authenticated = true,
  ): Promise<unknown> {
    if (authenticated && !this.profile.token)
      throw new CliError('UNAUTHENTICATED: Run prismage login.', 3, {
        error: { code: 'UNAUTHENTICATED' },
      });
    // Opt in to identity markers (agent kind) and to the asset ownership contract; older servers
    // ignore both headers and then omit the capability fields, which this CLI reads as false.
    const headers: Record<string, string> = {
      [IDENTITY_KIND_HEADER]: '1',
      [ASSET_CONTRACT_HEADER]: '1',
    };
    if (authenticated) headers.Authorization = `Bearer ${this.profile.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await this.fetcher(`${this.profile.url}/api${path}`, {
        method,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new CliError('NETWORK_ERROR: Check the URL, proxy and TLS configuration.', 1);
    }
    // Do not echo query values, headers or response bodies in diagnostics.
    if (this.args.values.verbose) this.io.err(`${method} ${path.split('?')[0]} ${response.status}`);
    const text = await response.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      throw new CliError('INVALID_RESPONSE: Expected API JSON.', 1);
    }
    if (!response.ok) {
      const parsed = apiErrorSchema.safeParse(data);
      const code = parsed.success ? parsed.data.error.code : 'INTERNAL_ERROR';
      // Only contract codes and safe field paths; never echo untrusted server messages.
      const envelope = { error: { code } };
      throw new CliError(
        `${code}: ${messages[code] ?? 'Request failed.'}`,
        exitForStatus(response.status),
        envelope,
        parsed.success ? parsed.data.error : undefined,
      );
    }
    this.lastJson = text || undefined;
    return data;
  }
  async confirm(message: string) {
    if (this.args.values.yes) return;
    if (!this.io.isTTY) throw new CliError('Confirmation requires a terminal; pass --yes.');
    if (!(await this.io.confirm(message))) throw new CliError('Cancelled.');
  }
}
const messages: Record<string, string> = {
  UNAUTHENTICATED: 'Run prismage login; the token may have expired or been revoked.',
  FORBIDDEN: 'You do not have permission for this action.',
  INSUFFICIENT_SCOPE: 'A write token is required.',
  NOT_FOUND: 'Resource not found.',
  VALIDATION_ERROR: 'Check the supplied fields.',
  CONFLICT: 'Conflicting change.',
  ENCRYPTED_VALUE_REQUIRED:
    'This value is encrypted. Use --encrypt --encryption-key <path> --value-file <path>; plaintext replacement is not allowed.',
  PUSH_UNAVAILABLE:
    'Push delivery is not available on this server; saving types and turning push off still work.',
  // Shared with `projects parent`, so it names both rules.
  INVALID_PARENT:
    'This parent cannot be used: it is the item itself or one of its subtasks or child projects, or projects allow only one level.',
  SUBTASKS_OPEN:
    'This task has subtasks that are not done. Re-run with --complete-subtasks to complete them too.',
  SUBTASKS_FORBIDDEN: 'You cannot change every subtask of this task; nothing was changed.',
  TASK_ARCHIVED: 'This task is archived; restore it with tasks update <id> --status todo.',
  PARENT_ARCHIVED: 'The parent task is archived.',
  SUBTASKS_ARCHIVE_REQUIRED:
    'Archiving also archives every subtask, including done ones. Re-run with --archive-subtasks to confirm.',
  ASSIGNEE_READ_ONLY: 'The assignee would only be able to read this task.',
  ACCESS_CHANGED:
    'The task permissions changed meanwhile; nothing was saved. Run the command again to answer the current question.',
  ASSET_TASK_LINKED:
    'This asset is associated with a task; detach it from every task before moving it. Nothing was changed.',
  ASSET_PROJECT_CONFLICT:
    'This asset belongs to another project. Assets cannot be linked across projects.',
  ASSET_ASSOCIATION_CONFLICT:
    'This asset has another association; it must be resolved first. Nothing was changed.',
  ASSET_UNLINK_RETIRED:
    'A project link cannot be removed: the asset stays in its project. Use assets detach for a task link.',
  ASSETS_CONFIRMATION_REQUIRED:
    'This operation affects assets: pass --assets delete|leave for a task, or --assets delete|reassign for a project.',
  LIFECYCLE_STALE:
    'The affected assets changed since the preview. Nothing was changed; run the command again.',
};
export function allowFlags(args: Args, allowed: string[]) {
  const global = ['json', 'verbose', 'help', 'version', 'profile', 'url'];
  if (Object.keys(args.values).some((key) => !global.includes(key) && !allowed.includes(key)))
    throw new CliError('Unsupported flag for this command. Run prismage --help.');
}
export function human(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value !== 'object')
    return Array.from(String(value), (char) => {
      const code = char.codePointAt(0)!;
      return code < 32 || (code >= 127 && code <= 159) ? ' ' : char;
    }).join('');
  if (Array.isArray(value)) return value.map(human).join(', ');
  const record = value as Record<string, unknown>;
  if ('items' in record && Array.isArray(record.items)) {
    if (!record.items.length) return 'No results.';
    const rows = record.items as Record<string, unknown>[];
    const columns = [
      'id',
      'userId',
      'type',
      'name',
      'title',
      'email',
      'isAdmin',
      'identityKind',
      'isService',
      'level',
      'status',
      'scope',
      'action',
    ].filter((key) => rows.some((row) => key in row));
    if (!columns.length) return rows.map(human).join('\n\n');
    const label: Record<string, string> = {
      isAdmin: 'admin',
      identityKind: 'kind',
      isService: 'agent',
    };
    const labels = columns.map((key) => label[key] ?? key);
    const widths = columns.map((key, i) =>
      Math.max(labels[i]!.length, ...rows.map((row) => human(row[key]).length)),
    );
    return [
      labels.map((label, i) => label.padEnd(widths[i] ?? 0)).join('  '),
      ...rows.map((row) =>
        columns.map((key, i) => human(row[key]).padEnd(widths[i] ?? 0)).join('  '),
      ),
    ].join('\n');
  }
  return Object.entries(record)
    .map(([key, v]) => `${key.padEnd(14)} ${human(v)}`)
    .join('\n');
}
