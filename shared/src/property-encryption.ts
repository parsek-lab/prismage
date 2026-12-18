import { idSchema } from './auth';

export const PROPERTY_VALUE_MAX = 4000;
/** Reserved namespace: unknown versions must never fall back to plaintext. */
export const PROPERTY_ENCRYPTION_PREFIX = 'prismage:e2ee:';
const HEADER_LENGTH =
  `${PROPERTY_ENCRYPTION_PREFIX}1:${'0'.repeat(36)}:${'A'.repeat(43)}:${'A'.repeat(16)}:`.length;
/** The existing database limit applies to the entire ASCII envelope, not plaintext characters. */
export const PROPERTY_ENCRYPTED_MAX_BYTES =
  Math.floor(((PROPERTY_VALUE_MAX - HEADER_LENGTH) * 3) / 4) - 16;

export type PropertyCryptoCode =
  'E2EE_INVALID_VALUE' | 'E2EE_UNSUPPORTED' | 'E2EE_WRONG_KEY' | 'E2EE_DECRYPT_FAILED';
export class PropertyCryptoError extends Error {
  constructor(readonly code: PropertyCryptoCode) {
    super(code);
  }
}

export function encodePropertyKey(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Strict, canonical base64url; input is bounded before decoding. */
export function decodePropertyBytes(value: string): Uint8Array<ArrayBuffer> {
  if (!value || value.length > PROPERTY_VALUE_MAX || !/^[A-Za-z0-9_-]+$/.test(value))
    throw new PropertyCryptoError('E2EE_INVALID_VALUE');
  try {
    const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
      c.charCodeAt(0),
    );
    if (encodePropertyKey(bytes) !== value) throw new Error();
    return bytes;
  } catch {
    throw new PropertyCryptoError('E2EE_INVALID_VALUE');
  }
}

export function isEncryptedPropertyValue(value: string): boolean {
  return value.startsWith(PROPERTY_ENCRYPTION_PREFIX);
}

/** Structural validation only: the server cannot authenticate a tag without the secret key. */
export function parseEncryptedPropertyValue(value: string) {
  if (!isEncryptedPropertyValue(value)) return null;
  if (value.length > PROPERTY_VALUE_MAX) throw new PropertyCryptoError('E2EE_INVALID_VALUE');
  const [version, propertyId, keyId, nonce, ciphertext, ...extra] = value
    .slice(PROPERTY_ENCRYPTION_PREFIX.length)
    .split(':');
  if (version !== '1') throw new PropertyCryptoError('E2EE_UNSUPPORTED');
  if (
    extra.length ||
    !propertyId ||
    !idSchema.safeParse(propertyId).success ||
    propertyId !== propertyId.toLowerCase() ||
    !keyId ||
    !nonce ||
    !ciphertext ||
    decodePropertyBytes(keyId).length !== 32 ||
    decodePropertyBytes(nonce).length !== 12 ||
    decodePropertyBytes(ciphertext).length < 17
  )
    throw new PropertyCryptoError('E2EE_INVALID_VALUE');
  return { propertyId, keyId, nonce, ciphertext };
}

export async function propertyKeyId(key: Uint8Array<ArrayBuffer>): Promise<string> {
  if (key.length !== 32) throw new PropertyCryptoError('E2EE_INVALID_VALUE');
  return encodePropertyKey(new Uint8Array(await crypto.subtle.digest('SHA-256', key)));
}

const aad = (propertyId: string, keyId: string) =>
  new TextEncoder().encode(`prismage:property-value:1:${propertyId}:${keyId}`);

/** Small values only; uses standard AES-GCM directly, with a fresh 96-bit nonce per write. */
export async function encryptPropertyValue(
  value: string,
  key: Uint8Array<ArrayBuffer>,
  propertyId: string,
): Promise<string> {
  if (!idSchema.safeParse(propertyId).success || propertyId !== propertyId.toLowerCase())
    throw new PropertyCryptoError('E2EE_INVALID_VALUE');
  const bytes = new TextEncoder().encode(value);
  if (
    !value.length ||
    value.length > PROPERTY_VALUE_MAX ||
    bytes.length > PROPERTY_ENCRYPTED_MAX_BYTES ||
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) !== value
  )
    throw new PropertyCryptoError('E2EE_INVALID_VALUE');
  const keyId = await propertyKeyId(key);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const imported = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: aad(propertyId, keyId), tagLength: 128 },
    imported,
    bytes,
  );
  return `${PROPERTY_ENCRYPTION_PREFIX}1:${propertyId}:${keyId}:${encodePropertyKey(nonce)}:${encodePropertyKey(new Uint8Array(ciphertext))}`;
}

export async function decryptPropertyValue(
  value: string,
  key: Uint8Array<ArrayBuffer>,
  propertyId: string,
): Promise<string> {
  const envelope = parseEncryptedPropertyValue(value);
  if (!envelope || envelope.propertyId !== propertyId)
    throw new PropertyCryptoError('E2EE_INVALID_VALUE');
  if (envelope.keyId !== (await propertyKeyId(key)))
    throw new PropertyCryptoError('E2EE_WRONG_KEY');
  try {
    const imported = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
    const bytes = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: decodePropertyBytes(envelope.nonce),
        additionalData: aad(propertyId, envelope.keyId),
        tagLength: 128,
      },
      imported,
      decodePropertyBytes(envelope.ciphertext),
    );
    const plaintext = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (
      !plaintext.length ||
      plaintext.length > PROPERTY_VALUE_MAX ||
      bytes.byteLength > PROPERTY_ENCRYPTED_MAX_BYTES
    )
      throw new Error();
    return plaintext;
  } catch {
    throw new PropertyCryptoError('E2EE_DECRYPT_FAILED');
  }
}
