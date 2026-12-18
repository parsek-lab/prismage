import { z } from 'zod';
import { idSchema, publicUserSchema } from './auth';
import { listSearchSchema } from './properties';
import { itemAccessShape, itemTeamsInputSchema } from './teams';

export const NOTE_BODY_MAX = 20000;

const bodySchema = z.string().trim().min(1).max(NOTE_BODY_MAX);

export const noteSchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  projectName: z.string(),
  taskId: idSchema.nullable(),
  task: z.strictObject({ id: idSchema, title: z.string() }).nullable(),
  body: z.string(),
  ...itemAccessShape,
  canWrite: z.boolean(),
  createdBy: publicUserSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export const notesSchema = z.strictObject({ items: z.array(noteSchema) });
export type Note = z.infer<typeof noteSchema>;

export const projectNoteListQuerySchema = z.strictObject({
  includeChildren: z.enum(['true', 'false']).optional(),
  q: listSearchSchema.optional(),
  author: idSchema.optional(),
  hideTaskItems: z.enum(['true', 'false']).optional(),
});
/** Note facets accept the same scope and task-ownership filter as the list, nothing else. */
export const projectNoteFilterOptionsQuerySchema = z.strictObject({
  includeChildren: z.enum(['true', 'false']).optional(),
  hideTaskItems: z.enum(['true', 'false']).optional(),
});
export const noteFilterOptionsSchema = z.strictObject({ authors: z.array(publicUserSchema) });
export type NoteFilterOptions = z.infer<typeof noteFilterOptionsSchema>;
export const createNoteSchema = z.strictObject({
  body: bodySchema,
  taskId: idSchema.nullable().optional(),
});
export const updateNoteSchema = z
  .strictObject({
    body: bodySchema.optional(),
    teams: itemTeamsInputSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0);
export type CreateNoteInput = z.input<typeof createNoteSchema>;
export type UpdateNoteInput = z.input<typeof updateNoteSchema>;
