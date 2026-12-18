#!/usr/bin/env node
// Prints a changelog draft from the commits after the newest cursor in the web changelog.
// Needs full git history: run it locally, never in the Vercel build (shallow clone).
// The draft is raw material: rewrite it in plain user language before committing.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ENTRIES = fileURLToPath(new URL('../web/src/features/changelog/entries.ts', import.meta.url));
// Conventional scopes that never change what users see.
const INTERNAL_SCOPES = new Set(['db', 'test', 'ci', 'deps', 'infra', 'deploy', 'build', 'e2e']);
const SEP = '\x1f';

/** Newest week comes first in the data, so the first cursor is the latest. */
export function latestCursor(source) {
  const match = /commit:\s*'([0-9a-f]{7,40})'/.exec(source);
  if (!match) throw new Error('No commit cursor found in the changelog entries');
  return match[1];
}

/**
 * Lines formatted as `week SEP sha SEP parents SEP subject`. Keeps user-facing feat/fix
 * commits and human-written merge summaries, grouped by ISO week, newest week first.
 */
export function draftFromLog(log) {
  const weeks = new Map();
  for (const line of log.split('\n')) {
    if (!line.trim()) continue;
    const [week, sha, parents, subject] = line.split(SEP);
    const merge = parents.trim().split(' ').length > 1;
    let keep;
    if (merge) {
      keep =
        !/^Merge (branch|commit|remote-tracking branch) /.test(subject) &&
        !/^Merge \S+ into /.test(subject);
    } else {
      const cc = /^(feat|fix)(?:\(([^)]+)\))?!?:/.exec(subject);
      keep = Boolean(cc) && !INTERNAL_SCOPES.has(cc[2] ?? '');
    }
    if (!keep) continue;
    if (!weeks.has(week)) weeks.set(week, []);
    weeks.get(week).push(`- ${merge ? 'merge: ' : ''}${subject} (${sha})`);
  }
  return [...weeks.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([week, lines]) => `## ${week}\n\n${lines.join('\n')}`)
    .join('\n\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cursor = process.argv[2] ?? latestCursor(readFileSync(ENTRIES, 'utf8'));
  const log = execFileSync(
    'git',
    ['log', `${cursor}..HEAD`, '--date=format:%G-W%V', `--format=%ad${SEP}%h${SEP}%p${SEP}%s`],
    { encoding: 'utf8' },
  );
  const draft = draftFromLog(log);
  console.log(draft || `No user-facing commits after ${cursor}.`);
  if (draft)
    console.log(
      `\nNew cursor: ${execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()}`,
    );
}
