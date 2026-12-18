import { z } from 'zod';
import { idSchema, publicUserSchema } from './auth';
import { listSearchSchema, tagSchema, tagsSchema } from './properties';
import { itemAccessShape, itemTeamsInputSchema } from './teams';

export const ASSET_KINDS = ['file', 'link'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export const ASSET_STATUSES = ['pending', 'ready'] as const;
export const assetNameSchema = z.string().trim().min(1).max(255);
export const assetUrlSchema = z.url({ protocol: /^https?$/ }).max(2048);
export const assetSchema = z.strictObject({
  id: idSchema,
  kind: z.enum(ASSET_KINDS),
  status: z.literal('ready'),
  name: z.string(),
  blobPathname: z.string().nullable(),
  url: assetUrlSchema.nullable(),
  contentType: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  uploader: publicUserSchema,
  createdAt: z.iso.datetime(),
  canDelete: z.boolean(),
});
export const assetsSchema = z.strictObject({ items: z.array(assetSchema) });
export const assetDetailSchema = assetSchema.extend({ linkedProjectIds: z.array(idSchema) });
/**
 * Opt-in request header (value `1`) for the asset ownership contract: capability fields on assets
 * and links and the specific refusal codes. Without it responses keep the previous strict shapes.
 */
export const ASSET_CONTRACT_HEADER = 'X-Prismage-Asset-Contract';
/** Capability fields are optional: a client talking to an older server treats absence as false. */
export const assetV2Schema = assetSchema.extend({ canRename: z.boolean().optional() });
export const assetsV2Schema = z.strictObject({ items: z.array(assetV2Schema) });
export const assetDetailV2Schema = assetV2Schema.extend({ linkedProjectIds: z.array(idSchema) });
/** Display name only: the stored file name and the Blob pathname never change. */
export const assetRenameSchema = z.strictObject({ name: assetNameSchema });
export type AssetRename = z.infer<typeof assetRenameSchema>;
/** The immutable file name: the last segment of the Blob pathname. */
export function storedFilename(blobPathname: string): string {
  const name = blobPathname.slice(blobPathname.lastIndexOf('/') + 1);
  if (!name) throw new Error('Stored pathname has no file name');
  return name;
}
export const projectAssetSchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  projectName: z.string(),
  asset: assetSchema,
  createdBy: idSchema,
  createdAt: z.iso.datetime(),
  tags: z.array(z.string()),
  ...itemAccessShape,
  canUnlink: z.boolean(),
  /** Unlinking a project asset, or deleting a task-owned one (needs write on the task). */
  canRemove: z.boolean(),
  taskOwned: z.boolean(),
  /** The owning task; null when there is none or the caller cannot read it. */
  task: z.strictObject({ id: idSchema, title: z.string() }).nullable(),
});
export const projectAssetsSchema = z.strictObject({ items: z.array(projectAssetSchema) });
export const projectAssetV2Schema = projectAssetSchema.extend({
  asset: assetV2Schema,
  canDetach: z.boolean().optional(),
  canMove: z.boolean().optional(),
});
export const projectAssetsV2Schema = z.strictObject({ items: z.array(projectAssetV2Schema) });
/** An asset affected by a lifecycle operation, listed by its full name. */
export const lifecycleAssetSchema = z.strictObject({
  id: idSchema,
  name: z.string(),
  kind: z.enum(ASSET_KINDS),
});
export const lifecycleFingerprintSchema = z.string().regex(/^v1:[0-9a-f]{64}$/);
export type LifecycleAsset = z.infer<typeof lifecycleAssetSchema>;
export const projectAssetListQuerySchema = z.strictObject({
  tag: tagSchema.optional(),
  q: listSearchSchema.optional(),
  kind: z.enum(ASSET_KINDS).optional(),
  includeChildren: z.enum(['true', 'false']).optional(),
  hideTaskItems: z.enum(['true', 'false']).optional(),
});
/** Asset facets accept the same scope and task-ownership filter as the list, nothing else. */
export const projectAssetFilterOptionsQuerySchema = z.strictObject({
  includeChildren: z.enum(['true', 'false']).optional(),
  hideTaskItems: z.enum(['true', 'false']).optional(),
});
export const updateProjectAssetSchema = z
  .strictObject({ tags: tagsSchema.optional(), teams: itemTeamsInputSchema.optional() })
  .refine((value) => Object.keys(value).length > 0);
export const createProjectAssetSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('link'),
    name: assetNameSchema,
    url: assetUrlSchema,
    taskId: idSchema.optional(),
  }),
  z.strictObject({ kind: z.literal('existing'), assetId: idSchema }),
]);
export const assetPathnameInputSchema = z.strictObject({ name: assetNameSchema });
export const assetPathnameSchema = z.strictObject({ pathname: z.string() });
export const assetUploadPayloadSchema = z.strictObject({
  projectId: idSchema,
  name: assetNameSchema,
  taskId: idSchema.optional(),
});
export const assetCompleteSchema = z.strictObject({
  projectId: idSchema,
  taskId: idSchema.optional(),
});
export const assetListQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
});
export const assetTokenEventSchema = z.strictObject({
  type: z.literal('blob.generate-client-token'),
  payload: z.strictObject({
    pathname: z.string().max(300),
    clientPayload: z.string().max(1024),
    multipart: z.boolean().default(false),
  }),
});
export type Asset = z.infer<typeof assetSchema>;
export type AssetDetail = z.infer<typeof assetDetailSchema>;
export type ProjectAsset = z.infer<typeof projectAssetSchema>;
export type ProjectAssetV2 = z.infer<typeof projectAssetV2Schema>;
export type CreateProjectAsset = z.infer<typeof createProjectAssetSchema>;
export type UpdateProjectAsset = z.infer<typeof updateProjectAssetSchema>;
