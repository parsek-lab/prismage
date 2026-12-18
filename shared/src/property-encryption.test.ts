import { describe, expect, it } from 'vitest';
import { createPropertySchema, updatePropertySchema } from './properties';
import {
  decodePropertyBytes,
  decryptPropertyValue,
  encodePropertyKey,
  encryptPropertyValue,
  parseEncryptedPropertyValue,
  propertyKeyId,
  PROPERTY_ENCRYPTED_MAX_BYTES,
  PROPERTY_ENCRYPTION_PREFIX,
  PROPERTY_VALUE_MAX,
} from './property-encryption';

const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const key = new Uint8Array(32).fill(7);
const text = ' secret\nUnicode: café 🔐\n';

it('round-trips exact UTF-8 and uses fresh nonces for repeated writes', async () => {
  const one = await encryptPropertyValue(text, key, id);
  const two = await encryptPropertyValue(text, key, id);
  expect(one).not.toBe(two);
  expect(one).not.toContain(text);
  expect(parseEncryptedPropertyValue(one)).toMatchObject({
    propertyId: id,
    keyId: await propertyKeyId(key),
  });
  expect(await decryptPropertyValue(one, key, id)).toBe(text);
  expect(await decryptPropertyValue(two, key, id)).toBe(text);
});

it('preserves a leading Unicode BOM and rejects lossy lone surrogates', async () => {
  const text = '\uFEFFsecret\n';
  expect(await decryptPropertyValue(await encryptPropertyValue(text, key, id), key, id)).toBe(text);
  await expect(encryptPropertyValue('\uD800', key, id)).rejects.toMatchObject({
    code: 'E2EE_INVALID_VALUE',
  });
});

it('enforces the existing storage cap in UTF-8 bytes, including multibyte values', async () => {
  const max = await encryptPropertyValue('x'.repeat(PROPERTY_ENCRYPTED_MAX_BYTES), key, id);
  expect(max.length).toBeLessThanOrEqual(PROPERTY_VALUE_MAX);
  expect(await decryptPropertyValue(max, key, id)).toHaveLength(PROPERTY_ENCRYPTED_MAX_BYTES);
  for (const value of [
    '',
    'x'.repeat(PROPERTY_ENCRYPTED_MAX_BYTES + 1),
    '🔐'.repeat(PROPERTY_ENCRYPTED_MAX_BYTES),
  ])
    await expect(encryptPropertyValue(value, key, id)).rejects.toMatchObject({
      code: 'E2EE_INVALID_VALUE',
    });
});

it('rejects wrong keys, record substitution, modified AAD, nonce, ciphertext and tag', async () => {
  const value = await encryptPropertyValue(text, key, id);
  const envelope = parseEncryptedPropertyValue(value)!;
  await expect(decryptPropertyValue(value, new Uint8Array(32).fill(9), id)).rejects.toMatchObject({
    code: 'E2EE_WRONG_KEY',
  });
  await expect(decryptPropertyValue(value, key, other)).rejects.toMatchObject({
    code: 'E2EE_INVALID_VALUE',
  });
  await expect(decryptPropertyValue(value.replace(id, other), key, other)).rejects.toMatchObject({
    code: 'E2EE_DECRYPT_FAILED',
  });
  const ciphertext = decodePropertyBytes(envelope.ciphertext);
  for (const index of [0, ciphertext.length - 1]) {
    const changed = ciphertext.slice();
    changed[index] = changed[index]! ^ 1;
    await expect(
      decryptPropertyValue(value.replace(envelope.ciphertext, encodePropertyKey(changed)), key, id),
    ).rejects.toMatchObject({ code: 'E2EE_DECRYPT_FAILED' });
  }
  const nonce = decodePropertyBytes(envelope.nonce);
  nonce[0] = nonce[0]! ^ 1;
  await expect(
    decryptPropertyValue(value.replace(envelope.nonce, encodePropertyKey(nonce)), key, id),
  ).rejects.toMatchObject({ code: 'E2EE_DECRYPT_FAILED' });
  await expect(decryptPropertyValue(value.slice(0, -4), key, id)).rejects.toThrow();
});

describe('strict envelope and request validation', () => {
  it('preserves ordinary strings and rejects unknown versions instead of falling back', async () => {
    expect(parseEncryptedPropertyValue('plaintext')).toBeNull();
    const value = await encryptPropertyValue('value', key, id);
    for (const malformed of [
      `${PROPERTY_ENCRYPTION_PREFIX}2:future`,
      `${PROPERTY_ENCRYPTION_PREFIX}1:`,
      value + ':extra',
      value + '=',
      value.replace(id, 'not-an-id'),
      value.replace(/:[^:]+$/, ':AA'),
      value.replace(parseEncryptedPropertyValue(value)!.nonce, 'A'.repeat(15)),
      value.replace(parseEncryptedPropertyValue(value)!.keyId, 'A'.repeat(42)),
    ]) {
      expect(() => parseEncryptedPropertyValue(malformed)).toThrow();
      expect(
        createPropertySchema.safeParse({ key: 'secret', value: malformed, encrypted: true })
          .success,
      ).toBe(false);
    }
    expect(() => decodePropertyBytes('AB')).toThrow(); // Noncanonical trailing padding bits.
    expect(() => decodePropertyBytes('A'.repeat(4001))).toThrow();
  });

  it('requires explicit encrypted-write opt-in and keeps legacy plaintext requests valid', async () => {
    const value = await encryptPropertyValue('value', key, id);
    for (const schema of [createPropertySchema, updatePropertySchema]) {
      expect(schema.safeParse({ key: 'secret', value, encrypted: true }).success).toBe(true);
      expect(schema.safeParse({ key: 'secret', value }).success).toBe(false);
      expect(schema.safeParse({ key: 'secret', value: 'plaintext', encrypted: true }).success).toBe(
        false,
      );
      expect(schema.safeParse({ key: 'secret', value: 'plaintext' }).success).toBe(true);
    }
    expect(updatePropertySchema.safeParse({ encrypted: true }).success).toBe(false);
    expect(updatePropertySchema.safeParse({ tags: [] }).success).toBe(true);
  });
});
