// Install and exercise the actual downloadable CLI without a database or Blob credentials.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const { version } = JSON.parse(await readFile(resolve('cli/package.json'), 'utf8'));
const tarball = await readFile(resolve('web/public/cli/prismage-cli.tgz'));
// The published agent skill must match the versioned Markdown and concise-note guidance.
const publishedSkill = await readFile(resolve('web/public/cli/prismage-cli-SKILL.md'), 'utf8');
const versionedSkill = await readFile(resolve('skills/prismage-cli/SKILL.md'), 'utf8');
assert.equal(publishedSkill, versionedSkill, 'published SKILL.md differs from the source skill');
for (const name of ['INSTALL.md', 'API-COVERAGE.md', 'SKILL-INSTALL.md']) {
  assert.equal(
    await readFile(resolve(`web/public/cli/${name}`), 'utf8'),
    await readFile(resolve(`docs/cli/${name}`), 'utf8'),
    `published ${name} differs from its versioned source`,
  );
}
assert.ok(
  publishedSkill.includes('prismage guide'),
  'published SKILL.md does not point to prismage guide',
);
// The web build must ship the generated worker and manifest as root static files.
for (const file of ['push-sw.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'])
  assert.deepEqual(
    await readFile(resolve(`web/dist/${file}`)),
    await readFile(resolve(`web/public/${file}`)),
    `web/dist/${file} differs from web/public/${file}`,
  );
const pushPreferences = {
  pushEnabled: false,
  revision: 4,
  types: {
    task_assigned: true,
    project_shared: true,
    note_mentioned: true,
    task_mentioned: true,
    task_status_changed: false,
    task_note_added: false,
  },
};
// Exactly the strict `summarySchema` shape (shared/src/summary.ts), distinct values per count.
const summaryCounts = { unreadNotifications: 1, overdue: 2, dueSoon: 3, todo: 4, doing: 5 };
const temp = await mkdtemp(join(tmpdir(), 'prismage-distribution-'));
const id = '00000000-0000-4000-8000-000000000001';
const projectId = '00000000-0000-4000-8000-000000000002';
const token = `pmg_${'a'.repeat(43)}`;
const person = { id, name: 'Test', email: 'test@example.invalid', avatarUrl: null };
const noteEvent = {
  id,
  type: 'task_note_added',
  resourceType: 'note',
  resourceId: '00000000-0000-4000-8000-000000000003',
  projectId,
  actor: person,
  context: { projectName: 'Project', taskTitle: null, projectLevel: 'read' },
  payload: null,
  readAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  futureField: 'preserved',
};
const task = {
  id,
  projectId,
  projectName: 'Project',
  title: 'Task',
  description: null,
  status: 'todo',
  assignee: person,
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 1, ownIgnored: false },
  tags: ['release'],
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite: true,
  teamOverride: false,
  teams: [],
  createdBy: person,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
// Match the real task-owned project asset DTO, not a partial response.
const attachedAsset = {
  id,
  projectId,
  projectName: 'Project',
  asset: {
    id,
    kind: 'link',
    status: 'ready',
    name: 'Docs',
    blobPathname: null,
    url: 'https://example.invalid/docs',
    contentType: null,
    sizeBytes: null,
    uploader: person,
    createdAt: task.createdAt,
    canDelete: true,
  },
  createdBy: id,
  createdAt: task.createdAt,
  tags: [],
  teamOverride: false,
  teams: [],
  canUnlink: false,
  canRemove: true,
  taskOwned: true,
  task: { id, title: task.title },
};
let mode = 'valid';
const propertySecret = 'installed-cli-secret-canary\n🔐\n';
let encryptedProperty;
const requests = [];
const server = createServer(async (req, res) => {
  requests.push(`${req.method} ${req.url}`);
  if (req.method === 'GET' && req.url === '/cli/prismage-cli.tgz') {
    res.setHeader('Content-Type', 'application/gzip');
    return res.end(tarball);
  }
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'GET' && req.url === '/api/cli/version')
    return res.end(JSON.stringify({ version }));
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }));
  }
  if (
    (req.method === 'POST' && req.url === `/api/projects/${projectId}/properties`) ||
    (req.method === 'PATCH' && req.url === `/api/properties/${encryptedProperty?.id}`)
  ) {
    let body = '';
    for await (const chunk of req) body += chunk;
    assert(!body.includes('installed-cli-secret-canary'));
    const input = JSON.parse(body);
    assert.equal(input.encrypted, true);
    const parts = input.value.split(':');
    assert.equal(parts[0], 'prismage');
    assert.equal(parts[1], 'e2ee');
    assert.equal(parts[2], '1');
    assert.equal(parts.length, 7);
    encryptedProperty = { id: parts[3], value: input.value, futureField: 'preserved' };
    res.statusCode = req.method === 'POST' ? 201 : 200;
    return res.end(JSON.stringify(encryptedProperty));
  }
  if (req.method === 'GET' && req.url === `/api/properties/${encryptedProperty?.id}`)
    return res.end(JSON.stringify(encryptedProperty));
  if (req.method === 'GET' && req.url === `/api/projects/${projectId}/properties`)
    return res.end(JSON.stringify({ items: [encryptedProperty], futureList: true }));
  if (req.method === 'GET' && req.url === `/api/tasks/${id}`) {
    if (mode === 'invalid')
      return res.end(JSON.stringify({ ...task, projectName: 42, [token]: token }));
    if (mode !== 'not-found') return res.end(JSON.stringify(task));
  }
  if (
    (req.method === 'POST' && req.url === `/api/projects/${projectId}/tasks`) ||
    (req.method === 'PATCH' && req.url === `/api/tasks/${id}`)
  ) {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    if (!Array.isArray(input.tags)) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { code: 'VALIDATION_ERROR' } }));
    }
    return res.end(JSON.stringify({ ...task, ...input }));
  }
  if (req.method === 'POST' && req.url === `/api/projects/${projectId}/assets`) {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    const expected = {
      kind: 'link',
      name: 'Docs',
      url: 'https://example.invalid/docs',
      taskId: id,
    };
    if (JSON.stringify(input) !== JSON.stringify(expected)) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { code: 'VALIDATION_ERROR' } }));
    }
    res.statusCode = 201;
    return res.end(JSON.stringify(attachedAsset));
  }
  if (req.method === 'GET' && req.url === `/api/tasks/${id}/notes`)
    return res.end(JSON.stringify({ items: [], futureField: 'compatible' }));
  if (req.method === 'GET' && req.url.startsWith(`/api/projects/${projectId}/tasks?`)) {
    const query = new URL(req.url, 'http://localhost').searchParams;
    assert.equal(query.get('statuses'), 'todo,doing');
    assert.equal(query.get('tags'), 'agent,frontend');
    assert.equal(query.get('includeChildren'), 'true');
    return res.end(JSON.stringify({ items: [task] }));
  }
  if (req.method === 'GET' && req.url === '/api/users/mentionable')
    return res.end(JSON.stringify({ items: [person] }));
  if (req.method === 'POST' && req.url === '/api/notifications/read-all')
    return res.end(JSON.stringify({ unreadCount: 0 }));
  if (req.method === 'GET' && req.url === '/api/push/preferences')
    return res.end(JSON.stringify(pushPreferences));
  if (req.method === 'PATCH' && req.url === '/api/push/preferences') {
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.deepEqual(JSON.parse(body), {
      revision: 4,
      pushEnabled: true,
      types: { task_status_changed: true, task_note_added: true },
    });
    return res.end(
      JSON.stringify({
        ...pushPreferences,
        types: { ...pushPreferences.types, task_status_changed: true, task_note_added: true },
        pushEnabled: true,
        revision: 5,
      }),
    );
  }
  if (req.method === 'GET' && req.url === '/api/summary')
    return res.end(JSON.stringify(summaryCounts));
  if (req.method === 'GET' && req.url === '/api/notifications?unread=true')
    return res.end(JSON.stringify({ items: [noteEvent], unreadCount: 1 }));
  if (req.method === 'POST' && req.url === `/api/notifications/${id}/read`)
    return res.end(JSON.stringify({ unreadCount: 0 }));
  if (req.method === 'GET' && req.url === '/api/notifications/stale-read?olderThanDays=7')
    return res.end(JSON.stringify({ count: 2 }));
  if (req.method === 'DELETE' && req.url === '/api/notifications/stale-read?olderThanDays=7')
    return res.end(JSON.stringify({ deletedCount: 2, unreadCount: 0 }));
  if (req.method === 'GET' && req.url === '/api/notifications')
    return res.end(JSON.stringify({ items: [noteEvent], unreadCount: 1 }));
  if (req.method === 'GET' && req.url === `/api/notifications/${id}`)
    return res.end(JSON.stringify(noteEvent));
  if (req.method === 'PUT' && req.url === `/api/tasks/${id}/rank`) {
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.deepEqual(JSON.parse(body), { beforeId: null });
    res.statusCode = 204;
    return res.end();
  }
  if (req.method === 'PATCH' && req.url === '/api/users/me') {
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.deepEqual(JSON.parse(body), { name: null, locale: 'en', theme: 'dark' });
    return res.end(JSON.stringify({ ...person, name: null, locale: 'en', theme: 'dark' }));
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: token } }));
});
let listening = false;
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  listening = true;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const prefix = join(temp, 'prefix');
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(temp, 'config'),
    APPDATA: join(temp, 'config'),
    PRISMAGE_URL: origin,
    PRISMAGE_TOKEN: token,
  };
  const install = await exec(
    'npm',
    [
      'install',
      '--global',
      '--prefix',
      prefix,
      '--cache',
      join(temp, 'cache'),
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      `${origin}/cli/prismage-cli.tgz`,
    ],
    { cwd: temp, env },
  );
  assert(!(install.stdout + install.stderr).includes(token));
  const binary = join(prefix, process.platform === 'win32' ? 'prismage.cmd' : 'bin/prismage');
  async function cli(args) {
    try {
      return { ...(await exec(binary, args, { cwd: temp, env })), code: 0 };
    } catch (error) {
      if (typeof error.code !== 'number') throw error;
      return { stdout: error.stdout, stderr: error.stderr, code: error.code };
    }
  }
  assert.equal((await cli(['--version'])).stdout.trim(), version);
  // The agent guide ships inside the installed CLI and works offline.
  const beforeGuide = requests.length;
  const guideIndex = await cli(['guide', '--json']);
  assert.equal(guideIndex.code, 0, guideIndex.stderr);
  const guideTopics = JSON.parse(guideIndex.stdout).topics;
  const guideText = (
    await Promise.all(guideTopics.map(async (topic) => (await cli(['guide', topic])).stdout))
  ).join('\n');
  for (const rule of [
    '## Task handover',
    'read its additional notes',
    '## Markdown descriptions and notes',
    '## Concise task notes',
    '1–3 short bullets',
    'full name and full UUID',
    'create actual subtasks',
    'task_note_added',
  ])
    assert.ok(guideText.includes(rule), `installed prismage guide lacks: ${rule}`);
  assert.equal(requests.length, beforeGuide, 'prismage guide unexpectedly contacted the server');
  const workingKey = join(temp, 'working-key.json');
  const recoveryKey = join(temp, 'recovery-key.json');
  const valueFile = join(temp, 'value.txt');
  const beforeKeygen = requests.length;
  const generated = await cli(['properties', 'keygen', '--file', workingKey, '--json']);
  assert.equal(generated.code, 0, generated.stderr);
  const exported = await cli([
    'properties',
    'key-export',
    '--encryption-key',
    workingKey,
    '--file',
    recoveryKey,
    '--json',
  ]);
  assert.equal(exported.code, 0, exported.stderr);
  assert.equal(
    requests.length,
    beforeKeygen,
    'local key commands unexpectedly contacted the server',
  );
  const keyData = JSON.parse(await readFile(workingKey, 'utf8'));
  assert(!(generated.stdout + exported.stdout).includes(keyData.key));
  await writeFile(valueFile, propertySecret, { mode: 0o600 });
  const encrypted = await cli([
    'properties',
    'create',
    projectId,
    '--key',
    'api-token',
    '--encrypt',
    '--encryption-key',
    workingKey,
    '--value-file',
    valueFile,
    '--json',
  ]);
  assert.equal(encrypted.code, 0, encrypted.stderr);
  assert(!encrypted.stdout.includes('installed-cli-secret-canary'));
  const parts = encryptedProperty.value.split(':');
  const ciphertext = Buffer.from(parts[6], 'base64url');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(keyData.key, 'base64url'),
    Buffer.from(parts[5], 'base64url'),
  );
  decipher.setAAD(Buffer.from(`prismage:property-value:1:${parts[3]}:${parts[4]}`));
  decipher.setAuthTag(ciphertext.subarray(-16));
  assert.equal(
    Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]).toString(
      'utf8',
    ),
    propertySecret,
  );
  const replacement = await cli([
    'properties',
    'update',
    encryptedProperty.id,
    '--encrypt',
    '--encryption-key',
    workingKey,
    '--value-file',
    valueFile,
    '--json',
  ]);
  assert.equal(replacement.code, 0, replacement.stderr);
  const opaque = await cli(['properties', 'show', encryptedProperty.id, '--json']);
  assert.equal(opaque.code, 0, opaque.stderr);
  assert.deepEqual(JSON.parse(opaque.stdout), encryptedProperty);
  await rm(workingKey);
  const recovered = await cli([
    'properties',
    'show',
    encryptedProperty.id,
    '--decrypt',
    '--encryption-key',
    recoveryKey,
    '--json',
  ]);
  assert.equal(recovered.code, 0, recovered.stderr);
  assert.deepEqual(JSON.parse(recovered.stdout), { ...encryptedProperty, value: propertySecret });
  const recoveredList = await cli([
    'properties',
    'list',
    projectId,
    '--decrypt',
    '--encryption-key',
    recoveryKey,
    '--json',
  ]);
  assert.equal(recoveredList.code, 0, recoveredList.stderr);
  assert.deepEqual(JSON.parse(recoveredList.stdout), {
    items: [{ ...encryptedProperty, value: propertySecret }],
    futureList: true,
  });
  for (const action of ['create', 'update']) {
    const tagged = await cli([
      'tasks',
      action,
      action === 'create' ? projectId : id,
      ...(action === 'create' ? ['--title', 'Tagged task'] : []),
      '--tag',
      ' Agent ',
      '--tag',
      'frontend',
      '--json',
    ]);
    assert.equal(tagged.code, 0, tagged.stderr);
    assert.deepEqual(JSON.parse(tagged.stdout).tags, ['agent', 'frontend']);
  }
  const shown = await cli(['push', 'preferences', 'show', '--json']);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout), pushPreferences);
  const updated = await cli([
    'push',
    'preferences',
    'update',
    '--revision',
    '4',
    '--enabled',
    'true',
    '--type',
    'task_status_changed=true',
    '--type',
    'task_note_added=true',
    '--json',
  ]);
  assert.equal(updated.code, 0, updated.stderr);
  assert.equal(JSON.parse(updated.stdout).revision, 5);
  assert.equal(JSON.parse(updated.stdout).types.task_note_added, true);
  const duplicate = await cli([
    'push',
    'preferences',
    'update',
    '--revision',
    '4',
    '--type',
    'task_assigned=true',
    '--type',
    'task_assigned=false',
  ]);
  assert.equal(duplicate.code, 2);
  const notification = await cli(['notifications', 'show', id, '--json']);
  assert.equal(notification.code, 0, notification.stderr);
  assert.deepEqual(JSON.parse(notification.stdout), noteEvent);
  // `notifications inbox` was removed in 0.15.0: a usage error, no success output and no business
  // request (only the public version check may run).
  requests.length = 0;
  const removedInbox = await cli(['notifications', 'inbox', '--json']);
  assert.equal(removedInbox.code, 2, removedInbox.stderr);
  assert.equal(removedInbox.stdout, '');
  assert.equal(JSON.parse(removedInbox.stderr.trim().split('\n').at(-1)).error.code, 'USAGE_ERROR');
  assert(
    requests.every((request) => request === 'GET /api/cli/version'),
    requests.join(', '),
  );
  // The read-only summary is the current overview: one GET, exact counts, nothing marked read.
  requests.length = 0;
  const overview = await cli(['summary', '--json']);
  assert.equal(overview.code, 0, overview.stderr);
  assert.deepEqual(JSON.parse(overview.stdout), {
    profiles: [{ ok: true, profile: 'default', url: origin, counts: summaryCounts }],
  });
  assert.deepEqual(requests, ['GET /api/summary']);
  requests.length = 0;
  const unread = await cli(['notifications', 'list', '--unread', '--json']);
  assert.equal(unread.code, 0, unread.stderr);
  assert.deepEqual(JSON.parse(unread.stdout), { items: [noteEvent], unreadCount: 1 });
  assert(!requests.some((request) => request.includes('/read')), requests.join(', '));
  const markedRead = await cli(['notifications', 'read', id, '--json']);
  assert.equal(markedRead.code, 0, markedRead.stderr);
  assert.deepEqual(JSON.parse(markedRead.stdout), { unreadCount: 0 });
  assert(requests.includes(`POST /api/notifications/${id}/read`), requests.join(', '));
  const pruned = await cli(['notifications', 'prune', '--yes', '--json']);
  assert.equal(pruned.code, 0, pruned.stderr);
  assert.deepEqual(JSON.parse(pruned.stdout), { deletedCount: 2, unreadCount: 0 });
  const inbox = await cli(['notifications', 'list', '--json']);
  assert.equal(inbox.code, 0, inbox.stderr);
  assert.deepEqual(JSON.parse(inbox.stdout), { items: [noteEvent], unreadCount: 1 });
  const cleared = await cli(['tasks', 'update', id, '--clear-tags', '--json']);
  assert.equal(cleared.code, 0, cleared.stderr);
  assert.deepEqual(JSON.parse(cleared.stdout).tags, []);
  const conflicting = await cli(['tasks', 'update', id, '--clear-tags', '--tag', 'agent']);
  assert.equal(conflicting.code, 2);
  const attached = await cli([
    'tasks',
    'attach',
    id,
    'https://example.invalid/docs',
    '--name',
    'Docs',
    '--json',
  ]);
  assert.equal(attached.code, 0);
  assert.equal(attached.stderr, '');
  assert.deepEqual(JSON.parse(attached.stdout), attachedAsset);
  assert(!requests.some((request) => request === `POST /api/tasks/${id}/assets`));

  const filtered = await cli([
    'tasks',
    'list',
    '--project',
    projectId,
    '--statuses',
    'todo,doing,todo',
    '--tag',
    ' Agent ',
    '--tag',
    'frontend',
    '--include-children',
    '--json',
  ]);
  assert.equal(filtered.code, 0, filtered.stderr);
  assert.deepEqual(JSON.parse(filtered.stdout), { items: [task] });
  for (const [args, expected] of [
    [['tasks', 'notes', id], { items: [], futureField: 'compatible' }],
    [['users', 'mentionable'], { items: [person] }],
    [['notifications', 'read-all'], { unreadCount: 0 }],
    [
      ['profile', 'update', '--clear-name', '--locale', 'en', '--theme', 'dark'],
      { ...person, name: null, locale: 'en', theme: 'dark' },
    ],
  ]) {
    const result = await cli([...args, '--json']);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), expected);
    assert(!result.stderr.includes(token));
  }
  const ranked = await cli(['tasks', 'rank', id, '--last', '--json']);
  assert.equal(ranked.code, 0, ranked.stderr);
  assert.equal(ranked.stdout, '');
  const invalidFilter = await cli(['tasks', 'list', '--statuses', 'todo', '--archived', '--json']);
  assert.equal(invalidFilter.code, 2);
  assert.equal(JSON.parse(invalidFilter.stderr).error.code, 'USAGE_ERROR');

  requests.length = 0;
  const missing = await cli(['tasks', 'attach', id, '--file', join(temp, 'missing.jpg')]);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /Cannot read the upload file/);
  assert(requests.every((request) => request.startsWith('GET ')));
  const retired = await cli(['tasks', 'attach', id, '--link', id]);
  assert.equal(retired.code, 2);
  assert.match(retired.stderr, /--link is no longer supported/);

  mode = 'invalid';
  for (const json of [false, true]) {
    const result = await cli([
      'tasks',
      'attach',
      id,
      '--file',
      join(temp, 'missing.jpg'),
      '--verbose',
      ...(json ? ['--json'] : []),
    ]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /INVALID_RESPONSE/);
    assert(!result.stderr.includes(token));
    if (json) {
      const error = JSON.parse(result.stderr.trim().split('\n').at(-1)).error;
      assert.equal(error.code, 'INVALID_RESPONSE');
      assert(
        error.issues.some((issue) => issue.path === 'projectName' && issue.code === 'invalid_type'),
      );
    } else assert.match(result.stderr, /invalid_type at projectName/);
  }
  mode = 'not-found';
  const notFound = await cli([
    'tasks',
    'attach',
    id,
    '--file',
    join(temp, 'missing.jpg'),
    '--json',
  ]);
  assert.equal(notFound.code, 5);
  assert.deepEqual(JSON.parse(notFound.stderr), { error: { code: 'NOT_FOUND' } });
  console.log(
    `CLI distribution PASS (${version}): HTTP tarball install, task DTO compatibility, task-owned links, retired flag guidance, file preflight, API-aligned filters/actions/profile, push preferences including task_note_added opt-in, note-event list/show/read, removed inbox rejection, read-only summary, notification prune, shipped worker/manifest, bundled offline agent guide, published skill/coverage docs, offline property key generation/export, encrypted create/update, OpenSSL interop, explicit decryption/recovery after key loss, safe schema and HTTP diagnostics.`,
  );
} finally {
  if (listening)
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  await rm(temp, { recursive: true, force: true });
}
