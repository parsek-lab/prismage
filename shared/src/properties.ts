import { z } from 'zod';
import { idSchema } from './auth';
import { itemAccessShape, itemTeamsInputSchema } from './teams';
import {
  isEncryptedPropertyValue,
  parseEncryptedPropertyValue,
  PROPERTY_VALUE_MAX,
} from './property-encryption';
export { PROPERTY_VALUE_MAX } from './property-encryption';

export const PROPERTY_KEY_MAX = 100;
export const PROPERTY_TAG_MAX = 50;
export const PROPERTY_TAGS_MAX = 20;
export const SUGGESTIONS_MAX = 20;
export const SUGGESTION_QUERY_MAX = 50;

/**
 * Keys and tags are stored trimmed, NFC and lowercased so that filters,
 * suggestions and duplicate detection always compare the same strings.
 */
export function normalizeTerm(value: string): string {
  return value.trim().normalize('NFC').toLowerCase();
}

const keySchema = z.string().transform(normalizeTerm).pipe(z.string().min(1).max(PROPERTY_KEY_MAX));
const valueSchema = z
  .string()
  .min(1)
  .max(PROPERTY_VALUE_MAX)
  .superRefine((value, ctx) => {
    try {
      parseEncryptedPropertyValue(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid or unsupported encrypted property value.' });
    }
  });
export const tagSchema = z
  .string()
  .transform(normalizeTerm)
  .pipe(z.string().min(1).max(PROPERTY_TAG_MAX));
export const tagsSchema = z
  .array(tagSchema)
  .transform((tags) => [...new Set(tags)])
  .pipe(z.array(z.string()).max(PROPERTY_TAGS_MAX));

export const propertySchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  projectName: z.string(),
  key: z.string(),
  value: z.string(),
  tags: z.array(z.string()),
  ...itemAccessShape,
  canWrite: z.boolean(),
  createdBy: idSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Property = z.infer<typeof propertySchema>;
export const propertiesSchema = z.strictObject({ items: z.array(propertySchema) });
export type Properties = z.infer<typeof propertiesSchema>;

export const LIST_SEARCH_MAX = 100;
/** Free-text list search: trimmed, non-empty; matched as a literal substring. */
export const listSearchSchema = z.string().trim().min(1).max(LIST_SEARCH_MAX);

export const propertyListQuerySchema = z.strictObject({
  key: keySchema.optional(),
  tag: tagSchema.optional(),
  q: listSearchSchema.optional(),
  includeChildren: z.enum(['true', 'false']).optional(),
});

/** Query of every project-tab facet endpoint. */
export const filterOptionsQuerySchema = z.strictObject({
  includeChildren: z.enum(['true', 'false']).optional(),
});
export const tagFilterOptionsSchema = z.strictObject({ tags: z.array(z.string()) });
export type TagFilterOptions = z.infer<typeof tagFilterOptionsSchema>;

// Explicit opt-in also makes encrypted writes fail validation on older, strict servers.
const encryptionMatches = (input: { value?: string; encrypted?: true }) =>
  (input.encrypted === true) ===
  (input.value !== undefined && isEncryptedPropertyValue(input.value));
export const createPropertySchema = z
  .strictObject({
    key: keySchema,
    value: valueSchema,
    encrypted: z.literal(true).optional(),
    tags: tagsSchema.optional(),
  })
  .refine(encryptionMatches, {
    message: 'Encrypted values require encrypted: true and a valid envelope.',
  });
export const updatePropertySchema = z
  .strictObject({
    key: keySchema.optional(),
    value: valueSchema.optional(),
    encrypted: z.literal(true).optional(),
    tags: tagsSchema.optional(),
    teams: itemTeamsInputSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0)
  .refine(encryptionMatches, {
    message: 'Encrypted values require encrypted: true and a valid envelope.',
  });
export type CreatePropertyInput = z.input<typeof createPropertySchema>;
export type UpdatePropertyInput = z.input<typeof updatePropertySchema>;

export const suggestionQuerySchema = z.strictObject({
  q: z.string().trim().max(SUGGESTION_QUERY_MAX).optional(),
});
/** Without a project the vocabulary spans every readable project (CLI, cross-project views). */
export const tagSuggestionQuerySchema = suggestionQuerySchema.extend({
  projectId: idSchema.optional(),
  includeChildren: z.enum(['true', 'false']).optional(),
});
export const suggestionsSchema = z.strictObject({ items: z.array(z.string()) });
export type Suggestions = z.infer<typeof suggestionsSchema>;
