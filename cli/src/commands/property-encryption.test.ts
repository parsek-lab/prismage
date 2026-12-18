import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  CLI_VERSION,
  decryptPropertyValue,
  encryptPropertyValue,
  parseEncryptedPropertyValue,
  propertyKeyId,
  PROPERTY_ENCRYPTION_PREFIX,
} from 'shared';
import { readPropertyKey } from '../property-crypto';
import { help, run } from '../run';
import type { IO } from '../context';

const projectId = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const plaintext = ' secret-value-canary\n🔐\n';
let dir: string;
let keyFile: string;
let valueFile: string;
let out: string[];
let err: string[];
let io: IO;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
let stored: { id: string; value: string; futureField: string };
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const command = (
  args: string[],
  env: NodeJS.ProcessEnv = { PRISMAGE_URL: 'https://example.test', PRISMAGE_TOKEN: 'test-token' },
) => run([...args, '--json'], io, { path: join(dir, 'no-config'), env, fetcher });
const apiCalls = () => fetcher.mock.calls.filter(([url]) => !String(url).endsWith('/cli/version'));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'prismage-crypto-'));
  keyFile = join(dir, 'key.json');
  valueFile = join(dir, 'secret.txt');
  await writeFile(valueFile, plaintext, { mode: 0o600 });
  out = [];
  err = [];
  io = {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    isTTY: false,
    stdin: vi.fn(async () => ''),
    secret: vi.fn(async () => ''),
    confirm: vi.fn(async () => true),
    choose: async () => 'cancel' as const,
    sleep: vi.fn(async () => {}),
    openBrowser: vi.fn(async () => {}),
  };
  stored = { id, value: 'plain', futureField: 'retained' };
  fetcher = vi.fn(async (url, init) => {
    if (String(url).endsWith('/cli/version')) return reply({ version: CLI_VERSION });
    if (init?.body) {
      const body = JSON.parse(String(init.body));
      stored = {
        ...stored,
        id: parseEncryptedPropertyValue(body.value)?.propertyId ?? id,
        value: body.value,
      };
    }
    return reply(
      String(url).includes(`/projects/${projectId}/properties`) && !init?.body
        ? { items: [stored], futureList: true }
        : stored,
    );
  });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
async function generate() {
  expect(await command(['properties', 'keygen', '--file', keyFile], {})).toBe(0);
  out.length = 0;
}

it('generates and exports recovery keys offline, with private permissions, no overwrite and no secret output', async () => {
  await generate();
  expect(fetcher).not.toHaveBeenCalled();
  const key = await readPropertyKey(keyFile);
  const recovery = join(dir, 'recovery.json');
  expect(
    await command(
      ['properties', 'key-export', '--encryption-key', keyFile, '--file', recovery],
      {},
    ),
  ).toBe(0);
  expect(await readFile(recovery, 'utf8')).toBe(await readFile(keyFile, 'utf8'));
  expect(out.join('')).not.toContain(key.data.key);
  expect(err.join('')).not.toContain(key.data.key);
  if (process.platform !== 'win32') {
    expect((await stat(keyFile)).mode & 0o777).toBe(0o600);
    expect((await stat(recovery)).mode & 0o777).toBe(0o600);
  }
  expect(await command(['properties', 'keygen', '--file', keyFile], {})).toBe(2);
  expect(
    await command(
      ['properties', 'key-export', '--encryption-key', keyFile, '--file', recovery],
      {},
    ),
  ).toBe(2);
  expect((await readPropertyKey(keyFile)).data).toEqual(key.data);
  expect(fetcher).not.toHaveBeenCalled();
});

it('uploads ciphertext only and reads it back with explicit local decryption, including raw JSON override', async () => {
  await generate();
  const key = await readPropertyKey(keyFile);
  expect(
    await command([
      'properties',
      'create',
      projectId,
      '--key',
      'secret',
      '--encrypt',
      '--value-file',
      valueFile,
      '--encryption-key',
      keyFile,
      '--tag',
      'prod',
      '--verbose',
    ]),
  ).toBe(0);
  const body = JSON.parse(String(apiCalls()[0]![1]!.body));
  expect(body).toMatchObject({ key: 'secret', encrypted: true, tags: ['prod'] });
  expect(await decryptPropertyValue(body.value, key.key, stored.id)).toBe(plaintext);
  expect(JSON.stringify(fetcher.mock.calls)).not.toContain(plaintext);
  expect(JSON.stringify(fetcher.mock.calls)).not.toContain(key.data.key);
  expect(out.join('')).not.toContain(plaintext);
  expect(err.join('')).not.toContain(plaintext);
  out.length = 0;
  expect(await command(['properties', 'show', stored.id])).toBe(0);
  expect(JSON.parse(out[0]!).value).toBe(body.value);
  out.length = 0;
  expect(
    await command(['properties', 'show', stored.id, '--decrypt', '--encryption-key', keyFile]),
  ).toBe(0);
  expect(JSON.parse(out[0]!)).toEqual({ ...stored, value: plaintext });
  out.length = 0;
  expect(
    await command(['properties', 'list', projectId, '--decrypt', '--encryption-key', keyFile]),
  ).toBe(0);
  expect(JSON.parse(out[0]!)).toEqual({
    items: [{ ...stored, value: plaintext }],
    futureList: true,
  });
});

it('preserves BOM/file whitespace and supports --value-file without encryption for ordinary properties', async () => {
  await generate();
  const value = '\uFEFF  value\n';
  await writeFile(valueFile, value);
  expect(
    await command(['properties', 'create', projectId, '--key', 'plain', '--value-file', valueFile]),
  ).toBe(0);
  expect(JSON.parse(String(apiCalls()[0]![1]!.body))).toEqual({ key: 'plain', value });
  expect(
    await command([
      'properties',
      'create',
      projectId,
      '--key',
      'encrypted',
      '--encrypt',
      '--encryption-key',
      keyFile,
      '--value-file',
      valueFile,
    ]),
  ).toBe(0);
  expect(
    await decryptPropertyValue(stored.value, (await readPropertyKey(keyFile)).key, stored.id),
  ).toBe(value);
});

it('rejects empty, oversized, missing and invalid UTF-8 input files before upload', async () => {
  await generate();
  const args = [
    'properties',
    'create',
    projectId,
    '--key',
    'secret',
    '--encrypt',
    '--encryption-key',
    keyFile,
    '--value-file',
    valueFile,
  ];
  for (const input of ['', 'x'.repeat(2899), 'x'.repeat(16001), Buffer.from([0xff, 0xfe])]) {
    await writeFile(valueFile, input);
    expect(await command(args)).toBe(2);
    expect(apiCalls()).toEqual([]);
  }
  await rm(valueFile);
  expect(await command(args)).toBe(2);
  expect(apiCalls()).toEqual([]);
});

it('fails a mixed-key list as a whole without partial plaintext or raw ciphertext stdout', async () => {
  await generate();
  const key = (await readPropertyKey(keyFile)).key;
  const value = await encryptPropertyValue(plaintext, key, id);
  const otherId = '00000000-0000-4000-8000-000000000003';
  const other = await encryptPropertyValue('other secret', new Uint8Array(32).fill(9), otherId);
  fetcher.mockImplementation(async (url) =>
    String(url).endsWith('/cli/version')
      ? reply({ version: CLI_VERSION })
      : reply({
          items: [
            { id, value },
            { id: otherId, value: other },
          ],
        }),
  );
  expect(
    await command(['properties', 'list', projectId, '--decrypt', '--encryption-key', keyFile]),
  ).toBe(1);
  expect(out).toEqual([]);
  expect(err.join('')).toContain('E2EE_WRONG_KEY');
  expect(err.join('')).not.toContain(plaintext);
});

it('updates an existing property with a ciphertext bound to its existing UUID', async () => {
  await generate();
  expect(
    await command([
      'properties',
      'update',
      id,
      '--encrypt',
      '--value-file',
      valueFile,
      '--encryption-key',
      keyFile,
    ]),
  ).toBe(0);
  expect(apiCalls()[0]![1]!.method).toBe('PATCH');
  expect(parseEncryptedPropertyValue(stored.value)?.propertyId).toBe(id);
  expect(await decryptPropertyValue(stored.value, (await readPropertyKey(keyFile)).key, id)).toBe(
    plaintext,
  );
});

it('recovers after deleting the working key by using the exported recovery copy directly', async () => {
  await generate();
  const recovery = join(dir, 'recovery.json');
  expect(
    await command(['properties', 'key-export', '--encryption-key', keyFile, '--file', recovery]),
  ).toBe(0);
  stored.value = await encryptPropertyValue(plaintext, (await readPropertyKey(keyFile)).key, id);
  await rm(keyFile);
  out.length = 0;
  expect(await command(['properties', 'show', id, '--decrypt', '--encryption-key', recovery])).toBe(
    0,
  );
  expect(JSON.parse(out[0]!).value).toBe(plaintext);
});

it('fails closed for the wrong key or a changed ciphertext without printing partial plaintext', async () => {
  await generate();
  stored.value = await encryptPropertyValue(plaintext, (await readPropertyKey(keyFile)).key, id);
  const wrong = join(dir, 'other.json');
  expect(await command(['properties', 'keygen', '--file', wrong])).toBe(0);
  out.length = 0;
  expect(await command(['properties', 'show', id, '--decrypt', '--encryption-key', wrong])).toBe(1);
  expect(out).toEqual([]);
  expect(err.join('')).toContain('E2EE_WRONG_KEY');
  expect(err.join('')).not.toContain(plaintext);
  stored.value = stored.value.slice(0, -4);
  expect(await command(['properties', 'show', id, '--decrypt', '--encryption-key', keyFile])).toBe(
    1,
  );
  expect(out).toEqual([]);
});

it('refuses insecure, malformed and symlinked key files without echoing their contents', async () => {
  await generate();
  const key = await readPropertyKey(keyFile);
  if (process.platform !== 'win32') {
    await chmod(keyFile, 0o644);
    await expect(readPropertyKey(keyFile)).rejects.toThrow('permissions');
    await chmod(keyFile, 0o600);
    const link = join(dir, 'link');
    await symlink(keyFile, link);
    await expect(readPropertyKey(link)).rejects.toThrow('Cannot read');
  }
  await writeFile(keyFile, JSON.stringify({ ...key.data, keyId: 'A'.repeat(43) }));
  await expect(readPropertyKey(keyFile)).rejects.toThrow('Invalid encryption');
  await writeFile(keyFile, key.data.key);
  await expect(readPropertyKey(keyFile)).rejects.toThrow('Invalid encryption');
});

it.each([
  ['create', projectId, '--key', 'secret', '--encrypt', '--value', plaintext],
  ['create', projectId, '--key', 'secret', '--encrypt'],
  ['update', id, '--encryption-key', 'unused'],
  ['update', id, '--value', 'a', '--value-file', 'unused'],
  ['show', id, '--decrypt'],
  ['list', projectId, '--encryption-key', 'unused'],
  ['keys', '--decrypt'],
])('rejects invalid/unsafe flag combinations before any data request: %j', async (...args) => {
  expect(await command(['properties', ...args])).toBe(2);
  expect(apiCalls()).toEqual([]);
  expect(out).toEqual([]);
  expect(err.join('')).not.toContain(plaintext);
});

it('interoperates with independent Node/OpenSSL AES-256-GCM in both directions', async () => {
  const key = new Uint8Array(32).fill(7);
  const value = await encryptPropertyValue(plaintext, key, id);
  const envelope = parseEncryptedPropertyValue(value)!;
  const aad = Buffer.from(`prismage:property-value:1:${id}:${envelope.keyId}`);
  const bytes = Buffer.from(envelope.ciphertext, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64url'));
  decipher.setAAD(aad);
  decipher.setAuthTag(bytes.subarray(-16));
  expect(
    Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString('utf8'),
  ).toBe(plaintext);
  const nonce = Buffer.alloc(12, 3);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const sealed = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const reference = `${PROPERTY_ENCRYPTION_PREFIX}1:${id}:${envelope.keyId}:${nonce.toString('base64url')}:${sealed.toString('base64url')}`;
  expect(await decryptPropertyValue(reference, key, id)).toBe(plaintext);
  expect(await propertyKeyId(key)).toBe(createHash('sha256').update(key).digest('base64url'));
});

it('documents recovery, encrypted input and explicit plaintext output in help', () => {
  for (const text of [
    'properties keygen',
    'properties key-export',
    'properties show',
    '--value-file',
    '--encrypt',
    '--decrypt',
    '--encryption-key',
    'No automatic key sharing',
  ])
    expect(help).toContain(text);
});
