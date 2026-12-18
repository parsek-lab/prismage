import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CLI_VERSION } from 'shared';
import { writeConfig } from '../config';
import { parseChoice, terminalIO, type Choice, type IO } from '../context';
import { run } from '../run';

// Spec agent-task-default-access, CLI acceptance C1-C9.
const secret = `pmg_${'a'.repeat(43)}`;
const taskId = '00000000-0000-4000-8000-000000000001';
const projectId = '00000000-0000-4000-8000-000000000002';
const userId = '00000000-0000-4000-8000-000000000003';
const token = `v1:${'d'.repeat(64)}`;
const task = { id: taskId, title: 'Release' };
let directory: string;
let path: string;
let output: string[];
let errors: string[];
let answers: Choice[];
let io: IO & { choose: ReturnType<typeof vi.fn>; stdin: ReturnType<typeof vi.fn> };
let replies: { status: number; body: unknown }[];
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
const readOnly = (assigneeAccess: Record<string, unknown> = {}) => ({
  status: 409,
  body: {
    error: {
      code: 'ASSIGNEE_READ_ONLY',
      assigneeAccess: { canMakeEditable: true, precondition: token, ...assigneeAccess },
    },
  },
});
const writes = () =>
  fetcher.mock.calls
    .filter(([, init]) => init?.method === 'POST' || init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(String(init?.body)));
const update = ['tasks', 'update', taskId, '--assignee', userId];
const create = ['tasks', 'create', projectId, '--title', 'Release', '--assignee', userId];
const command = (argv: string[]) => run(argv, io, { path, env: {}, fetcher });

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'prismage-cli-access-'));
  path = join(directory, 'prismage', 'config.json');
  output = [];
  errors = [];
  answers = [];
  replies = [];
  io = {
    out: (s) => output.push(s),
    err: (s) => errors.push(s),
    stdin: vi.fn(async () => ''),
    secret: async () => '',
    confirm: vi.fn(async () => true),
    choose: vi.fn(async () => answers.shift() ?? 'cancel'),
    isTTY: true,
    sleep: async () => {},
    openBrowser: async () => {},
  };
  fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/cli/version'))
      return new Response(JSON.stringify({ version: CLI_VERSION }));
    if (init?.method !== 'POST' && init?.method !== 'PATCH') return new Response('{}');
    const next = replies.shift() ?? { status: 200, body: task };
    return new Response(JSON.stringify(next.body), { status: next.status });
  });
  await writeConfig(
    { current: 'default', profiles: { default: { url: 'https://example.test', token: secret } } },
    path,
  );
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it('C1 a TTY answer resends the identical body once: y makes it editable, n keeps it read-only', async () => {
  for (const [argv, answer, decision] of [
    [update, 'yes', 'make-editable'],
    [update, 'no', 'read-only'],
    [create, 'yes', 'make-editable'],
    [create, 'no', 'read-only'],
  ] as const) {
    fetcher.mockClear();
    replies = [readOnly()];
    answers = [answer];
    expect(await command([...argv])).toBe(0);
    const [first, second, ...rest] = writes();
    expect(rest).toEqual([]);
    expect(second).toEqual({ ...first, assigneeAccess: decision, accessPrecondition: token });
    expect(first).not.toHaveProperty('assigneeAccess');
  }
  expect(io.choose).toHaveBeenCalledTimes(4);
  expect(String(io.choose.mock.calls[0]![0])).toContain('[y/n/C]');
  expect(errors).toContain(
    'ASSIGNEE_READ_ONLY: The assignee would only be able to read this task.',
  );
});
it('C2 empty, unknown, EOF and abort answers cancel with exit 2 and no second request', async () => {
  for (const [answer, expected] of [
    ['', 'cancel'],
    ['maybe', 'cancel'],
    ['ye', 'cancel'],
    [' Y ', 'yes'],
    ['YES', 'yes'],
    ['n', 'no'],
    ['No', 'no'],
    ['c', 'cancel'],
    ['cancel', 'cancel'],
  ] as const)
    expect(parseChoice(answer)).toBe(expected);
  replies = [readOnly()];
  expect(await command(update)).toBe(2);
  expect(writes()).toHaveLength(1);
  expect(errors.at(-1)).toBe('Cancelled.');
});
it('C2 the terminal prompt reads one line and treats EOF as cancel', async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const ask = async (feed: (input: PassThrough) => void) => {
    const input = new PassThrough();
    Object.defineProperty(process, 'stdin', { configurable: true, value: input });
    try {
      const pending = terminalIO.choose('Make the task editable? ');
      feed(input);
      return await pending;
    } finally {
      Object.defineProperty(process, 'stdin', original);
    }
  };
  try {
    expect(await ask((input) => input.write('y\n'))).toBe('yes');
    expect(await ask((input) => input.write('n\n'))).toBe('no');
    expect(await ask((input) => input.write('\n'))).toBe('cancel');
    expect(await ask((input) => input.end())).toBe('cancel');
  } finally {
    write.mockRestore();
  }
});
it('C3/C4 without a terminal: the exact message, exit 6, one request, nothing read from stdin', async () => {
  io.isTTY = false;
  replies = [readOnly()];
  expect(await command(update)).toBe(6);
  expect(errors.at(-1)).toBe(
    'ASSIGNEE_READ_ONLY: The assignee would only be able to read this task. Answering requires an interactive terminal; to give write without a prompt, pass --teams <teamId>:write for the teams that should write.',
  );
  replies = [readOnly()];
  expect(await command(create)).toBe(6);
  const message = errors.at(-1)!;
  expect(message).toBe(
    'ASSIGNEE_READ_ONLY: The assignee would only be able to read this task. Answering requires an interactive terminal. Without one, create the task unassigned, then run tasks update <id> --assignee <user-id> --teams <teamId>:write ...',
  );
  expect(message).not.toContain('pass --teams');
  expect(message).not.toMatch(/tasks create[^.]*--teams/);
  expect(writes()).toHaveLength(2);
  expect(io.choose).not.toHaveBeenCalled();
  expect(io.stdin).not.toHaveBeenCalled();
});
it('C5 --yes never answers: create and update reject it before any request', async () => {
  expect(await command([...update, '--yes'])).toBe(2);
  expect(await command([...create, '--yes'])).toBe(2);
  expect(writes()).toHaveLength(0);
  expect(io.choose).not.toHaveBeenCalled();
});
it('C6 ACCESS_CHANGED or a second ASSIGNEE_READ_ONLY after the answer exits 6 without a second prompt', async () => {
  replies = [readOnly(), { status: 409, body: { error: { code: 'ACCESS_CHANGED' } } }];
  answers = ['yes'];
  expect(await command(update)).toBe(6);
  expect(errors.at(-1)).toBe(
    'ACCESS_CHANGED: The task permissions changed meanwhile; nothing was saved. Run the command again to answer the current question.',
  );
  replies = [readOnly(), readOnly()];
  answers = ['no', 'no'];
  expect(await command(update)).toBe(6);
  expect(io.choose).toHaveBeenCalledTimes(2);
  expect(writes()).toHaveLength(4);
});
it('C7 canMakeEditable false offers only No/Cancel; y cancels with the reason', async () => {
  replies = [readOnly({ canMakeEditable: false, reason: 'NO_ASSOCIATED_TEAMS' })];
  answers = ['yes'];
  expect(await command(update)).toBe(2);
  const prompt = String(io.choose.mock.calls[0]![0]);
  expect(prompt).toContain('[n/C]');
  expect(prompt).not.toContain('y =');
  expect(errors).toContain('Yes is not available: no team is associated with this task.');
  expect(errors.at(-1)).toBe('Cancelled.');
  expect(writes()).toHaveLength(1);
  replies = [readOnly({ canMakeEditable: false, reason: 'ASSIGNEE_NOT_IN_ASSOCIATED_TEAMS' })];
  answers = ['no'];
  expect(await command(update)).toBe(0);
  expect(writes()[2]).toMatchObject({ assigneeAccess: 'read-only', accessPrecondition: token });
});
it('C8 the printed envelope stays code-only and --json success is the raw server JSON', async () => {
  io.isTTY = false;
  replies = [readOnly()];
  expect(await command(['--json', ...update])).toBe(6);
  expect(errors).toEqual([JSON.stringify({ error: { code: 'ASSIGNEE_READ_ONLY' } })]);
  for (const line of [...errors, ...output]) {
    expect(line).not.toContain(token);
    expect(line).not.toContain('canMakeEditable');
  }
  io.isTTY = true;
  errors = [];
  replies = [readOnly()];
  answers = ['no'];
  expect(await command(['--json', ...update])).toBe(0);
  expect(output).toEqual([JSON.stringify(task)]);
  expect(errors.join('\n')).not.toContain(token);
});
