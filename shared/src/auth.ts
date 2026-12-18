import { z } from 'zod';
import { SUPPORTED_LOCALES } from './i18n';

export const USER_STATUSES = ['invited', 'active', 'disabled'] as const;
export const IDENTITY_KINDS = ['person', 'service'] as const;
/**
 * Opt-in request header (value `1`) for the identity-kind markers: `isService` on public users and
 * `identityKind` on admin users. Without it responses keep the previous shape for strict clients.
 */
export const IDENTITY_KIND_HEADER = 'X-Prismage-Identity-Kind';
export const THEME_SETTINGS = ['light', 'dark', 'sgajo', 'system'] as const;
// The list is split where the database enum holds the retired task actions,
// so STORED_AUDIT_ACTIONS keeps the historical order the migrations created.
const ACTIVE_AUDIT_ACTIONS_BEFORE_RETIRED = [
  'auth.login',
  'auth.logout',
  'auth.token_create',
  'auth.token_revoke',
  'auth.device_approve',
  'user.invite',
  'user.update',
  'user.admin_change',
  'user.disable',
  'user.enable',
  'project.create',
  'project.update',
  'project.delete',
  'project.teams',
  'project.admin_list',
  'item.teams',
  'team.create',
  'team.update',
  'team.delete',
  'team.members',
  'asset.upload',
  'asset.link',
  'asset.unlink',
  'asset.delete',
  'asset.update',
  'task.move',
  'note.move',
  'property.move',
  'asset.move',
] as const;
const ACTIVE_AUDIT_ACTIONS_AFTER_RETIRED = [
  'task.subscribe',
  'task.unsubscribe',
  'settings.update',
] as const;
export const AUDIT_ACTIONS = [
  ...ACTIVE_AUDIT_ACTIONS_BEFORE_RETIRED,
  ...ACTIVE_AUDIT_ACTIONS_AFTER_RETIRED,
] as const;
// Read-only compatibility for historical audit rows; new events use AUDIT_ACTIONS.
// Order matters: it must match the database enum, otherwise drizzle-kit generates
// a migration that recreates the type.
export const STORED_AUDIT_ACTIONS = [
  ...ACTIVE_AUDIT_ACTIONS_BEFORE_RETIRED,
  'task.attach',
  'task.detach',
  ...ACTIVE_AUDIT_ACTIONS_AFTER_RETIRED,
  'user.role_change',
  'project.members',
  'share.update',
  'group.create',
  'group.update',
  'group.delete',
  'group.members',
] as const;
export const themeSchema = z.enum(THEME_SETTINGS);
export type ThemeSetting = z.infer<typeof themeSchema>;
export const idSchema = z.uuid();
const nameSchema = z.string().trim().min(1).max(100).nullable();
// shortcut: temporary password login, remove with it
const newPasswordSchema = z.string().min(8).max(256);
// The legacy body (no `kind`) still invites a person; `kind: 'service'` creates an agent identity.
export const inviteUserSchema = z.union([
  z.strictObject({
    email: z.string().trim().toLowerCase().pipe(z.email()),
    isAdmin: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('service'),
    name: z.string().trim().min(1).max(100),
  }),
]);
export type InviteUserInput = z.infer<typeof inviteUserSchema>;
export const updateUserSchema = z
  .strictObject({
    isAdmin: z.boolean().optional(),
    name: nameSchema.optional(),
    disabled: z.boolean().optional(),
    email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
    teamIds: z.array(idSchema).max(200).optional(),
    password: newPasswordSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0);
export const updateProfileSchema = z
  .strictObject({
    locale: z.enum(SUPPORTED_LOCALES).optional(),
    name: nameSchema.optional(),
    theme: themeSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0);
// Self-service change: the same policy as an admin reset, proven by the current password.
export const changePasswordSchema = z.strictObject({
  currentPassword: z.string().min(1).max(256),
  newPassword: newPasswordSchema,
});
/** Uploaded avatars: the raw image is the request body, so it also stays under the API body limit. */
export const AVATAR_MAX_BYTES = 1024 * 1024;
export const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const meSchema = z.strictObject({
  id: idSchema,
  email: z.email(),
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  isAdmin: z.boolean(),
  locale: z.string(),
  theme: themeSchema,
});
export const publicUserSchema = meSchema
  .pick({ id: true, name: true, email: true, avatarUrl: true })
  .extend({ isService: z.boolean().optional() });
export const directoryUserSchema = publicUserSchema.extend({ isAdmin: z.boolean() });
export const userSchema = meSchema.extend({
  identityKind: z.enum(IDENTITY_KINDS).optional(),
  googleSub: z.string().nullable(),
  status: z.enum(USER_STATUSES),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  lastLoginAt: z.iso.datetime().nullable(),
});
export const adminUsersSchema = z.strictObject({ items: z.array(userSchema) });
export const memberUsersSchema = z.strictObject({ items: z.array(directoryUserSchema) });
// shortcut: temporary password login, remove when SSO is the only login
export const passwordLoginSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(1).max(256),
});
export const authConfigSchema = z.strictObject({ passwordLogin: z.boolean() });
export type AuthConfig = z.infer<typeof authConfigSchema>;
export type Me = z.infer<typeof meSchema>;
export type User = z.infer<typeof userSchema>;
export const AUTH_ERRORS = [
  'not_invited',
  'disabled',
  'account_mismatch',
  'invalid_callback',
  'invalid_token',
  'provider_error',
] as const;
export type AuthError = (typeof AUTH_ERRORS)[number];
/**
 * Asset ownership refusals. Sent as such only to clients that opt in with `X-Prismage-Asset-Contract`;
 * everyone else receives the same status with `CONFLICT`.
 */
export const ASSET_CONTRACT_ERROR_CODES = [
  'ASSET_TASK_LINKED',
  'ASSET_PROJECT_CONFLICT',
  'ASSET_ASSOCIATION_CONFLICT',
  'ASSET_UNLINK_RETIRED',
  'ASSETS_CONFIRMATION_REQUIRED',
  'LIFECYCLE_STALE',
] as const;
export const API_ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'ENCRYPTED_VALUE_REQUIRED',
  'INTERNAL_ERROR',
  'BLOB_DELETE_FAILED',
  'LAST_ADMIN',
  'INVALID_REFERENCE',
  'INVALID_COVER',
  'PRIVATE_TEAM_LEVEL',
  'INVALID_PARENT',
  'SUBTASKS_OPEN',
  'SUBTASKS_FORBIDDEN',
  'SUBTASKS_ARCHIVE_REQUIRED',
  'TASK_ARCHIVED',
  'PARENT_ARCHIVED',
  'STORAGE_NOT_CONFIGURED',
  'ASSIGNEE_CANNOT_READ',
  'ASSIGNEE_READ_ONLY',
  'ACCESS_CHANGED',
  'INSUFFICIENT_SCOPE',
  'PUSH_UNAVAILABLE',
  'RATE_LIMITED',
  'AMBIGUOUS_AUTH',
  ...ASSET_CONTRACT_ERROR_CODES,
  'authorization_pending',
  'slow_down',
  'access_denied',
  'expired_token',
] as const;
/** Opaque staleness check returned by `ASSIGNEE_READ_ONLY` and echoed back with the decision. */
export const accessPreconditionSchema = z.string().regex(/^v1:[0-9a-f]{64}$/);
export const ASSIGNEE_ACCESS_REASONS = [
  'NO_ASSOCIATED_TEAMS',
  'ASSIGNEE_NOT_IN_ASSOCIATED_TEAMS',
] as const;
/** `reason` explains a disabled Yes, so it is present exactly when Yes cannot help. */
export const assigneeAccessErrorSchema = z
  .strictObject({
    canMakeEditable: z.boolean(),
    reason: z.enum(ASSIGNEE_ACCESS_REASONS).optional(),
    precondition: accessPreconditionSchema,
  })
  .refine((value) => value.canMakeEditable === (value.reason === undefined));
export type AssigneeAccessError = z.infer<typeof assigneeAccessErrorSchema>;
export const apiErrorSchema = z.strictObject({
  error: z.strictObject({
    code: z.enum(API_ERROR_CODES),
    message: z.string().optional(),
    taskIds: z.array(idSchema).optional(),
    issues: z.array(z.strictObject({ path: z.string(), code: z.string() })).optional(),
    assigneeAccess: assigneeAccessErrorSchema.optional(),
  }),
});
/** An error body without its `code`, as clients keep it. */
export type ApiErrorDetails = Omit<z.infer<typeof apiErrorSchema>['error'], 'code'>;
