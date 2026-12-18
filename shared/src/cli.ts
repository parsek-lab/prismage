import { z } from 'zod';
import { idSchema } from './auth';

export const CLI_VERSION = '0.18.5';
export const TOKEN_SCOPES = ['read', 'write'] as const;
export const DEVICE_STATUSES = ['pending', 'approved', 'denied', 'consumed'] as const;
export const tokenScopeSchema = z.enum(TOKEN_SCOPES);
export const tokenLifetimeSchema = z.number().int().min(1).max(365).default(90);
export const createTokenSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  scope: tokenScopeSchema,
  expiresInDays: tokenLifetimeSchema,
});
export const apiTokenSchema = z.strictObject({
  id: idSchema,
  name: z.string(),
  prefix: z.string(),
  scope: tokenScopeSchema,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
});
export const apiTokensSchema = z.strictObject({ items: z.array(apiTokenSchema) });
export const createdTokenSchema = apiTokenSchema.extend({ token: z.string() });
export type ApiToken = z.infer<typeof apiTokenSchema>;
export type TokenScope = z.infer<typeof tokenScopeSchema>;
export const userCodeSchema = z
  .string()
  .transform((s) => s.replace(/-/g, '').toUpperCase())
  .pipe(z.string().regex(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/));
export const startDeviceSchema = z.strictObject({ clientName: z.string().trim().min(1).max(93) });
export const deviceCodeSchema = z.strictObject({ deviceCode: z.string().min(1).max(200) });
export const deviceUserCodeSchema = z.strictObject({ userCode: userCodeSchema });
export const approveDeviceSchema = deviceUserCodeSchema.extend({
  scope: tokenScopeSchema,
  expiresInDays: tokenLifetimeSchema,
});
export const deviceStartedSchema = z.strictObject({
  deviceCode: z.string(),
  userCode: z.string(),
  verificationUri: z.url(),
  verificationUriComplete: z.url(),
  interval: z.literal(5),
  expiresIn: z.literal(600),
});
export const devicePreviewSchema = z.strictObject({
  clientName: z.string(),
  createdAt: z.iso.datetime(),
  scope: tokenScopeSchema,
  expiresInDays: z.number().int(),
});
export const deviceTokenSchema = z.strictObject({
  token: z.string(),
  expiresAt: z.iso.datetime(),
  scope: tokenScopeSchema,
  user: z.strictObject({ email: z.email(), name: z.string().nullable() }),
});
export const cliVersionSchema = z.strictObject({ version: z.string() });
