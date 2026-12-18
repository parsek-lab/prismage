import { z } from 'zod';
import { AUDIT_ACTIONS, STORED_AUDIT_ACTIONS, idSchema } from './auth';

/** Result order for equal match quality. */
export const SEARCH_TYPES = ['project', 'property', 'note', 'task', 'asset'] as const;
export const SEARCH_MAX_RESULTS = 50;

export const searchQuerySchema = z.strictObject({ q: z.string().trim().min(2).max(100) });
export const searchResultSchema = z.strictObject({
  type: z.enum(SEARCH_TYPES),
  id: idSchema,
  projectId: idSchema.nullable(),
  title: z.string().max(200),
  snippet: z.string().max(160),
});
export const searchResponseSchema = z.strictObject({ items: z.array(searchResultSchema) });
export type SearchResult = z.infer<typeof searchResultSchema>;

export const AUDIT_MAX_ROWS = 200;
export const auditQuerySchema = z.strictObject({
  actorId: idSchema.optional(),
  action: z.enum(AUDIT_ACTIONS).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
export const auditEventSchema = z.strictObject({
  id: idSchema,
  actorId: idSchema.nullable(),
  action: z.enum(STORED_AUDIT_ACTIONS),
  resourceType: z.string(),
  resourceId: idSchema.nullable(),
  // Ids and field names only; see the audit() contract.
  meta: z.record(z.string(), z.unknown()),
  createdAt: z.iso.datetime(),
});
export const auditResponseSchema = z.strictObject({ items: z.array(auditEventSchema) });
export type AuditEventRow = z.infer<typeof auditEventSchema>;
