import { z } from 'zod';
import { AUDIT_ACTIONS } from 'shared';
import { getDb } from '../db/client';
import { auditLog } from '../db/schema';

export type Db = ReturnType<typeof getDb>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const eventSchema = z.strictObject({
  actorId: z.uuid().nullable(),
  action: z.enum(AUDIT_ACTIONS),
  resourceType: z.string(),
  resourceId: z.uuid().nullable(),
  meta: z.strictObject({
    ids: z.array(z.uuid()).optional(),
    fields: z.array(z.string().regex(/^[a-z][a-zA-Z0-9_]*$/)).optional(),
    tokenId: z.uuid().optional(),
    scope: z.enum(['read', 'write']).optional(),
    expiresAt: z.iso.datetime().optional(),
  }),
});
export type AuditEvent = z.infer<typeof eventSchema>;

export async function audit(tx: Tx, event: AuditEvent): Promise<void> {
  await tx.insert(auditLog).values(eventSchema.parse(event));
}
