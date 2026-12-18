import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PUSH_PREFERENCES,
  DEFAULT_PUSH_TYPES,
  defaultPushPreferences,
  pushCapabilitySchema,
  pushDeviceListSchema,
  pushDeviceSchema,
  pushDispatchResultSchema,
  pushPreferencePatchSchema,
  pushPreferencesSchema,
  pushRegistrationResultSchema,
  pushRegistrationSchema,
} from './push';

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** Canonical unpadded base64url; local so the shared package needs no Node types. */
function toBase64Url(bytes: number[]): string {
  let encoded = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const chunk = bytes.slice(index, index + 3);
    const triplet = (chunk[0]! << 16) | ((chunk[1] ?? 0) << 8) | (chunk[2] ?? 0);
    for (let position = 0; position < Math.ceil((chunk.length * 8) / 6); position += 1)
      encoded += BASE64URL_ALPHABET[(triplet >> (18 - position * 6)) & 0x3f];
  }
  return encoded;
}
/** Canonical unpadded base64url of a P-256 public key: 0x04 followed by 64 bytes. */
const PUBLIC_KEY = toBase64Url([0x04, ...new Array<number>(64).fill(7)]);
const AUTH_SECRET = toBase64Url(new Array<number>(16).fill(3));
const UUID = '6f1d3c0e-3a4b-4c5d-8e9f-0a1b2c3d4e5f';
const OTHER_UUID = '1c2b3a4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const ISO = '2026-11-12T10:00:00.000Z';

const registration = (overrides: Record<string, unknown>) => ({
  revision: 3,
  intent: 'enable',
  bindingId: null,
  keyId: 'vapid-1',
  label: 'Laptop',
  subscription: {
    endpoint: 'https://push.example.test/send/abc',
    expirationTime: null,
    keys: { p256dh: PUBLIC_KEY, auth: AUTH_SECRET },
  },
  ...overrides,
});

const capability = (overrides: Record<string, unknown>) => ({
  ready: true,
  reason: null,
  publicKey: PUBLIC_KEY,
  keyId: 'vapid-1',
  scheduler: { mode: 'scheduled', expectedIntervalSeconds: 60, lastCompletedAt: ISO },
  ...overrides,
});

it('rejects non-0x04 point encodings even when the first base64url character is B', () => {
  for (const prefix of [0x05, 0x06, 0x07]) {
    const input = registration({});
    input.subscription.keys.p256dh = toBase64Url([prefix, ...new Array<number>(64).fill(7)]);
    expect(pushRegistrationSchema.safeParse(input).success).toBe(false);
  }
});

it('hides both enrollment fields whenever capability is unavailable', () => {
  for (const fields of [{ publicKey: null }, { keyId: null }]) {
    expect(
      pushCapabilitySchema.safeParse(capability({ ready: false, reason: 'disabled', ...fields }))
        .success,
    ).toBe(false);
  }
});

describe('defaults', () => {
  it('starts with consent off, revision 0 and only the four approved types on', () => {
    expect(DEFAULT_PUSH_PREFERENCES).toEqual({
      pushEnabled: false,
      revision: 0,
      types: {
        task_assigned: true,
        project_shared: true,
        note_mentioned: true,
        task_mentioned: true,
        task_status_changed: false,
        task_note_added: false,
      },
    });
    expect(pushPreferencesSchema.parse(DEFAULT_PUSH_PREFERENCES)).toEqual(DEFAULT_PUSH_PREFERENCES);
  });

  it('hands out a mutable copy without touching the shared defaults', () => {
    const copy = defaultPushPreferences();
    copy.types.task_assigned = false;
    copy.pushEnabled = true;
    expect(DEFAULT_PUSH_TYPES.task_assigned).toBe(true);
    expect(defaultPushPreferences()).toEqual(DEFAULT_PUSH_PREFERENCES);
  });
});

describe('preferences', () => {
  it('accepts the documented shape and rejects unknown or unbounded values', () => {
    const preferences = { pushEnabled: true, types: { ...DEFAULT_PUSH_TYPES }, revision: 7 };
    expect(pushPreferencesSchema.parse(preferences)).toEqual(preferences);
    expect(pushPreferencesSchema.safeParse({ ...preferences, extra: 1 }).success).toBe(false);
    expect(pushPreferencesSchema.safeParse({ ...preferences, revision: -1 }).success).toBe(false);
    expect(pushPreferencesSchema.safeParse({ ...preferences, revision: 2147483648 }).success).toBe(
      false,
    );
    expect(pushPreferencesSchema.safeParse({ ...preferences, revision: 1.5 }).success).toBe(false);
    expect(
      pushPreferencesSchema.safeParse({
        ...preferences,
        types: { task_assigned: true, project_shared: true, note_mentioned: true },
      }).success,
    ).toBe(false);
  });

  it('requires a patch that changes the master switch or at least one type', () => {
    expect(pushPreferencePatchSchema.parse({ revision: 0, pushEnabled: true })).toEqual({
      revision: 0,
      pushEnabled: true,
    });
    expect(
      pushPreferencePatchSchema.parse({ revision: 0, types: { task_status_changed: true } }),
    ).toEqual({ revision: 0, types: { task_status_changed: true } });
    expect(pushPreferencePatchSchema.safeParse({ revision: 0 }).success).toBe(false);
    expect(pushPreferencePatchSchema.safeParse({ revision: 0, types: {} }).success).toBe(false);
    expect(
      pushPreferencePatchSchema.safeParse({ revision: 0, types: { future_type: true } }).success,
    ).toBe(false);
    expect(
      pushPreferencePatchSchema.safeParse({ revision: 0, pushEnabled: true, extra: true }).success,
    ).toBe(false);
    expect(pushPreferencePatchSchema.safeParse({ pushEnabled: true }).success).toBe(false);
  });
});

describe('capability', () => {
  it('publishes enrollment material only when ready', () => {
    expect(pushCapabilitySchema.parse(capability({}))).toEqual(capability({}));
    expect(pushCapabilitySchema.safeParse(capability({ publicKey: null })).success).toBe(false);
    expect(pushCapabilitySchema.safeParse(capability({ keyId: null })).success).toBe(false);
    expect(
      pushCapabilitySchema.safeParse(
        capability({ ready: false, reason: 'disabled', publicKey: null, keyId: null }),
      ).success,
    ).toBe(true);
    expect(pushCapabilitySchema.safeParse(capability({ ready: false })).success).toBe(false);
    expect(pushCapabilitySchema.safeParse(capability({ reason: 'unknown' })).success).toBe(false);
    // A not-ready capability must carry the reason and must not leak enrollment material.
    expect(
      pushCapabilitySchema.safeParse(
        capability({ ready: false, publicKey: null, keyId: null, reason: null }),
      ).success,
    ).toBe(false);
    expect(pushCapabilitySchema.safeParse(capability({ reason: 'disabled' })).success).toBe(false);
    expect(
      pushCapabilitySchema.safeParse(
        capability({
          ready: false,
          reason: 'scheduler_stale',
          publicKey: null,
          keyId: null,
          scheduler: { mode: 'scheduled', expectedIntervalSeconds: 60, lastCompletedAt: ISO },
        }),
      ).success,
    ).toBe(true);
  });

  it('bounds the scheduler block', () => {
    const scheduler = (overrides: Record<string, unknown>) => ({
      ...capability({}),
      scheduler: {
        mode: 'scheduled',
        expectedIntervalSeconds: 60,
        lastCompletedAt: ISO,
        ...overrides,
      },
    });
    expect(pushCapabilitySchema.safeParse(scheduler({ expectedIntervalSeconds: 59 })).success).toBe(
      false,
    );
    expect(
      pushCapabilitySchema.safeParse(scheduler({ expectedIntervalSeconds: 301 })).success,
    ).toBe(false);
    expect(pushCapabilitySchema.safeParse(scheduler({ mode: 'cron' })).success).toBe(false);
    expect(
      pushCapabilitySchema.safeParse(scheduler({ lastCompletedAt: 'yesterday' })).success,
    ).toBe(false);
    expect(
      pushCapabilitySchema.safeParse(
        scheduler({ mode: 'disabled', expectedIntervalSeconds: null, lastCompletedAt: null }),
      ).success,
    ).toBe(true);
    expect(pushCapabilitySchema.safeParse(scheduler({ extra: true })).success).toBe(false);
  });
});

describe('registration', () => {
  it('accepts an enable without a binding and a confirm with one', () => {
    expect(pushRegistrationSchema.parse(registration({}))).toEqual(registration({}));
    expect(
      pushRegistrationSchema.safeParse(registration({ intent: 'confirm', bindingId: UUID }))
        .success,
    ).toBe(true);
    expect(
      pushRegistrationSchema.safeParse(registration({ intent: 'confirm', bindingId: null }))
        .success,
    ).toBe(false);
    expect(
      pushRegistrationSchema.safeParse(registration({ intent: 'enable', bindingId: UUID })).success,
    ).toBe(false);
    expect(pushRegistrationSchema.safeParse(registration({ intent: 'rebind' })).success).toBe(
      false,
    );
    expect(pushRegistrationSchema.safeParse(registration({ extra: true })).success).toBe(false);
  });

  it('trims labels and bounds them to 1..80 characters', () => {
    expect(pushRegistrationSchema.parse(registration({ label: '  Laptop  ' })).label).toBe(
      'Laptop',
    );
    expect(pushRegistrationSchema.parse(registration({ label: null })).label).toBeNull();
    expect(pushRegistrationSchema.safeParse(registration({ label: '   ' })).success).toBe(false);
    expect(pushRegistrationSchema.safeParse(registration({ label: 'x'.repeat(81) })).success).toBe(
      false,
    );
    expect(pushRegistrationSchema.safeParse(registration({ label: 'x'.repeat(80) })).success).toBe(
      true,
    );
  });

  it('bounds the key id', () => {
    expect(pushRegistrationSchema.safeParse(registration({ keyId: 'a-b_C9' })).success).toBe(true);
    expect(pushRegistrationSchema.safeParse(registration({ keyId: '' })).success).toBe(false);
    expect(pushRegistrationSchema.safeParse(registration({ keyId: 'x'.repeat(65) })).success).toBe(
      false,
    );
    expect(pushRegistrationSchema.safeParse(registration({ keyId: 'bad key' })).success).toBe(
      false,
    );
  });

  it('rejects unusable endpoints and subscription keys', () => {
    const withSubscription = (subscription: Record<string, unknown>) =>
      registration({ subscription: { ...registration({}).subscription, ...subscription } });
    expect(
      pushRegistrationSchema.safeParse(
        withSubscription({ endpoint: `https://push.example.test/${'a'.repeat(2048)}` }),
      ).success,
    ).toBe(false);
    expect(
      pushRegistrationSchema.safeParse(
        withSubscription({ endpoint: 'https://push.example.test/é' }),
      ).success,
    ).toBe(false);
    expect(
      pushRegistrationSchema.safeParse(withSubscription({ expirationTime: ISO })).success,
    ).toBe(false);
    expect(
      pushRegistrationSchema.safeParse(withSubscription({ expirationTime: 1794517679563 })).success,
    ).toBe(true);
    expect(
      pushRegistrationSchema.safeParse(
        withSubscription({ keys: { p256dh: PUBLIC_KEY, auth: `${AUTH_SECRET}=` } }),
      ).success,
    ).toBe(false);
    expect(
      pushRegistrationSchema.safeParse(
        withSubscription({ keys: { p256dh: PUBLIC_KEY, auth: AUTH_SECRET.slice(0, 21) } }),
      ).success,
    ).toBe(false);
    const notUncompressed = toBase64Url([0x02, ...new Array<number>(64).fill(7)]);
    expect(
      pushRegistrationSchema.safeParse(
        withSubscription({ keys: { p256dh: notUncompressed, auth: AUTH_SECRET } }),
      ).success,
    ).toBe(false);
    const shorterPoint = toBase64Url([0x04, ...new Array<number>(63).fill(7)]);
    expect(
      pushRegistrationSchema.safeParse(
        withSubscription({ keys: { p256dh: shorterPoint, auth: AUTH_SECRET } }),
      ).success,
    ).toBe(false);
    expect(
      pushRegistrationSchema.safeParse(
        withSubscription({ keys: { p256dh: PUBLIC_KEY, auth: AUTH_SECRET, extra: 'x' } }),
      ).success,
    ).toBe(false);
  });
});

describe('device inventory and results', () => {
  const device = {
    id: UUID,
    label: 'Laptop',
    currentSession: true,
    state: 'active',
    createdAt: ISO,
    lastConfirmedAt: ISO,
    expiresAt: ISO,
  };

  it('never exposes provider material and keeps a bounded list', () => {
    expect(pushDeviceSchema.parse(device)).toEqual(device);
    expect(pushDeviceSchema.safeParse({ ...device, state: 'pending' }).success).toBe(false);
    expect(pushDeviceSchema.safeParse({ ...device, endpoint: 'https://x' }).success).toBe(false);
    expect(pushDeviceListSchema.parse({ items: [device] })).toEqual({ items: [device] });
    expect(pushDeviceListSchema.safeParse({ items: new Array(200).fill(device) }).success).toBe(
      true,
    );
    expect(pushDeviceListSchema.safeParse({ items: new Array(201).fill(device) }).success).toBe(
      false,
    );
  });

  it('carries the resulting preferences revision on registration', () => {
    const result = { device, bindingId: OTHER_UUID, preferencesRevision: 4 };
    expect(pushRegistrationResultSchema.parse(result)).toEqual(result);
    expect(
      pushRegistrationResultSchema.safeParse({ ...result, preferencesRevision: -1 }).success,
    ).toBe(false);
    expect(pushRegistrationResultSchema.safeParse({ ...result, bindingId: null }).success).toBe(
      false,
    );
  });

  it('reports dispatch counts as non-negative integers', () => {
    const result = { claimed: 2, accepted: 1, retried: 1, terminal: 0, budgetExhausted: true };
    expect(pushDispatchResultSchema.parse(result)).toEqual(result);
    expect(pushDispatchResultSchema.safeParse({ ...result, accepted: -1 }).success).toBe(false);
    expect(pushDispatchResultSchema.safeParse({ ...result, retried: 0.5 }).success).toBe(false);
    expect(pushDispatchResultSchema.safeParse({ ...result, budgetExhausted: 'true' }).success).toBe(
      false,
    );
    expect(pushDispatchResultSchema.safeParse({ claimed: 0 }).success).toBe(false);
  });
});
