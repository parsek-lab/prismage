import { z } from 'zod';

export const UPLOAD_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'text/markdown',
  'text/plain',
  'text/csv',
  'application/zip',
  'video/mp4',
] as const;
export const uploadSettingsSchema = z.strictObject({
  maxBytes: z.number().int().min(1).max(5368709120),
  allowedTypes: z
    .array(z.enum(UPLOAD_TYPES))
    .max(UPLOAD_TYPES.length)
    .refine((types) => new Set(types).size === types.length),
});
export type UploadSettings = z.infer<typeof uploadSettingsSchema>;
export const DEFAULT_UPLOAD_SETTINGS: UploadSettings = {
  maxBytes: 104857600,
  allowedTypes: [...UPLOAD_TYPES],
};
