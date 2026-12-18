import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { AUDIT_MAX_ROWS, type AuditEventRow } from 'shared';
import { getDb } from '../db/client';
import { auditLog } from '../db/schema';

type AuditQuery = {
  actorId?: string;
  action?: AuditEventRow['action'];
  from?: string;
  to?: string;
};

/** Rows exactly as stored; the caller must already be an admin. */
export async function listAudit(query: AuditQuery): Promise<AuditEventRow[]> {
  const rows = await getDb()
    .select()
    .from(auditLog)
    .where(
      and(
        query.actorId ? eq(auditLog.actorId, query.actorId) : undefined,
        query.action ? eq(auditLog.action, query.action) : undefined,
        query.from ? gte(auditLog.createdAt, new Date(query.from)) : undefined,
        query.to ? lte(auditLog.createdAt, new Date(query.to)) : undefined,
      ),
    )
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(AUDIT_MAX_ROWS);
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}
