// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const text = (path: string) => readFileSync(`${REPO_ROOT}${path}`, 'utf8');
const envExample = text('.env.example');
const runbook = text('docs/push-runbook.md');

describe('disabled shipping configuration', () => {
  it('ships push off, with every sender setting empty or commented', () => {
    const active = envExample
      .split('\n')
      .filter((line) => line.trim() && !line.trim().startsWith('#'))
      .filter((line) => /PUSH|CRON/.test(line));
    expect(active).toEqual(['PUSH_ENABLED=false']);
    expect(envExample).toContain('# WEB_PUSH_ALLOWED_HOSTS=');
    expect(envExample).toContain('# PUSH_SCHEDULER_MODE=disabled');
  });

  it('contains no key-like secret in the example or the runbook', () => {
    for (const source of [envExample, runbook]) {
      expect(source).not.toMatch(/[A-Za-z0-9_-]{43,}/);
      expect(source).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY/);
    }
    expect(envExample).toMatch(/VAPID_SUBJECT=mailto:push-contact@example\.invalid/);
  });

  it('adds no active schedule to the Vercel configuration or the build pipeline', () => {
    expect(JSON.parse(text('vercel.json'))).not.toHaveProperty('crons');
    expect(text('bitbucket-pipelines.yml')).not.toMatch(/dispatch|CRON_SECRET/);
  });
});

describe('English activation runbook', () => {
  it.each([
    'shared production database',
    '0037_push_notifications',
    'Function time limit of at least 30 s',
    'Real-device evidence',
    'WEB_PUSH_ALLOWED_HOSTS',
    'scheduler cadence and any paid plan',
    'retention of ownership tombstones',
    'one file per origin',
    'Self-hosted (prerequisite, not applied here)',
    'This repository does not edit',
    'kerberos',
  ])('states: %s', (phrase) => {
    expect(runbook.replace(/\s+/g, ' ').toLowerCase()).toContain(phrase.toLowerCase());
  });

  it('keeps the scheduler secret out of command arguments', () => {
    const command = runbook.match(/^curl .*$/m)?.[0] ?? '';
    expect(command).toBe(
      'curl --fail --silent --show-error --max-time 25 --config /run/secrets/prismage-push-dispatch.curl',
    );
    expect(command).not.toMatch(/Bearer|CRON_SECRET|https?:/);
    expect(runbook).toContain('`0600`');
  });
});
