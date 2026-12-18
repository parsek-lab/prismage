import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { users } from '../db/schema';
import { ApiError } from '../lib/errors';
import { verifyPassword } from '../lib/password';
import { auditFailedLogin, startSession } from './auth';

// shortcut: temporary password login, remove when SSO is the only login
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60_000;
// shortcut: in-memory rate limit, per process; move to the database or remove with this temporary login
const failures = new Map<string, number[]>();
// Bounds memory when keys rotate: longer keys are cut (an IPv6 address is at most 45 chars), and
// above MAX_KEYS stale entries go first, then the oldest keys. Insertion order is first-failure order.
const MAX_KEY_LENGTH = 320;
export const MAX_KEYS = 10_000;

const keyOf = (kind: 'email' | 'ip', value: string) => `${kind}:${value}`.slice(0, MAX_KEY_LENGTH);
function sweep(now: number) {
  if (failures.size <= MAX_KEYS) return;
  for (const key of failures.keys()) recent(key, now);
  for (const key of failures.keys()) {
    if (failures.size <= MAX_KEYS) break;
    failures.delete(key);
  }
}

function recent(key: string, now: number): number[] {
  const hits = (failures.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (hits.length) failures.set(key, hits);
  else failures.delete(key);
  return hits;
}
function limited(keys: string[], now: number) {
  return keys.some((key) => recent(key, now).length >= MAX_FAILURES);
}
function fail(keys: string[], now: number) {
  for (const key of keys) failures.set(key, [...recent(key, now), now]);
  sweep(now);
}
/** Test hook. */
export function resetPasswordLoginLimits() {
  failures.clear();
}

/** Test hooks: record a failure for an IP without running a login, and list the stored keys. */
export function recordPasswordLoginFailure(ip: string) {
  fail([keyOf('ip', ip)], Date.now());
}
export function passwordLoginLimitKeys() {
  return [...failures.keys()];
}

export function clearPasswordLoginFailures(email: string) {
  failures.delete(keyOf('email', email));
}

/** Proof for a signed-in password change: failures count against the account's login limit. */
export async function checkCurrentPassword(email: string, password: string, stored: string) {
  const key = keyOf('email', email);
  const now = Date.now();
  if (limited([key], now)) throw new ApiError(429, 'RATE_LIMITED');
  if (await verifyPassword(password, stored)) return;
  fail([key], now);
  throw new ApiError(403, 'FORBIDDEN');
}

/** Returns a session token; every credential failure throws the same 401. */
export async function passwordLogin(email: string, password: string, ip: string) {
  const keys = [keyOf('email', email), keyOf('ip', ip)];
  const now = Date.now();
  if (limited(keys, now)) throw new ApiError(429, 'RATE_LIMITED');
  const db = getDb();
  const [user] = await db.select().from(users).where(eq(users.email, email));
  const valid = await verifyPassword(password, user?.passwordHash ?? null);
  if (!user || !valid || user.status === 'disabled' || user.identityKind !== 'person') {
    fail(keys, now);
    await auditFailedLogin();
    throw new ApiError(401, 'UNAUTHENTICATED');
  }
  // Re-check under the row lock: an admin may have disabled the user or reset the password
  // while scrypt ran, and startSession would otherwise re-activate the account.
  const token = await db.transaction(async (tx) => {
    const [fresh] = await tx.select().from(users).where(eq(users.id, user.id)).for('update');
    if (!fresh || fresh.status === 'disabled' || fresh.passwordHash !== user.passwordHash)
      return null;
    return startSession(tx, user.id);
  });
  if (!token) {
    fail(keys, now);
    await auditFailedLogin();
    throw new ApiError(401, 'UNAUTHENTICATED');
  }
  failures.delete(keys[0]!);
  return token;
}
