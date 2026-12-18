import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { completion } from './completion';

const shells = ['bash', 'zsh', 'fish', 'powershell'] as const;

const project = '10000000-0000-4000-8000-000000000001';
const destination = '10000000-0000-4000-8000-000000000002';
const asset = '10000000-0000-4000-8000-000000000003';

/** Drives the generated bash function with real COMP_WORDS/COMP_CWORD and nothing else. */
function complete(
  script: string,
  words: string[],
): { status: number | null; suggestions: string[]; stderr: string } {
  const directory = mkdtempSync(join(tmpdir(), 'prismage-completion-'));
  const scriptPath = join(directory, 'completion.bash');
  writeFileSync(scriptPath, `${script}\n`);
  const runner = [
    'source "$1"',
    'shift',
    'COMP_WORDS=("$@")',
    'COMP_CWORD=$(( ${#COMP_WORDS[@]} - 1 ))',
    'COMPREPLY=()',
    '_prismage_complete',
    'printf "%s\\n" "${COMPREPLY[@]}"',
  ].join('\n');
  const result = spawnSync('bash', ['-c', runner, 'probe', scriptPath, ...words], {
    encoding: 'utf8',
  });
  rmSync(directory, { recursive: true, force: true });
  return {
    status: result.status,
    suggestions: result.stdout.split('\n').filter(Boolean),
    stderr: result.stderr,
  };
}

describe('lifecycle-scoped shell completion', () => {
  it.each(shells)('offers the lifecycle commands and flags in %s', (shell) => {
    const script = completion(shell);
    for (const token of ['rename', 'detach', 'unlink', '--assets', '--project', '--transfer'])
      expect(script, token).toContain(token);
    expect(script).toContain('delete leave');
    expect(script).toContain('delete reassign');
    // The previous top-level surface stays available.
    for (const token of ['projects', 'tasks', 'assets', 'push', 'profile', 'health'])
      expect(script, token).toContain(token);
    // Pure offline: no request, credential or URL is embedded in a completion script.
    expect(script).not.toContain('http');
    expect(script).not.toContain('PRISMAGE_TOKEN');
  });

  it.each(shells)('rejects an unknown shell in %s mode', (shell) => {
    expect(() => completion(`${shell}-unknown`)).toThrow('Expected completion');
  });

  const bash = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' });
  const bashAvailable = bash.status === 0;

  it.skipIf(!bashAvailable)('completes contextually in a real bash shell', () => {
    const directory = mkdtempSync(join(tmpdir(), 'prismage-completion-'));
    const script = join(directory, 'completion.bash');
    const runner = join(directory, 'run.bash');
    writeFileSync(script, `${completion('bash')}\n`);
    // The runner drives the generated function exactly as bash does during completion.
    writeFileSync(
      runner,
      `source ${JSON.stringify(script)}
run() {
  COMP_WORDS=("$@")
  COMP_CWORD=$(( ${'${#COMP_WORDS[@]}'} - 1 ))
  COMPREPLY=()
  _prismage_complete
  printf '%s\\n' "${'${COMPREPLY[@]}'}"
}
echo "-- assets"
run prismage assets ""
echo "-- tasks delete --assets"
run prismage tasks delete 10000000-0000-4000-8000-000000000003 --assets ""
echo "-- tasks move flag"
run prismage tasks move 10000000-0000-4000-8000-000000000003 --""
echo "-- projects delete --assets"
run prismage projects delete 10000000-0000-4000-8000-000000000001 --assets ""
echo "-- projects reassign flags"
run prismage projects delete 10000000-0000-4000-8000-000000000001 --assets reassign --""
echo "-- top level"
run prismage pro""
`,
    );
    const result = spawnSync('bash', [runner], { encoding: 'utf8' });
    rmSync(directory, { recursive: true, force: true });
    expect(result.status).toBe(0);
    const output = result.stdout;
    expect(output).toContain('-- assets\nrename\ndetach\nunlink');
    expect(output).toContain('-- tasks delete --assets\ndelete\nleave');
    expect(output).toContain('-- tasks move flag\n--project\n--yes');
    expect(output).toContain('-- projects delete --assets\ndelete\nreassign');
    expect(output).toContain('-- projects reassign flags\n--project\n--transfer\n--yes');
    expect(output).toContain('-- top level\nprojects');
  });
});

describe('bash lifecycle flag completion regressions', () => {
  const bash = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' });
  const bashAvailable = bash.status === 0;
  const script = completion('bash');

  const positives: [string, string[], string[]][] = [
    [
      'the transfer flag right after the reassign choice',
      ['prismage', 'projects', 'delete', project, '--assets', 'reassign', '--tr'],
      ['--transfer'],
    ],
    [
      'the transfer flag after the destination project value',
      [
        'prismage',
        'projects',
        'delete',
        project,
        '--assets',
        'reassign',
        '--project',
        destination,
        '--tr',
      ],
      ['--transfer'],
    ],
    [
      'the transfer flag again after a previous transfer value',
      [
        'prismage',
        'projects',
        'delete',
        project,
        '--assets',
        'reassign',
        '--project',
        destination,
        '--transfer',
        asset,
        '--tr',
      ],
      ['--transfer'],
    ],
    [
      'the project flag after the destination project value',
      [
        'prismage',
        'projects',
        'delete',
        project,
        '--assets',
        'reassign',
        '--project',
        destination,
        '--pro',
      ],
      ['--project'],
    ],
    [
      'the reassignment flags with a lifecycle flag before the current word',
      ['prismage', 'projects', 'delete', project, '--assets', 'reassign', '--yes', '--tr'],
      ['--transfer'],
    ],
    ['the task delete yes flag', ['prismage', 'tasks', 'delete', asset, '--y'], ['--yes']],
    [
      'the task delete yes flag after the assets value',
      ['prismage', 'tasks', 'delete', asset, '--assets', 'delete', '--y'],
      ['--yes'],
    ],
  ];

  it.skipIf(!bashAvailable).each(positives)(
    'offers %s without shell errors',
    (_label, words, expected) => {
      expect(complete(script, words)).toEqual({ status: 0, suggestions: expected, stderr: '' });
    },
  );

  const negatives: [string, string[]][] = [
    ['without a reassignment choice', ['prismage', 'projects', 'delete', project, '--tr']],
    [
      'with the delete assets choice',
      ['prismage', 'projects', 'delete', project, '--assets', 'delete', '--tr'],
    ],
    [
      'with the transfer value already entered but no reassignment choice',
      ['prismage', 'projects', 'delete', project, '--transfer', asset, '--tr'],
    ],
  ];

  it.skipIf(!bashAvailable).each(negatives)(
    'does not offer reassignment-only flags %s',
    (_label, words) => {
      expect(complete(script, words)).toEqual({ status: 0, suggestions: [], stderr: '' });
    },
  );

  const values: [string, string[], string[]][] = [
    [
      'the project identifier after the project flag',
      ['prismage', 'projects', 'delete', project, '--assets', 'reassign', '--project', ''],
      [],
    ],
    [
      'the asset identifier after the transfer flag',
      ['prismage', 'projects', 'delete', project, '--assets', 'reassign', '--transfer', ''],
      [],
    ],
    [
      'the assets choices of projects delete',
      ['prismage', 'projects', 'delete', project, '--assets', ''],
      ['delete', 'reassign'],
    ],
    [
      'the assets choices of tasks delete',
      ['prismage', 'tasks', 'delete', asset, '--assets', ''],
      ['delete', 'leave'],
    ],
    ['the task move flags', ['prismage', 'tasks', 'move', asset, '--p'], ['--project']],
    ['the assets commands', ['prismage', 'assets', ''], ['rename', 'detach', 'unlink']],
    ['the top-level commands', ['prismage', 'pro'], ['projects', 'properties', 'profile']],
  ];

  it.skipIf(!bashAvailable).each(values)('completes %s', (_label, words, expected) => {
    expect(complete(script, words)).toEqual({ status: 0, suggestions: expected, stderr: '' });
  });

  it.skipIf(!bashAvailable)('generates a syntactically valid bash script', () => {
    const directory = mkdtempSync(join(tmpdir(), 'prismage-completion-'));
    const scriptPath = join(directory, 'completion.bash');
    writeFileSync(scriptPath, `${script}\n`);
    const result = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
    rmSync(directory, { recursive: true, force: true });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });
});
