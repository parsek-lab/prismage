// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) =>
  readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
const skillFile = read('skills/prismage-cli/SKILL.md');
// The agent guide ships inside the CLI; the skill only points to it.
const skill = ['index', 'workflow', 'tasks', 'notifications', 'encryption', 'account']
  .map((topic) => read(`cli/guide/${topic}.md`))
  .join('\n');
// Agent install/update instructions live in their own published file, linked from INSTALL.md.
const installGuide = read('docs/cli/SKILL-INSTALL.md');
const fullGuide = read('docs/cli/INSTALL.md');
const buildScript = readFileSync(new URL('../../../../cli/build.mjs', import.meta.url), 'utf8');

it('requires reading task notes and respecting deferrals before taking a task over', () => {
  expect(skill).toContain('## Task handover');
  expect(skill).toContain('Before taking a task over, read its additional notes.');
  expect(skill).toContain('prismage tasks show <task-id> --json');
  expect(skill).toContain('noteCount');
  expect(skill).toContain('prismage tasks notes <task-id> --json');
  expect(skill).toContain('prismage notes list <project-id> --json');
  expect(skill).toContain('prismage notes show <note-id> --json');
  expect(skill).toContain('200-note cap');
  expect(skill).toContain('explicit deferrals');
});

it('requires real subtasks and complete Prismage item references', () => {
  expect(skill).toContain('create actual subtasks with `--parent <task-id>`');
  expect(skill).toContain('clear instructions for each');
  expect(skill).toContain('full name and full UUID; never abbreviate either');
});

it('uses appropriate Markdown without making descriptions or notes needlessly long', () => {
  expect(skill).toContain('## Markdown descriptions and notes');
  for (const element of [
    'numbered lists',
    'bullet lists',
    'checklists',
    'headings',
    'inline code',
    'fenced code blocks',
    'links',
    'tables',
    'blockquotes',
  ]) {
    expect(skill).toContain(element);
  }
  expect(skill).toContain('keep simple text plain when formatting adds no value');
  expect(skill).toContain('Formatting must not make notes longer');
});

it('keeps notes optional and essential instead of requiring worker metadata on every handover', () => {
  expect(skill).toContain('## Concise task notes');
  expect(skill).toContain(
    'Add a note only when it conveys an essential result, decision, blocker or handoff',
  );
  expect(skill).toContain('1–3 short bullets');
  expect(skill).toContain('no more than 5 lines total');
  expect(skill).toContain('Keep safety-critical information');
  expect(skill).toContain('Distinguish checks you ran from checks reported by a worker');
  expect(skill).toContain('Do not repeat task descriptions, assignment metadata');
  expect(skill).toContain('Keep secrets out of both notes and reports');
  expect(skill).not.toContain('Two mandatory steps');
  expect(skill).not.toContain('On taking it over, add a note recording the worker');
  expect(skill).not.toContain('add the handover note described');
  expect(skill).not.toContain('Assigned worker <workspace>:<worker>; harness:');
});

it('preserves JSON, secret handling and newer CLI capabilities', () => {
  expect(skill).toContain('Always pass `--json` and parse the output');
  expect(skill).toContain('Never pass tokens as arguments.');
  expect(skill).not.toMatch(/--token\s/);
  for (const rule of [
    '# Encrypted properties',
    'TASK_ARCHIVED',
    'users create-service',
    'task_note_added',
    '--clear-tags',
    'schedule <id>',
  ]) {
    expect(skill).toContain(rule);
  }
});

it('keeps the published install guide aligned with the concise Markdown note policy', () => {
  expect(installGuide).toContain('Read the task notes before starting');
  expect(installGuide).toContain('prismage tasks notes <task-id> --json');
  expect(installGuide).toContain('prismage notes show <note-id> --json');
  expect(installGuide).toContain('Create actual subtasks');
  expect(installGuide).toContain('Write task descriptions and notes in Markdown');
  expect(installGuide).toContain('1–3 short bullets');
  expect(installGuide).toContain('no more than 5 lines');
  expect(installGuide).not.toContain('The skill requires two steps on every task handover');
  expect(installGuide).not.toContain('Then record the worker in a note');
});

it('asks which profile to use when several exist instead of changing the shared default', () => {
  expect(skill).toContain(
    'shows more than one profile and the user has not named one, ask which to use',
  );
  expect(skill).toContain('pass `--profile <name>` on every call');
  expect(skill).toContain('Never run `config use`');
  expect(skill).toContain('1. Profile: `prismage config list --json`');
});

it('keeps the skill a thin pointer to the guide bundled with the installed CLI', () => {
  expect(skillFile).toMatch(/^---\nname: prismage-cli\n/);
  expect(skillFile).toContain('Run `prismage guide`');
  expect(skillFile).toContain('prismage guide workflow');
  expect(skillFile).toContain('installed CLI is too old');
  expect(skillFile).toContain('never pass tokens or passwords as arguments');
  expect(skillFile.split('\n').length).toBeLessThan(25);
});

it('runs the read-only profile summary only on the exact standalone command', () => {
  for (const text of [skillFile, skill, installGuide]) {
    expect(text).toContain('the user’s message is exactly `/prismage-cli`');
    expect(text).not.toContain('`/skill:prismage-cli`');
  }
  expect(skillFile).toContain('"Skill command: profile summary"');
  expect(skill).toContain('## Skill command: profile summary');
  for (const text of [skillFile, skill])
    expect(text).toContain('prismage summary --all-profiles --json');
  expect(skill).toContain(
    'Notifications: N unread · Tasks: N overdue, N due soon, N todo, N doing',
  );
  // The summary only counts: no command that marks read or deletes notifications.
  const summary = skill.split('## Skill command: profile summary')[1]?.split('\n## ')[0] ?? '';
  for (const text of [skillFile, summary]) {
    expect(text).not.toContain('notifications inbox');
    expect(text).not.toContain('notifications prune');
  }
});

it('excludes unrelated session results from specific requests', () => {
  for (const text of [skillFile, skill, installGuide]) {
    expect(text).toContain('For any specific request, show only the information requested');
  }
  for (const text of [skillFile, skill]) {
    expect(text).toContain(
      'Do not include unrelated results from session checks, even on the first use of the session.',
    );
  }
  expect(skill).not.toContain(
    'Tell the user the profile name and URL in use, the counts and the items',
  );
});

it('links the agent skill instructions from the extended install guide', () => {
  expect(fullGuide).toContain('[SKILL-INSTALL.md](SKILL-INSTALL.md)');
  expect(installGuide).toContain('curl -fsSL <APP_URL>/cli/prismage-cli-SKILL.md');
  expect(installGuide).toContain('is a symbolic link');
  expect(read('cli/build.mjs')).toContain('SKILL-INSTALL.md');
});

it('ships the versioned skill file in the downloadable CLI distribution', () => {
  expect(buildScript).toContain('../skills/prismage-cli/SKILL.md');
  expect(buildScript).toContain('prismage-cli-SKILL.md');
});
