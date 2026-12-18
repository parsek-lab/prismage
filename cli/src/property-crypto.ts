import { constants } from 'node:fs';
import { mkdir, open, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  decodePropertyBytes,
  encodePropertyKey,
  decryptPropertyValue,
  encryptPropertyValue,
  isEncryptedPropertyValue,
  propertyKeyId,
  PropertyCryptoError,
  PROPERTY_ENCRYPTED_MAX_BYTES,
  PROPERTY_VALUE_MAX,
} from 'shared';
import { CliError } from './config';
import { allowFlags, type Args, type Client } from './context';

const keyFileSchema = z.strictObject({
  version: z.literal(1),
  algorithm: z.literal('AES-256-GCM'),
  keyId: z.string().length(43),
  key: z.string().length(43),
});

/** Read a bounded regular file without following symlinks. Never echo its contents on failure. */
async function readFileBounded(path: string, limit: number, secret: boolean) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.size > limit)
      throw new CliError(
        secret
          ? 'Invalid encryption key file.'
          : 'Property value file is too large or not a regular file.',
      );
    if (
      secret &&
      process.platform !== 'win32' &&
      ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())
    )
      throw new CliError(
        'Unsafe encryption key permissions or owner. Use an owned file with mode 600.',
      );
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > limit) throw new CliError('Input file exceeds the size limit.');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      buffer.subarray(0, length),
    );
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      secret ? 'Cannot read encryption key file.' : 'Cannot read property value file.',
    );
  } finally {
    await file?.close();
  }
}

export async function readPropertyKey(path: string | undefined) {
  if (!path) throw new CliError('Provide --encryption-key <path>.');
  const text = await readFileBounded(path, 4096, true);
  try {
    const data = keyFileSchema.parse(JSON.parse(text));
    const key = decodePropertyBytes(data.key);
    if (key.length !== 32 || data.keyId !== (await propertyKeyId(key))) throw new Error();
    return { data, key };
  } catch {
    throw new CliError('Invalid encryption key file.');
  }
}

/** Exclusive creation: neither key generation nor recovery export may overwrite a secret. */
async function writeKeyFile(path: string, data: z.infer<typeof keyFileSchema>) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  let file;
  try {
    file = await open(path, 'wx', 0o600);
  } catch {
    throw new CliError(
      'Cannot create key file. Choose a new path; existing files are never overwritten.',
    );
  }
  try {
    await file.writeFile(JSON.stringify(data, null, 2) + '\n');
    await file.sync();
  } catch {
    await file.close();
    await unlink(path).catch(() => {});
    throw new CliError('Cannot save key file.');
  } finally {
    await file.close();
  }
}

/** Local-only commands: run before profile resolution or the network version check. */
export async function propertyKeyCommand(args: Args) {
  const [, action, ...extra] = args.positionals;
  if (extra.length) throw new CliError('Unexpected arguments.');
  allowFlags(args, action === 'keygen' ? ['file'] : ['file', 'encryption-key']);
  if (!args.values.file) throw new CliError('Provide --file <new-path>.');
  const data =
    action === 'keygen'
      ? await (async () => {
          const key = crypto.getRandomValues(new Uint8Array(32));
          return {
            version: 1 as const,
            algorithm: 'AES-256-GCM' as const,
            keyId: await propertyKeyId(key),
            key: encodePropertyKey(key),
          };
        })()
      : (await readPropertyKey(args.values['encryption-key'])).data;
  await writeKeyFile(args.values.file, data);
  return { file: args.values.file, keyId: data.keyId };
}

export async function propertyInputValue(client: Client, propertyId: string) {
  const v = client.args.values;
  if (v.value !== undefined && v['value-file'] !== undefined)
    throw new CliError('Provide either --value or --value-file, not both.');
  if (v.encrypt && v.value !== undefined)
    throw new CliError(
      'Encrypted values must use --value-file to keep secrets out of shell history and process arguments.',
    );
  if (v['encryption-key'] !== undefined && !v.encrypt)
    throw new CliError('--encryption-key requires --encrypt for create/update.');
  if (v.encrypt && v['value-file'] === undefined)
    throw new CliError('Provide --value-file <path> with --encrypt.');
  const value =
    v['value-file'] === undefined
      ? v.value
      : await readFileBounded(v['value-file'], PROPERTY_VALUE_MAX * 4, false);
  if (value === undefined) return undefined;
  if (!v.encrypt) {
    if (isEncryptedPropertyValue(value))
      throw new CliError(
        'The prismage:e2ee: namespace is reserved. Use --encrypt to write encrypted values.',
      );
    return value;
  }
  const { key } = await readPropertyKey(v['encryption-key']);
  try {
    return await encryptPropertyValue(value, key, propertyId);
  } catch {
    throw new CliError(
      `Encrypted values must contain 1..${PROPERTY_ENCRYPTED_MAX_BYTES} UTF-8 bytes.`,
    );
  }
}

/** Decryption is opt-in, all-or-nothing, and never changes the server's stored value. */
export async function decryptProperties(client: Client, response: unknown, list: boolean) {
  if (!client.args.values.decrypt) {
    if (client.args.values['encryption-key'] !== undefined)
      throw new CliError('--encryption-key requires --decrypt for list/show.');
    return response;
  }
  const { key } = await readPropertyKey(client.args.values['encryption-key']);
  // Tolerate additive response fields, but validate the fields required for authenticated decryption.
  const row = z.looseObject({ id: z.uuid(), value: z.string() });
  const schema = list ? z.looseObject({ items: z.array(row) }) : row;
  const parsed = schema.safeParse(response);
  if (!parsed.success) throw new CliError('INVALID_RESPONSE: Expected properties.', 1);
  const openValue = async (item: z.infer<typeof row>) => {
    if (!isEncryptedPropertyValue(item.value)) return item;
    try {
      return { ...item, value: await decryptPropertyValue(item.value, key, item.id) };
    } catch (error) {
      const code = error instanceof PropertyCryptoError ? error.code : 'E2EE_DECRYPT_FAILED';
      throw new CliError(
        `${code}: Cannot decrypt property ${item.id}. Check the key and ciphertext.`,
        1,
      );
    }
  };
  const result = list
    ? {
        ...parsed.data,
        items: await Promise.all(
          (parsed.data as { items: z.infer<typeof row>[] }).items.map(openValue),
        ),
      }
    : await openValue(parsed.data as z.infer<typeof row>);
  // --json normally prints raw API JSON; here it must print the explicitly requested local result.
  client.lastJson = JSON.stringify(result);
  return result;
}
