import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Me } from 'shared';
import { assets, projectAssets, tasks } from '../db/schema';
import type { Db, Tx } from '../lib/audit';
import { itemAccessFilter } from './items';
import { activeUserFilter } from './projects';

// Asset-wide predicates read every association, hidden ones included, and return only booleans.
const link = alias(projectAssets, 'l');
/** `from` clause of the alias: a bare alias in a template renders only its name. */
const linkTable = sql`${projectAssets} as "l"`;

/**
 * W(u, A): the actor is active and has write on every association of the asset, and there is one.
 * Uploader and admin status, and project write alone, grant nothing. A zero-association asset is not writable.
 */
export function assetWriteFilter(actor: Me, assetId: AnyPgColumn): SQL {
  return sql`(${activeUserFilter(actor)}
    and exists (select 1 from ${linkTable} where ${link.assetId} = ${assetId})
    and not exists (select 1 from ${linkTable} where ${link.assetId} = ${assetId}
      and not ${itemAccessFilter(actor.id, 'asset_link', link, 'write')}))`;
}

/** ARCH(A): some association belongs to an archived task. */
export function archivedAssociationFilter(assetId: AnyPgColumn): SQL {
  return sql`exists (select 1 from ${linkTable} inner join ${tasks} on ${tasks.id} = ${link.taskId}
    where ${link.assetId} = ${assetId} and ${tasks.status} = 'archived')`;
}

/** Assets of `assetIds` the actor may rename: ready, W, and no archived association. */
export async function renamableAssetIds(
  actor: Me,
  assetIds: string[],
  db: Db | Tx,
): Promise<Set<string>> {
  if (!assetIds.length) return new Set();
  const rows = await db
    .select({ id: assets.id })
    .from(assets)
    .where(
      and(
        inArray(assets.id, assetIds),
        eq(assets.status, 'ready'),
        assetWriteFilter(actor, assets.id),
        sql`not ${archivedAssociationFilter(assets.id)}`,
      ),
    );
  return new Set(rows.map((row) => row.id));
}

export async function canWriteAsset(actor: Me, assetId: string, db: Db | Tx): Promise<boolean> {
  const [row] = await db
    .select({ id: assets.id })
    .from(assets)
    .where(
      and(eq(assets.id, assetId), eq(assets.status, 'ready'), assetWriteFilter(actor, assets.id)),
    );
  return row !== undefined;
}

export async function hasArchivedAssociation(assetId: string, db: Db | Tx): Promise<boolean> {
  const [row] = await db
    .select({ id: assets.id })
    .from(assets)
    .where(and(eq(assets.id, assetId), archivedAssociationFilter(assets.id)));
  return row !== undefined;
}

/** TL(A) for each asset: some association, visible or not, belongs to a task. */
export async function taskLinkedAssetIds(assetIds: string[], db: Db | Tx): Promise<Set<string>> {
  if (!assetIds.length) return new Set();
  const rows = await db
    .selectDistinct({ id: projectAssets.assetId })
    .from(projectAssets)
    .where(and(inArray(projectAssets.assetId, assetIds), sql`${projectAssets.taskId} is not null`));
  return new Set(rows.map((row) => row.id));
}

/** OTHER(A, L) for each link id: the asset has another association. */
export async function otherAssociationLinkIds(
  linkIds: string[],
  db: Db | Tx,
): Promise<Set<string>> {
  if (!linkIds.length) return new Set();
  const rows = await db
    .select({ id: projectAssets.id })
    .from(projectAssets)
    .where(
      and(
        inArray(projectAssets.id, linkIds),
        sql`exists (select 1 from ${linkTable} where ${link.assetId} = ${projectAssets.assetId}
          and ${link.id} <> ${projectAssets.id})`,
      ),
    );
  return new Set(rows.map((row) => row.id));
}
