import { createECDH } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromeConfiguration, configure, timerFiles } from './configure-web-push.mjs';

const dirs = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function fixture(
  text = 'APP_URL=https://push.example.test\nDATABASE_URL=unchanged-test-value\nPUSH_ENABLED=false\n',
) {
  const dir = await mkdtemp(join(tmpdir(), 'prismage-push-setup-'));
  dirs.push(dir);
  const path = join(dir, '.env.local');
  await writeFile(path, text, { mode: 0o600 });
  return path;
}

test('generates matching P-256 keys, strict Chrome host and a separate secret', () => {
  const config = chromeConfiguration('operator@example.test');
  const pair = createECDH('prime256v1');
  pair.setPrivateKey(Buffer.from(config.WEB_PUSH_VAPID_PRIVATE_KEY, 'base64url'));
  assert.equal(pair.getPublicKey().toString('base64url'), config.WEB_PUSH_VAPID_PUBLIC_KEY);
  assert.equal(Buffer.from(config.WEB_PUSH_VAPID_PRIVATE_KEY, 'base64url').length, 32);
  assert.equal(config.WEB_PUSH_ALLOWED_HOSTS, 'fcm.googleapis.com');
  assert.equal(config.WEB_PUSH_VAPID_SUBJECT, 'mailto:operator@example.test');
  assert.equal(config.PUSH_ENABLED, 'false');
  assert.match(config.CRON_SECRET, /^[A-Za-z0-9_-]{43,128}$/);
  const other = chromeConfiguration('operator@example.test');
  assert.notEqual(config.CRON_SECRET, other.CRON_SECRET);
  assert.notEqual(config.WEB_PUSH_VAPID_PUBLIC_KEY, other.WEB_PUSH_VAPID_PUBLIC_KEY);
});

test('preserves unrelated environment values and writes private files without activation', async () => {
  const path = await fixture();
  const result = await configure({ envFile: path, contact: 'operator@example.test' });
  const env = parseEnv(await readFile(path, 'utf8'));
  assert.equal(env.DATABASE_URL, 'unchanged-test-value');
  assert.equal(env.PUSH_ENABLED, 'false');
  assert.equal(env.PUSH_SCHEDULER_MODE, 'disabled');
  assert.equal(result.enabled, false);
  for (const file of [path, ...result.files]) assert.equal((await stat(file)).mode & 0o777, 0o600);
  const unit = await readFile(`${path}.push.service`, 'utf8');
  assert.ok(!unit.includes(env.CRON_SECRET));
  assert.match(unit, /--config/);
  const curl = await readFile(`${path}.push.curl`, 'utf8');
  assert.ok(curl.includes(env.CRON_SECRET));
  assert.ok(curl.includes('https://push.example.test/api/internal/push/dispatch'));
});

test('requires explicit enable flag to prepare scheduled mode', async () => {
  const path = await fixture();
  await configure({ envFile: path, contact: 'operator@example.test', enable: true });
  const env = parseEnv(await readFile(path, 'utf8'));
  assert.equal(env.PUSH_ENABLED, 'true');
  assert.equal(env.PUSH_SCHEDULER_MODE, 'scheduled');
  assert.equal(env.PUSH_SCHEDULER_INTERVAL_SECONDS, '60');
});

test('refuses existing credentials rather than rotating or sharing them', async () => {
  for (const line of [
    'WEB_PUSH_VAPID_PRIVATE_KEY=private',
    'WEB_PUSH_VAPID_PUBLIC_KEY=public',
    'CRON_SECRET=already-configured',
    'PUSH_ENABLED=true',
  ]) {
    const original = `APP_URL=https://push.example.test\n${line}\n`;
    const path = await fixture(original);
    await assert.rejects(configure({ envFile: path, contact: 'operator@example.test' }));
    assert.equal(await readFile(path, 'utf8'), original);
  }
});

test('rejects invalid contacts and insecure origins before creating output', async () => {
  for (const [url, contact] of [
    ['http://push.example.test', 'operator@example.test'],
    ['https://push.example.test', 'invalid'],
    ['https://push.example.test', 'evil\nHEADER=x@example.test'],
  ]) {
    const original = `APP_URL=${url}\n`;
    const path = await fixture(original);
    await assert.rejects(configure({ envFile: path, contact }));
    assert.equal(await readFile(path, 'utf8'), original);
    await assert.rejects(stat(`${path}.push.curl`));
  }
});

test('does not overwrite existing output and cleans partial new files', async () => {
  const path = await fixture();
  const original = await readFile(path, 'utf8');
  await writeFile(`${path}.push.timer`, 'existing operator unit');
  await assert.rejects(configure({ envFile: path, contact: 'operator@example.test' }));
  assert.equal(await readFile(path, 'utf8'), original);
  assert.equal(await readFile(`${path}.push.timer`, 'utf8'), 'existing operator unit');
  await assert.rejects(stat(`${path}.push.curl`));
  await assert.rejects(stat(`${path}.push.service`));
});

test('rejects an environment symlink', async () => {
  const path = await fixture();
  const link = `${path}.link`;
  await symlink(path, link);
  await assert.rejects(configure({ envFile: link, contact: 'operator@example.test' }));
  assert.ok(!(await readFile(path, 'utf8')).includes('PRIVATE_KEY'));
});

test('escapes systemd path specifiers and never embeds secrets in units', () => {
  const output = timerFiles(
    'https://push.example.test',
    '/private/path with % and "quote"/.env.push.curl',
    'example-secret',
  );
  assert.ok(output.service.includes('%%'));
  assert.ok(output.service.includes('\\"quote\\"'));
  assert.ok(!output.service.includes('example-secret'));
  assert.ok(!output.timer.includes('example-secret'));
  assert.match(output.timer, /OnUnitActiveSec=60s/);
  assert.match(output.service, /TimeoutStartSec=30/);
});
