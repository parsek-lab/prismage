import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import { and, eq, inArray } from 'drizzle-orm';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser } from '@playwright/test';
import { CLI_VERSION } from 'shared';

const testUrl = process.env.DATABASE_URL_TEST;
if (
  !testUrl ||
  new URL(testUrl).pathname !== '/prismage_test' ||
  testUrl === process.env.DATABASE_URL
)
  throw new Error('This smoke test requires a separate prismage_test database.');
process.env.DATABASE_URL = testUrl;
const { createApp } = await import('../server/src/app');
const { getDb, getSql } = await import('../server/src/db/client');
const { auditLog, cliDeviceRequests, projects, sessions, users } =
  await import('../server/src/db/schema');
const { hashToken } = await import('../server/src/lib/session');
const db = getDb();
const temp = await mkdtemp(join(tmpdir(), 'prismage-tarball-'));
const tarball = await readFile(resolve('web/public/cli/prismage-cli.tgz'));
const app = createApp();
app.get('/cli/prismage-cli.tgz', (c) =>
  c.body(new Uint8Array(tarball), 200, { 'Content-Type': 'application/gzip' }),
);
const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
await new Promise<void>((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const address = server.address();
assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
process.env.APP_URL = origin;
const env: NodeJS.ProcessEnv = {
  ...process.env,
  XDG_CONFIG_HOME: join(temp, 'config'),
  APPDATA: join(temp, 'config'),
};
delete env.PRISMAGE_URL;
delete env.PRISMAGE_TOKEN;
const prefix = join(temp, 'prefix');
const binary = join(prefix, 'bin', 'prismage');
const exec = promisify(execFile);
const id = randomUUID();
let deviceHash: string | undefined;
let web: ViteDevServer | undefined;
let browser: Browser | undefined;
let deviceProcess: ReturnType<typeof execFile> | undefined;
async function cli(args: string[], stdin?: string) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = execFile(binary, args, { cwd: temp, env }, (error, stdout, stderr) => {
      if (error)
        reject(
          new Error(
            `Installed CLI failed with exit ${error.code}; output withheld to protect credentials.`,
          ),
        );
      else resolve({ stdout, stderr });
    });
    child.stdin?.end(stdin);
  });
}
try {
  await db.insert(users).values({
    id,
    email: `${id}@tarball-test.invalid`,
    isAdmin: false,
    status: 'active',
    lastLoginAt: new Date(),
  });
  const session = randomBytes(32).toString('hex');
  await db
    .insert(sessions)
    .values({ id: hashToken(session), userId: id, expiresAt: new Date(Date.now() + 600_000) });
  const headers = {
    Cookie: `prismage_session=${session}`,
    'X-Requested-With': 'prismage',
    'Content-Type': 'application/json',
  };
  const tokenResponse = await fetch(`${origin}/api/tokens`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Tarball smoke', scope: 'write' }),
  });
  assert.equal(tokenResponse.status, 201);
  const token = ((await tokenResponse.json()) as { token: string }).token;
  const installation = await exec(
    'npm',
    [
      'install',
      '--global',
      '--prefix',
      prefix,
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      `${origin}/cli/prismage-cli.tgz`,
    ],
    { cwd: temp, env },
  );
  assert(!installation.stdout.includes(token));
  assert.equal((await cli(['--version'])).stdout.trim(), CLI_VERSION);
  const login = await cli(['login', '--url', origin, '--with-token'], token + '\n');
  assert(!JSON.stringify(login).includes(token));
  const created = JSON.parse(
    (await cli(['projects', 'create', '--name', 'Installed tarball project', '--json'])).stdout,
  ) as { id: string };
  assert(created.id);
  const list = JSON.parse((await cli(['projects', 'list', '--json'])).stdout) as {
    items: { id: string }[];
  };
  assert(list.items.some((item) => item.id === created.id));
  const webList = await (await fetch(`${origin}/api/projects`, { headers })).json();
  assert.deepEqual(list, webList);
  console.log(
    'Tarball E2E PASS: HTTP install into temp prefix, version, login --with-token, projects create, projects list --json, web/API parity.',
  );

  // Use ephemeral ports only. Browser authentication is a direct DB session fixture, never a minting endpoint.
  web = await createServer({
    root: resolve('web'),
    configFile: resolve('web/vite.config.ts'),
    server: { host: '127.0.0.1', port: 0, strictPort: true, proxy: { '/api': origin } },
  });
  await web.listen();
  const webAddress = web.httpServer!.address();
  assert(webAddress && typeof webAddress !== 'string');
  const webOrigin = `http://127.0.0.1:${webAddress.port}`;
  process.env.APP_URL = webOrigin;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  await context.addCookies([
    { name: 'prismage_session', value: session, url: webOrigin, httpOnly: true, sameSite: 'Lax' },
  ]);
  const page = await context.newPage();
  const deviceLogin = (deviceProcess = execFile(
    binary,
    ['--profile', 'device', 'login', '--url', webOrigin, '--no-browser', '--scope', 'read'],
    { cwd: temp, env },
  ));
  const deviceFinished = new Promise<number | null>((resolve) => {
    deviceLogin.once('exit', resolve);
    deviceLogin.once('error', () => resolve(1));
  });
  let diagnostics = '';
  await new Promise<void>((resolve, reject) => {
    deviceLogin.stderr!.on('data', (chunk) => {
      diagnostics += String(chunk);
      if (diagnostics.includes('Code:')) resolve();
    });
    deviceLogin.once('error', reject);
    deviceLogin.once('exit', () => {
      if (!diagnostics.includes('Code:'))
        reject(new Error('Device login exited before printing code.'));
    });
  });
  const userCode = /Code: ([A-Z]{4}-[A-Z]{4})/.exec(diagnostics)?.[1];
  assert(userCode);
  const [device] = await db
    .select()
    .from(cliDeviceRequests)
    .where(eq(cliDeviceRequests.userCode, userCode.replace('-', '')));
  assert(device);
  deviceHash = device.deviceCodeHash;
  await page.goto(`${webOrigin}/cli/activate?code=${userCode}`);
  await page.getByText('Token lifetime (days, 1–365)', { exact: true }).waitFor();
  await page.getByLabel('Type the code shown in your terminal to confirm').fill(userCode);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByText('Request handled. Return to your terminal.').waitFor();
  assert.equal(await deviceFinished, 0);
  assert.equal(
    (await cli(['--profile', 'device', 'whoami', '--json'])).stdout.trim(),
    JSON.stringify({
      id,
      email: `${id}@tarball-test.invalid`,
      name: null,
      avatarUrl: null,
      isAdmin: false,
      locale: 'en',
      theme: 'system',
    }),
  );
  await cli(['--profile', 'device', 'logout']);
  await cli(['logout']);
  await page.goto(`${webOrigin}/projects/${created.id}`);
  await page.getByRole('button', { name: 'Copy ID', exact: true }).click();
  assert.equal(await page.evaluate('navigator.clipboard.readText()'), created.id);
  await page.getByText('ID copied', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Copy link', exact: true }).click();
  assert.equal(
    await page.evaluate('navigator.clipboard.readText()'),
    `${webOrigin}/projects/${created.id}`,
  );
  await page.getByText('Link copied', { exact: true }).waitFor();
  console.log(
    'Tarball E2E PASS: real Chromium device approval, installed CLI polling, whoami, read/write logout, web Copy ID clipboard/toast.',
  );
} finally {
  if (deviceProcess && deviceProcess.exitCode === null) deviceProcess.kill('SIGTERM');
  await browser?.close();
  await web?.close();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  if (deviceHash)
    await db.delete(cliDeviceRequests).where(eq(cliDeviceRequests.deviceCodeHash, deviceHash));
  await db.delete(projects).where(
    inArray(
      projects.id,
      db
        .select({ id: auditLog.resourceId })
        .from(auditLog)
        .where(and(eq(auditLog.actorId, id), eq(auditLog.action, 'project.create'))),
    ),
  );
  await db.delete(auditLog).where(eq(auditLog.actorId, id));
  await db.delete(users).where(eq(users.id, id));
  await getSql().end();
  await rm(temp, { recursive: true, force: true });
}
