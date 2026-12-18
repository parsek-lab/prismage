import { z } from 'zod';
import { idSchema } from './auth';
import { NOTIFICATION_TYPES } from './notifications';

/**
 * Push channel contract (v1), frozen by docs/specs/push-notifications-contracts.md
 * and its normative section 9.1. These are exact wire shapes: no unknown fields,
 * no coercions, and no wildcard for future notification types.
 */

/** The approved notification types a user can switch individually; future types stay off. */
export const PUSH_TYPES = NOTIFICATION_TYPES;
export type PushType = (typeof PUSH_TYPES)[number];

export const PUSH_CAPABILITY_REASONS = [
  'disabled',
  'configuration',
  'scheduler_unverified',
  'scheduler_stale',
] as const;
export const PUSH_SCHEDULER_MODES = ['disabled', 'manual', 'scheduled'] as const;
export const PUSH_DEVICE_STATES = ['active', 'revoked', 'expired'] as const;
export const PUSH_REGISTRATION_INTENTS = ['enable', 'confirm'] as const;
/** Scheduler cadence allowed for `scheduled` mode, in seconds. */
export const PUSH_SCHEDULER_INTERVAL_BOUNDS = { min: 60, max: 300 } as const;
/** Device list cap the inventory route must honour. */
export const PUSH_DEVICE_INVENTORY_LIMIT = 200;
export const PUSH_LABEL_MAX_LENGTH = 80;
export const PUSH_ENDPOINT_MAX_LENGTH = 2048;
export const PUSH_REVISION_MAXIMUM = 2147483647;

const revisionSchema = z.number().int().min(0).max(PUSH_REVISION_MAXIMUM);
const isoDateTimeSchema = z.iso.datetime();

/** Trimmed device label, or null when the browser gave none. */
export const pushLabelSchema = z.string().trim().min(1).max(PUSH_LABEL_MAX_LENGTH).nullable();

/** VAPID key identifier: bounded ASCII, never an opaque secret. */
export const pushKeyIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Decoded byte count of a canonical unpadded base64url string, or null when malformed. */
function base64UrlBytes(value: string): number | null {
  if (!BASE64URL_PATTERN.test(value)) return null;
  const remainder = value.length % 4;
  if (remainder === 1) return null;
  // Unpadded canonical form carries no padding, so the unused trailing bits must be zero.
  const last = BASE64URL_ALPHABET.indexOf(value.at(-1)!);
  if (remainder === 2 && last % 16 !== 0) return null;
  if (remainder === 3 && last % 4 !== 0) return null;
  return Math.floor((value.length * 6) / 8);
}

/**
 * Browser public key: canonical unpadded base64url of an uncompressed P-256 point.
 * 65 bytes start with 0x04, whose first six bits are `000001`, so the first
 * character is `B` (alphabet index 1); the next character's top two bits must be zero.
 * This checks encoding/point format only. Enrollment must also validate curve membership
 * with the server's built-in crypto before persisting a browser key.
 */
const p256dhSchema = z
  .string()
  .refine(
    (value) =>
      base64UrlBytes(value) === 65 &&
      value.startsWith('B') &&
      BASE64URL_ALPHABET.indexOf(value[1]!) < 16,
  );

/** Browser auth secret: canonical unpadded base64url of 16 bytes. */
const authSchema = z.string().refine((value) => base64UrlBytes(value) === 16);

export const pushTypesSchema = z.strictObject({
  task_assigned: z.boolean(),
  project_shared: z.boolean(),
  note_mentioned: z.boolean(),
  task_mentioned: z.boolean(),
  task_status_changed: z.boolean(),
  task_note_added: z.boolean(),
});
export type PushTypes = z.infer<typeof pushTypesSchema>;

export const pushPreferencesSchema = z.strictObject({
  pushEnabled: z.boolean(),
  types: pushTypesSchema,
  revision: revisionSchema,
});
export type PushPreferences = z.infer<typeof pushPreferencesSchema>;

/**
 * Partial update: one write either changes the master switch or at least one
 * type. An empty partial types object is not a no-op the client may send.
 */
export const pushPreferencePatchSchema = z
  .strictObject({
    revision: revisionSchema,
    pushEnabled: z.boolean().optional(),
    types: pushTypesSchema.partial().optional(),
  })
  .refine((patch) => patch.pushEnabled !== undefined || Object.keys(patch.types ?? {}).length > 0);
export type PushPreferencePatch = z.infer<typeof pushPreferencePatchSchema>;

export const pushSchedulerSchema = z.strictObject({
  mode: z.enum(PUSH_SCHEDULER_MODES),
  expectedIntervalSeconds: z
    .number()
    .int()
    .min(PUSH_SCHEDULER_INTERVAL_BOUNDS.min)
    .max(PUSH_SCHEDULER_INTERVAL_BOUNDS.max)
    .nullable(),
  lastCompletedAt: isoDateTimeSchema.nullable(),
});
export type PushScheduler = z.infer<typeof pushSchedulerSchema>;

/** Capability is public: it never carries a VAPID private key or scheduler secret. */
export const pushCapabilitySchema = z
  .strictObject({
    ready: z.boolean(),
    reason: z.enum(PUSH_CAPABILITY_REASONS).nullable(),
    publicKey: z.string().nullable(),
    keyId: pushKeyIdSchema.nullable(),
    scheduler: pushSchedulerSchema,
  })
  // A reason always explains why push is not ready; ready means no reason left.
  .refine((capability) => capability.ready === (capability.reason === null), { path: ['reason'] })
  // Not ready hides the enrollment material; ready without it is unusable.
  .refine(
    (capability) =>
      capability.ready
        ? capability.publicKey !== null && capability.keyId !== null
        : capability.publicKey === null && capability.keyId === null,
    { path: ['publicKey'] },
  );
export type PushCapability = z.infer<typeof pushCapabilitySchema>;

export const pushSubscriptionSchema = z.strictObject({
  endpoint: z
    .string()
    .max(PUSH_ENDPOINT_MAX_LENGTH)
    .regex(/^[\x21-\x7e]+$/),
  // Future-expiry is checked server-side against the clock; here only the type is fixed.
  expirationTime: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  keys: z.strictObject({ p256dh: p256dhSchema, auth: authSchema }),
});
export type PushSubscription = z.infer<typeof pushSubscriptionSchema>;

/**
 * `enable` enrolls a new or rebound device and must not name a binding;
 * `confirm` refreshes an existing one and must name its binding.
 */
export const pushRegistrationSchema = z
  .strictObject({
    revision: revisionSchema,
    intent: z.enum(PUSH_REGISTRATION_INTENTS),
    bindingId: idSchema.nullable(),
    keyId: pushKeyIdSchema,
    label: pushLabelSchema,
    subscription: pushSubscriptionSchema,
  })
  .refine(
    (registration) => (registration.intent === 'enable') === (registration.bindingId === null),
  );
export type PushRegistration = z.infer<typeof pushRegistrationSchema>;

/** Inventory entry: never exposes endpoint, keys or the session id. */
export const pushDeviceSchema = z.strictObject({
  id: idSchema,
  label: pushLabelSchema,
  currentSession: z.boolean(),
  state: z.enum(PUSH_DEVICE_STATES),
  createdAt: isoDateTimeSchema,
  lastConfirmedAt: isoDateTimeSchema,
  expiresAt: isoDateTimeSchema,
});
export type PushDevice = z.infer<typeof pushDeviceSchema>;

export const pushDeviceListSchema = z.strictObject({
  items: z.array(pushDeviceSchema).max(PUSH_DEVICE_INVENTORY_LIMIT),
});
export type PushDeviceList = z.infer<typeof pushDeviceListSchema>;

export const pushRegistrationResultSchema = z.strictObject({
  device: pushDeviceSchema,
  bindingId: idSchema,
  preferencesRevision: revisionSchema,
});
export type PushRegistrationResult = z.infer<typeof pushRegistrationResultSchema>;

export const pushDispatchResultSchema = z.strictObject({
  claimed: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
  retried: z.number().int().nonnegative(),
  terminal: z.number().int().nonnegative(),
  budgetExhausted: z.boolean(),
});
export type PushDispatchResult = z.infer<typeof pushDispatchResultSchema>;

/** Approved initial state for a user with no stored preferences: consent off. */
export const DEFAULT_PUSH_TYPES: PushTypes = Object.freeze({
  task_assigned: true,
  project_shared: true,
  note_mentioned: true,
  task_mentioned: true,
  task_status_changed: false,
  task_note_added: false,
});
export const DEFAULT_PUSH_PREFERENCES: PushPreferences = Object.freeze({
  pushEnabled: false,
  types: DEFAULT_PUSH_TYPES,
  revision: 0,
});

/** Fresh copy of the defaults, safe for callers that mutate their own state. */
export function defaultPushPreferences(): PushPreferences {
  return { pushEnabled: false, types: { ...DEFAULT_PUSH_TYPES }, revision: 0 };
}
