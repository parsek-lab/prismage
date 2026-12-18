import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

// shortcut: temporary password login, remove when SSO is the only login
const derive = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
/** Never matches a real hash; verifying against it costs the same as a real check. */
const DUMMY_HASH = `${'00'.repeat(SALT_LENGTH)}:${'00'.repeat(KEY_LENGTH)}`;

/** Stored format: `<salt hex>:<scrypt hex>`. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  return `${salt.toString('hex')}:${(await derive(password, salt, KEY_LENGTH)).toString('hex')}`;
}

/** Runs scrypt even without a stored hash, so timing does not reveal which emails exist. */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const hash = stored ?? DUMMY_HASH;
  const [salt, key] = hash.split(':');
  const expected = Buffer.from(key ?? '', 'hex');
  const actual = await derive(password, Buffer.from(salt ?? '', 'hex'), KEY_LENGTH);
  return stored !== null && expected.length === KEY_LENGTH && timingSafeEqual(actual, expected);
}
