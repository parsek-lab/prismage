import { z } from 'zod';
import { lifecycleAssetSchema, lifecycleFingerprintSchema } from './assets';
import { idSchema } from './auth';
import { projectLevelSchema, projectTeamSchema, projectTeamsInputSchema } from './teams';

export const PROJECT_STATUSES = ['planned', 'active', 'on_hold', 'done', 'archived'] as const;
export const projectStatusSchema = z.enum(PROJECT_STATUSES);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

const nameSchema = z.string().trim().min(1).max(200);
const notesSchema = z.string().max(5000).nullable();

export const COVER_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
] as const;
export const projectCoverSchema = z.strictObject({ linkId: idSchema, assetId: idSchema });

export const projectSchema = z.strictObject({
  id: idSchema,
  name: z.string(),
  description: z.string().nullable(),
  status: projectStatusSchema,
  cover: projectCoverSchema.nullable(),
  // Null when there is no parent or the requesting user cannot read it.
  parent: z.strictObject({ id: idSchema, name: z.string() }).nullable(),
  // Tasks in `todo` that the requesting user can read.
  todoCount: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export const projectDetailSchema = projectSchema.extend({
  myLevel: projectLevelSchema,
  // Child projects the requesting user can read.
  childCount: z.number().int().nonnegative(),
});
export const projectsSchema = z.strictObject({ items: z.array(projectSchema) });
export type Project = z.infer<typeof projectSchema>;
export type ProjectDetail = z.infer<typeof projectDetailSchema>;

// Administrative inventory exposes metadata and access only, never item/cover identifiers.
export const adminProjectSchema = projectSchema
  .omit({ cover: true, todoCount: true, parent: true })
  .extend({
    teams: z.array(projectTeamSchema),
  });
export const adminProjectsSchema = z.strictObject({ items: z.array(adminProjectSchema) });
export type AdminProject = z.infer<typeof adminProjectSchema>;

export const createProjectSchema = z.strictObject({
  name: nameSchema,
  description: notesSchema.optional(),
  status: projectStatusSchema.optional(),
  teams: projectTeamsInputSchema.optional(),
});
export const updateProjectSchema = z
  .strictObject({
    name: nameSchema.optional(),
    description: notesSchema.optional(),
    status: projectStatusSchema.optional(),
    coverLinkId: idSchema.nullable().optional(),
    parentId: idSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0);
export type UpdateProjectInput = z.input<typeof updateProjectSchema>;
export const moveItemSchema = z.strictObject({ projectId: idSchema });
export const movePropertySchema = moveItemSchema.extend({
  allowDuplicateKey: z.boolean().optional(),
});
export type MoveProperty = z.infer<typeof movePropertySchema>;
export const projectListQuerySchema = z.strictObject({
  hasOpenTasks: z.enum(['true', 'false']).optional(),
  hasTodoTasks: z.enum(['true', 'false']).optional(),
  hasMyTodoTasks: z.enum(['true', 'false']).optional(),
  status: projectStatusSchema.optional(),
  q: z.string().trim().min(1).max(100).optional(),
});

/** Project deletion: delete every asset, or transfer the selected ones and delete the rest. */
export const projectDeleteSchema = z.discriminatedUnion('assets', [
  z.strictObject({ assets: z.literal('delete'), fingerprint: lifecycleFingerprintSchema }),
  z.strictObject({
    assets: z.literal('reassign'),
    fingerprint: lifecycleFingerprintSchema,
    projectId: idSchema,
    transferAssetIds: z
      .array(idSchema)
      .max(10_000)
      .refine((ids) => new Set(ids).size === ids.length),
  }),
]);
export type ProjectDelete = z.infer<typeof projectDeleteSchema>;
export const projectDeletionPreviewSchema = z.strictObject({
  fingerprint: lifecycleFingerprintSchema,
  freeAssets: z.array(lifecycleAssetSchema),
  taskLinkedAssets: z.array(lifecycleAssetSchema),
});
