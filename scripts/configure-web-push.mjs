import { createECDH, randomBytes } from 'node:crypto';
import { lstat, open, unlink } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';

const MANAGED = [
  'PUSH_ENABLED',
  'WEB_PUSH_VAPID_PUBLIC_KEY',
  'WEB_PUSH_VAPID_PRIVATE_KEY',
  'WEB_PUSH_VAPID_SUBJECT',
  'WEB_PUSH_VAPID_KEY_ID',
  'WEB_PUSH_ALLOWED_HOSTS',
  'CRON_SECRET',
  'PUSH_SCHEDULER_MODE',
  'PUSH_SCHEDULER_INTERVAL_SECONDS',
];

/** Generate an origin-specific Chrome configuration without printing secrets. */
export function chromeConfiguration(contact, enabled = false) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) || /[\r\n"\\]/.test(contact))
    throw new Error('Provide a valid technical contact email.');
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  const privateKey = Buffer.alloc(32);
  pair.getPrivateKey().copy(privateKey, 32 - pair.getPrivateKey().length);
  return {
    PUSH_ENABLED: String(enabled),
    WEB_PUSH_VAPID_PUBLIC_KEY: pair.getPublicKey().toString('base64url'),
    WEB_PUSH_VAPID_PRIVATE_KEY: privateKey.toString('base64url'),
    WEB_PUSH_VAPID_SUBJECT: `mailto:${contact}`,
    WEB_PUSH_VAPID_KEY_ID: `chrome-${randomBytes(8).toString('hex')}`,
    WEB_PUSH_ALLOWED_HOSTS: 'fcm.googleapis.com',
    CRON_SECRET: randomBytes(48).toString('base64url'),
    PUSH_SCHEDULER_MODE: enabled ? 'scheduled' : 'disabled',
    PUSH_SCHEDULER_INTERVAL_SECONDS: '60',
  };
}

function systemdQuote(value) {
  if (/[\r\n\0]/.test(value)) throw new Error('Unsupported path.');
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`;
}

export function timerFiles(origin, curlFile, secret) {
  return {
    curl: `url = ${JSON.stringify(`${origin}/api/internal/push/dispatch`)}\nheader = ${JSON.stringify(`Authorization: Bearer ${secret}`)}\n`,
    service: `[Unit]\nDescription=Prismage bounded Web Push dispatcher\n\n[Service]\nType=oneshot\nExecStart=/usr/bin/curl --fail --silent --show-error --max-time 25 --config ${systemdQuote(curlFile)}\nTimeoutStartSec=30\n`,
    timer:
      '[Unit]\nDescription=Prismage Web Push dispatch every minute\n\n[Timer]\nOnActiveSec=5s\nOnUnitActiveSec=60s\nAccuracySec=1s\n\n[Install]\nWantedBy=timers.target\n',
  };
}

/** Operator-only setup: never invoked by a build or a server startup. */
export async function configure({ envFile, contact, enable = false }) {
  const path = resolve(envFile);
  if (
    /[\r\n\0]/.test(path) ||
    !/^\.env(?:\.[A-Za-z0-9_-]+)*$/.test(basename(path)) ||
    basename(path) === '.env.example'
  )
    throw new Error('Use a private ignored .env file, never the versioned example.');
  // Reject symlinks and replace neither an existing release's keys nor live configuration.
  const handle = await open(path, 'r+');
  let created = [];
  let original;
  let envWritten = false;
  let originalMode;
  try {
    const info = await handle.stat();
    const link = await lstat(path);
    if (!info.isFile() || !link.isFile() || info.ino !== link.ino || info.dev !== link.dev)
      throw new Error('Environment file must be a regular, non-symlink file.');
    originalMode = info.mode & 0o777;
    original = await handle.readFile('utf8');
    const env = parseEnv(original);
    if (
      env.WEB_PUSH_VAPID_PRIVATE_KEY ||
      env.WEB_PUSH_VAPID_PUBLIC_KEY ||
      env.CRON_SECRET ||
      env.PUSH_ENABLED === 'true'
    )
      throw new Error(
        'Existing push keys, scheduler secret or enabled state found; refusing to rotate or overwrite.',
      );
    const url = new URL(env.APP_URL);
    if (url.protocol !== 'https:' || url.username || url.password)
      throw new Error('APP_URL must be a configured HTTPS origin.');
    const config = chromeConfiguration(contact, enable);
    const output = timerFiles(url.origin, `${path}.push.curl`, config.CRON_SECRET);
    // A new setup is explicit; never overwrite an existing timer or secret file.
    for (const [suffix, content] of [
      ['curl', output.curl],
      ['service', output.service],
      ['timer', output.timer],
    ]) {
      const file = `${path}.push.${suffix}`;
      const out = await open(file, 'wx', 0o600);
      created.push(file);
      try {
        await out.writeFile(content);
        await out.sync();
      } finally {
        await out.close();
      }
    }
    const kept = original.split('\n').filter((line) => {
      const key = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z_0-9]*)\s*=/.exec(line)?.[1];
      return !MANAGED.includes(key);
    });
    const text = `${kept.join('\n').trimEnd()}\n\n# Origin-specific Web Push; generated locally, never commit these secrets.\n${Object.entries(
      config,
    )
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join('\n')}\n`;
    await handle.chmod(0o600);
    envWritten = true;
    await handle.truncate(0);
    await handle.write(text, 0, 'utf8');
    await handle.sync();
    return { envFile: path, origin: url.origin, enabled: enable, files: created };
  } catch (error) {
    // Restore the previous environment on an ordinary setup failure.
    if (envWritten) {
      await handle.truncate(0);
      await handle.write(original, 0, 'utf8');
      await handle.sync();
      await handle.chmod(originalMode);
    }
    await Promise.all(created.map((file) => unlink(file)));
    throw error;
  } finally {
    await handle.close();
  }
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        'env-file': { type: 'string', default: '.env.local' },
        contact: { type: 'string' },
        enable: { type: 'boolean', default: false },
      },
    });
    const result = await configure({
      envFile: values['env-file'],
      contact: values.contact,
      enable: values.enable,
    });
    console.log(
      `Chrome configuration prepared for ${result.origin}. Push enabled flag: ${result.enabled}.`,
    );
    console.log('Keys and scheduler credentials were written to local 0600 files, not printed.');
    console.log(
      'Scheduler units are generated but NOT installed or started. No service was restarted.',
    );
    console.log(`Generated files: ${result.files.join(', ')}`);
    return 0;
  } catch {
    // Do not echo parse errors or environment values; they may contain credentials.
    console.error(
      'Push setup failed. Check the HTTPS APP_URL, contact, file permissions and absence of existing push keys/output files. No automatic rotation is supported.',
    );
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await main();
