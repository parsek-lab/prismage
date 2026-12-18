import { randomUUID } from 'node:crypto';
import { and, asc, eq, ne } from 'drizzle-orm';
import {
  AVATAR_MAX_BYTES,
  meSchema,
  publicUserSchema,
  userSchema,
  type InviteUserInput,
  type Me,
  type ThemeSetting,
  type TokenScope,
} from 'shared';
import { mentionableFilter, userListFilter } from '../authz/users';
import { getDb, one } from '../db/client';
import { sessions, users } from '../db/schema';
import { audit } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { fileStore, type FileStore } from '../lib/files';
import { sniffImageType, type ImageType } from '../lib/safe-fetch';
import { wantsIdentityKind } from '../lib/identity-marker';
import { hashPassword } from '../lib/password';
import { conflict } from '../lib/validation';
import { checkCurrentPassword, clearPasswordLoginFailures } from './password-login';
import { deleteBlobs } from './task-owned-assets';
import { setUserTeams } from './teams';
import { createToken, revokeUserTokens } from './tokens';
import { revokeOtherPush, revokePush } from './push';

type UserRow = typeof users.$inferSelect;
export function userDto(row: UserRow) {
  // Whitelist-by-omission: the password hash must never reach a DTO.
  const { passwordHash, identityKind, ...safe } = row;
  void passwordHash;
  return userSchema.parse({
    ...safe,
    ...(wantsIdentityKind() ? { identityKind } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
  });
}
export function meDto(row: UserRow) {
  return meSchema.parse({
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatarUrl,
    isAdmin: row.isAdmin,
    locale: row.locale,
    theme: row.theme,
  });
}
export function publicUserDto(row: UserRow) {
  return publicUserSchema.parse({
    id: row.id,
    name: row.name,
    email: row.email,
    avatarUrl: row.avatarUrl,
    ...(wantsIdentityKind() ? { isService: row.identityKind === 'service' } : {}),
  });
}

export async function listUsers(actor: Me) {
  // shortcut: no pagination, add it if any list nears 200
  const rows = await getDb()
    .select()
    .from(users)
    .where(userListFilter(actor))
    .orderBy(asc(users.name), asc(users.email))
    .limit(200);
  return {
    items: rows.map((row) =>
      actor.isAdmin ? userDto(row) : { ...publicUserDto(row), isAdmin: row.isAdmin },
    ),
  };
}
/** The `@` picker: only users the caller shares a team with, whatever the caller's role. */
export async function listMentionableUsers(actor: Me) {
  // shortcut: no pagination, add it if any list nears 200
  const rows = await getDb()
    .select()
    .from(users)
    .where(mentionableFilter(actor.id))
    .orderBy(asc(users.name), asc(users.email))
    .limit(200);
  return { items: rows.map(publicUserDto) };
}

export async function inviteUser(actorId: string, input: InviteUserInput) {
  const id = randomUUID();
  // A service identity is active at once and never gets an invitation, credential or private team.
  const values =
    'kind' in input
      ? {
          id,
          identityKind: 'service' as const,
          email: `service-${id}@agents.invalid`,
          name: input.name,
          status: 'active' as const,
        }
      : { id, ...input, status: 'invited' as const };
  return conflict(() =>
    getDb().transaction(async (tx) => {
      const row = one(await tx.insert(users).values(values).returning());
      await audit(tx, {
        actorId,
        action: 'user.invite',
        resourceType: 'user',
        resourceId: row.id,
        meta: { fields: 'kind' in input ? ['name', 'kind'] : ['email', 'isAdmin'] },
      });
      return userDto(row);
    }),
  );
}
/** Admin issuance for a service identity; the token is shown once and never stored in clear. */
export async function issueServiceToken(
  actorId: string,
  id: string,
  input: { name: string; scope: TokenScope; expiresInDays: number },
) {
  return getDb().transaction(async (tx) => {
    // updateUser locks every admin row first; taking the actor's row before the target keeps the
    // same order, so a concurrent disable either waits for this issuance or this waits for it.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, actorId)).for('key share');
    const [user] = await tx.select().from(users).where(eq(users.id, id)).for('update');
    if (!user || user.identityKind !== 'service') throw new ApiError(404, 'NOT_FOUND');
    if (user.status !== 'active') throw new ApiError(409, 'CONFLICT');
    return createToken(tx, id, input, actorId);
  });
}
export async function updateUser(
  actorId: string,
  id: string,
  input: {
    isAdmin?: boolean;
    name?: string | null;
    disabled?: boolean;
    email?: string;
    teamIds?: string[];
    password?: string;
  },
) {
  const passwordHash = input.password ? await hashPassword(input.password) : undefined;
  const user = await conflict(() =>
    getDb().transaction(async (tx) => {
      // Serialize all admin lifecycle changes, including promotions/enables.
      const admins = await tx
        .select()
        .from(users)
        .where(eq(users.isAdmin, true))
        .orderBy(asc(users.id))
        .for('update');
      const [old] = await tx.select().from(users).where(eq(users.id, id)).for('update');
      if (!old) throw new ApiError(404, 'NOT_FOUND');
      const service = old.identityKind === 'service';
      // The database rejects these too; this keeps the error a clean 400 before any write.
      if (
        service &&
        (input.isAdmin ||
          input.password ||
          (input.email !== undefined && input.email !== old.email))
      )
        throw new ApiError(400, 'VALIDATION_ERROR');
      // Email is only for fixing invite typos: a Google identity is already bound to it.
      const email =
        input.email !== undefined && input.email !== old.email ? input.email : undefined;
      if (email && old.googleSub !== null) throw new ApiError(409, 'CONFLICT');
      const isAdmin = input.isAdmin ?? old.isAdmin;
      const status =
        input.disabled === undefined
          ? old.status
          : input.disabled
            ? 'disabled'
            : old.lastLoginAt === null && !service
              ? 'invited'
              : 'active';
      if (
        old.isAdmin &&
        old.status === 'active' &&
        (!isAdmin || status !== 'active') &&
        admins.filter((u) => u.status === 'active').length <= 1
      )
        throw new ApiError(409, 'LAST_ADMIN');
      const row = one(
        await tx
          .update(users)
          .set({
            isAdmin,
            status,
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(email ? { email } : {}),
            ...(passwordHash ? { passwordHash } : {}),
            updatedAt: new Date(),
          })
          .where(eq(users.id, id))
          .returning(),
      );
      // A new password also ends every other credential of the account.
      if (old.isAdmin !== isAdmin || status === 'disabled' || passwordHash) {
        await revokePush(tx, id);
        await tx.delete(sessions).where(eq(sessions.userId, id));
        await revokeUserTokens(tx, actorId, id);
      }
      const event = { actorId, resourceType: 'user', resourceId: id };
      if (old.isAdmin !== isAdmin)
        await audit(tx, { ...event, action: 'user.admin_change', meta: { fields: ['isAdmin'] } });
      if (old.status !== status)
        await audit(tx, {
          ...event,
          action: status === 'disabled' ? 'user.disable' : 'user.enable',
          meta: { fields: ['disabled'] },
        });
      const fields = [
        ...(input.name !== undefined ? ['name' as const] : []),
        ...(email ? ['email' as const] : []),
        ...(passwordHash ? ['password' as const] : []),
      ];
      if (fields.length) await audit(tx, { ...event, action: 'user.update', meta: { fields } });
      if (input.teamIds) await setUserTeams(tx, actorId, id, input.teamIds);
      return userDto(row);
    }),
  );
  if (passwordHash) clearPasswordLoginFailures(user.email);
  return user;
}
export async function updateProfile(
  id: string,
  input: { name?: string | null; locale?: string; theme?: ThemeSetting },
) {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .update(users)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    // An agent's name is admin-managed (it labels the agent's work); rolls the update back.
    if (row.identityKind === 'service' && input.name !== undefined)
      throw new ApiError(403, 'FORBIDDEN');
    // A preference such as the theme is not audited.
    const fields = Object.keys(input).filter((key) => key !== 'theme') as ('name' | 'locale')[];
    if (fields.length)
      await audit(tx, {
        actorId: id,
        action: 'user.update',
        resourceType: 'user',
        resourceId: id,
        meta: { fields },
      });
    return meDto(row);
  });
}

// shortcut: temporary password login, remove with it
/** The caller's own change; every other session, push binding and API token of the account ends. */
export async function changeOwnPassword(
  user: Me,
  sessionId: string,
  input: { currentPassword: string; newPassword: string },
) {
  const db = getDb();
  const [row] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, user.id));
  // An SSO-only account has no password to prove; only an admin may set its first one.
  if (!row?.passwordHash) throw new ApiError(409, 'CONFLICT');
  await checkCurrentPassword(user.email, input.currentPassword, row.passwordHash);
  const passwordHash = await hashPassword(input.newPassword);
  await db.transaction(async (tx) => {
    const [fresh] = await tx
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, user.id))
      .for('update');
    // Changed while scrypt ran (admin reset, another tab): the proof no longer holds.
    if (fresh?.passwordHash !== row.passwordHash) throw new ApiError(409, 'CONFLICT');
    await tx
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, user.id));
    await revokeOtherPush(tx, user.id, sessionId);
    await tx.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, sessionId)));
    await revokeUserTokens(tx, user.id, user.id);
    await audit(tx, {
      actorId: user.id,
      action: 'user.update',
      resourceType: 'user',
      resourceId: user.id,
      meta: { fields: ['password'] },
    });
  });
  clearPasswordLoginFailures(user.email);
}

const AVATAR_EXTENSION: Record<ImageType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};
const AVATAR_FILE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/;
/** Uploaded avatars are served by the API at `/api/users/<id>/avatar/<file>`; Google ones are external. */
const avatarUrl = (userId: string, file: string) => `/api/users/${userId}/avatar/${file}`;
/** The private blob behind an uploaded avatar URL, or null for any other URL. */
function avatarBlob(userId: string, url: string | null) {
  const prefix = avatarUrl(userId, '');
  const file = url?.startsWith(prefix) ? url.slice(prefix.length) : '';
  return AVATAR_FILE.test(file) ? `avatars/${userId}/${file}` : null;
}

/** Replaces (`bytes`) or removes (`null`) the caller's avatar; the previous upload is deleted. */
export async function setOwnAvatar(
  userId: string,
  bytes: Buffer | null,
  store: FileStore = fileStore,
) {
  let pathname: string | null = null;
  let url: string | null = null;
  if (bytes) {
    // The type comes from the bytes, never from the client: SVG and anything else is refused.
    const type = sniffImageType(bytes);
    if (!type || bytes.length > AVATAR_MAX_BYTES) throw new ApiError(400, 'VALIDATION_ERROR');
    const file = `${randomUUID()}.${AVATAR_EXTENSION[type]}`;
    pathname = `avatars/${userId}/${file}`;
    url = avatarUrl(userId, file);
    await store.put(pathname, bytes, type);
  }
  let result;
  try {
    result = await getDb().transaction(async (tx) => {
      const [old] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
      if (!old) throw new ApiError(404, 'NOT_FOUND');
      const row = one(
        await tx
          .update(users)
          .set({ avatarUrl: url, updatedAt: new Date() })
          .where(eq(users.id, userId))
          .returning(),
      );
      await audit(tx, {
        actorId: userId,
        action: 'user.update',
        resourceType: 'user',
        resourceId: userId,
        meta: { fields: ['avatarUrl'] },
      });
      return { me: meDto(row), previous: avatarBlob(userId, old.avatarUrl) };
    });
  } catch (error) {
    // The new blob is orphaned when the row was not committed: remove it, ignoring cleanup errors.
    if (pathname) await store.del(pathname).catch(() => undefined);
    throw error;
  }
  // Best effort: a leftover blob is unreachable, since only the current avatar is served.
  if (result.previous) await deleteBlobs([result.previous], store);
  return result.me;
}

/** Any signed-in user may see any current avatar, as with the public Google picture URLs. */
export async function avatarFile(userId: string, file: string) {
  const [row] = await getDb()
    .select({ avatarUrl: users.avatarUrl })
    .from(users)
    .where(eq(users.id, userId));
  const pathname = avatarBlob(userId, avatarUrl(userId, file));
  if (!row || !pathname || row.avatarUrl !== avatarUrl(userId, file))
    throw new ApiError(404, 'NOT_FOUND');
  const type = (Object.keys(AVATAR_EXTENSION) as ImageType[]).find((key) =>
    file.endsWith(`.${AVATAR_EXTENSION[key]}`),
  )!;
  return { pathname, type };
}
