import { and, eq, sql } from 'drizzle-orm';
import type { Me } from 'shared';
import { getDb } from '../db/client';
import { assets, projectAssets } from '../db/schema';
import type { Db, Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { itemFilter } from './items';
import { activeUserFilter } from './projects';

export function readableAssetsFilter(actor: Me) {
  return and(
    activeUserFilter(actor),
    eq(assets.status, 'ready'),
    sql`(
    ${assets.uploadedBy} = ${actor.id} or exists (
      select 1 from ${projectAssets} where ${projectAssets.assetId} = ${assets.id}
      and ${itemFilter(actor, 'asset_link', projectAssets)}
    )
  )`,
  );
}
export function canDeleteAsset(actor: Me, asset: { uploadedBy: string }): boolean {
  // The caller must first establish asset read, including for administrators.
  return actor.id === asset.uploadedBy || actor.isAdmin;
}
export async function requireAsset(
  actor: Me,
  id: string,
  action: 'read' | 'delete',
  db: Db | Tx = getDb(),
) {
  const [row] = await db
    .select()
    .from(assets)
    .where(and(eq(assets.id, id), readableAssetsFilter(actor)))
    .limit(1);
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  if (action === 'delete' && !canDeleteAsset(actor, row)) throw new ApiError(403, 'FORBIDDEN');
  return row;
}
export async function requirePendingUpload(actor: Me, id: string, db: Db | Tx = getDb()) {
  const [row] = await db
    .select()
    .from(assets)
    .where(
      and(
        eq(assets.id, id),
        eq(assets.kind, 'file'),
        eq(assets.status, 'pending'),
        eq(assets.uploadedBy, actor.id),
        activeUserFilter(actor),
      ),
    )
    .limit(1);
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  return row;
}
