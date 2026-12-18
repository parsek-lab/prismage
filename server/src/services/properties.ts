import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { and, asc, eq, ilike, or, sql } from 'drizzle-orm';
import {
  normalizeTerm,
  isEncryptedPropertyValue,
  parseEncryptedPropertyValue,
  PROPERTY_ENCRYPTION_PREFIX,
  propertySchema,
  SUGGESTIONS_MAX,
  tagFilterOptionsSchema,
  type ItemTeamsInput,
  type Me,
  type MoveProperty,
} from 'shared';
import {
  deleteItemTeamsFor,
  itemFilter,
  projectScopeFilter,
  requireItem,
  requireMove,
  requireProject,
  writableItemIds,
} from '../authz';
import { getDb, one } from '../db/client';
import { assets, projectAssets, properties, tasks } from '../db/schema';
import { audit, type Db, type Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { likePattern } from '../lib/validation';
import { projectNames } from './projects';
import { itemTeamGrants, replaceItemTeams } from './teams';

type PropertyRow = typeof properties.$inferSelect;

async function assemble(actor: Me, rows: PropertyRow[], db: Db | Tx) {
  const names = await projectNames(
    rows.map((row) => row.projectId),
    db,
  );
  const ids = rows.map((row) => row.id);
  const grants = await itemTeamGrants('property', ids, db);
  const writable = await writableItemIds(actor, 'property', ids, db);
  return rows.map((row) =>
    propertySchema.parse({
      id: row.id,
      projectId: row.projectId,
      projectName: names.get(row.projectId),
      key: row.key,
      value: row.value,
      tags: row.tags,
      teamOverride: row.teamOverride,
      teams: grants.get(row.id) ?? [],
      canWrite: writable.has(row.id),
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  );
}

async function propertyDto(actor: Me, row: PropertyRow, db: Db | Tx) {
  const property = one(await assemble(actor, [row], db));
  return property;
}

/** Escaped prefix pattern for suggestion lookups. */
function prefixPattern(value: string): string {
  return `${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

export async function listProperties(
  actor: Me,
  projectId: string,
  filter: { key?: string; tag?: string; q?: string; includeChildren?: boolean },
) {
  await requireProject(actor, projectId, 'read');
  const db = getDb();
  // shortcut: no pagination, add it if any list nears 200
  const rows = await db
    .select()
    .from(properties)
    .where(
      and(
        projectScopeFilter(properties.projectId, projectId, filter.includeChildren ?? false),
        itemFilter(actor, 'property', properties),
        filter.key === undefined ? undefined : eq(properties.key, filter.key),
        filter.tag === undefined ? undefined : sql`${filter.tag} = any(${properties.tags})`,
        filter.q === undefined
          ? undefined
          : or(
              ilike(properties.key, likePattern(filter.q)),
              and(
                sql`left(${properties.value}, ${PROPERTY_ENCRYPTION_PREFIX.length}) <> ${PROPERTY_ENCRYPTION_PREFIX}`,
                ilike(properties.value, likePattern(filter.q)),
              ),
              // The id is matched too, so a pasted id finds a property by id alone.
              ilike(sql`${properties.id}::text`, likePattern(filter.q)),
            ),
      ),
    )
    .orderBy(asc(properties.key), asc(properties.createdAt))
    .limit(200);
  return { items: await assemble(actor, rows, db) };
}

/** Facets ignore the list filters and the list cap; same scope and item authorization. */
export async function listPropertyFilterOptions(
  actor: Me,
  projectId: string,
  includeChildren = false,
) {
  await requireProject(actor, projectId, 'read');
  const db = getDb();
  // shortcut: facets are uncapped, add a cap if a project nears thousands of tags/authors
  const rows = await db
    .selectDistinct({ tag: sql<string>`tag` })
    .from(
      sql`(select unnest(${properties.tags}) as tag from ${properties}
        where ${projectScopeFilter(properties.projectId, projectId, includeChildren)}
        and ${itemFilter(actor, 'property', properties)}) as tags`,
    )
    .orderBy(sql`tag`);
  return tagFilterOptionsSchema.parse({ tags: rows.map((row) => row.tag) });
}

export async function getProperty(actor: Me, id: string) {
  const db = getDb();
  const [row] = await db
    .select()
    .from(properties)
    .where(and(eq(properties.id, id), itemFilter(actor, 'property', properties)));
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  return propertyDto(actor, row, db);
}

export async function createProperty(
  actor: Me,
  projectId: string,
  input: {
    key: string;
    value: string;
    tags?: string[];
  },
) {
  await requireProject(actor, projectId, 'write');
  // Encrypted clients choose the UUID so AES-GCM can bind the value to its row before upload.
  const envelope = parseEncryptedPropertyValue(input.value);
  const [row] = await getDb()
    .insert(properties)
    .values({
      ...(envelope ? { id: envelope.propertyId } : {}),
      projectId,
      key: input.key,
      value: input.value,
      tags: input.tags ?? [],
      createdBy: actor.id,
    })
    .onConflictDoNothing({ target: properties.id })
    .returning();
  if (!row) throw new ApiError(409, 'CONFLICT');
  return propertyDto(actor, row, getDb());
}

export async function updateProperty(
  actor: Me,
  id: string,
  input: {
    key?: string;
    value?: string;
    tags?: string[];
    teams?: ItemTeamsInput;
  },
) {
  return getDb().transaction(async (tx) => {
    const current = await lockVisible(tx, actor, id);
    await requireItem(actor, 'property', id, 'write', tx);
    if (input.value !== undefined) {
      const envelope = parseEncryptedPropertyValue(input.value);
      if (envelope && envelope.propertyId !== current.id)
        throw new ApiError(400, 'VALIDATION_ERROR');
      if (isEncryptedPropertyValue(current.value) && !envelope)
        throw new ApiError(409, 'ENCRYPTED_VALUE_REQUIRED');
    }
    const updated = one(
      await tx
        .update(properties)
        .set({
          ...(input.key === undefined ? {} : { key: input.key }),
          ...(input.value === undefined ? {} : { value: input.value }),
          ...(input.tags === undefined ? {} : { tags: input.tags }),
          ...(input.teams === undefined ? {} : { teamOverride: input.teams !== null }),
          updatedAt: new Date(),
        })
        .where(eq(properties.id, id))
        .returning(),
    );
    if (input.teams !== undefined)
      await replaceItemTeams(tx, actor, 'property', id, updated.projectId, input.teams);
    return propertyDto(actor, updated, tx);
  });
}

export async function moveProperty(
  actor: Me,
  id: string,
  { projectId, allowDuplicateKey }: MoveProperty,
) {
  return getDb().transaction(async (tx) => {
    const current = await lockVisible(tx, actor, id);
    await requireItem(actor, 'property', id, 'write', tx);
    await requireMove(actor, current.projectId, projectId, tx);
    if (!allowDuplicateKey) {
      const [taken] = await tx
        .select({ id: properties.id })
        .from(properties)
        .where(and(eq(properties.projectId, projectId), eq(properties.key, current.key)))
        .limit(1);
      if (taken) throw new ApiError(409, 'CONFLICT');
    }
    await deleteItemTeamsFor(tx, 'property', [id]);
    const row = one(
      await tx
        .update(properties)
        .set({ projectId, teamOverride: false, updatedAt: new Date() })
        .where(eq(properties.id, id))
        .returning(),
    );
    await audit(tx, {
      actorId: actor.id,
      action: 'property.move',
      resourceType: 'property',
      resourceId: id,
      meta: { ids: [current.projectId, projectId] },
    });
    return propertyDto(actor, row, tx);
  });
}

export async function deleteProperty(actor: Me, id: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    await lockVisible(tx, actor, id);
    await requireItem(actor, 'property', id, 'write', tx);
    await deleteItemTeamsFor(tx, 'property', [id]);
    await tx.delete(properties).where(eq(properties.id, id));
  });
}

/** Unreadable items answer 404 before any action is considered. */
async function lockVisible(tx: Tx, actor: Me, id: string): Promise<PropertyRow> {
  const [row] = await tx
    .select()
    .from(properties)
    .where(and(eq(properties.id, id), itemFilter(actor, 'property', properties)))
    .for('update');
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  return row;
}

/** Suggestions only use properties the caller can read. */
export async function suggestKeys(actor: Me, q?: string) {
  const term = q === undefined ? '' : normalizeTerm(q);
  // shortcut: no pagination, add it if any list nears 200
  const rows = await getDb()
    .selectDistinct({ value: properties.key })
    .from(properties)
    .where(
      and(
        itemFilter(actor, 'property', properties),
        term ? ilike(properties.key, prefixPattern(term)) : undefined,
      ),
    )
    .orderBy(asc(properties.key))
    .limit(SUGGESTIONS_MAX);
  return { items: rows.map((row) => row.value) };
}

/**
 * With a project, only tags of items in that project (and its children when asked) count:
 * its properties, its tasks, and its ready asset links, including links owned by those tasks.
 */
export async function suggestTags(
  actor: Me,
  q?: string,
  projectId?: string,
  includeChildren = false,
) {
  const term = q === undefined ? '' : normalizeTerm(q);
  if (projectId) await requireProject(actor, projectId, 'read');
  const scope = (column: AnyPgColumn) =>
    projectId ? projectScopeFilter(column, projectId, includeChildren) : sql`true`;
  const taskScope = projectId
    ? sql`${projectAssets.taskId} in (select ${tasks.id} from ${tasks} where ${scope(tasks.projectId)})`
    : sql`true`;
  // Authorize each source before unnesting; deduplication, prefix and cap apply to the union.
  const rows = await getDb()
    .selectDistinct({ value: sql<string>`tag` })
    .from(
      sql`(select unnest(${properties.tags}) as tag from ${properties}
        where ${scope(properties.projectId)} and ${itemFilter(actor, 'property', properties)}
        union
        select unnest(${tasks.tags}) as tag from ${tasks}
        where ${scope(tasks.projectId)} and ${itemFilter(actor, 'task', tasks)}
        union
        select unnest(${projectAssets.tags}) as tag from ${projectAssets}
        inner join ${assets} on ${assets.id} = ${projectAssets.assetId}
        where ${assets.status} = 'ready' and ${itemFilter(actor, 'asset_link', projectAssets)}
        and (${scope(projectAssets.projectId)} or ${taskScope})
      ) as tags`,
    )
    .where(term ? sql`tag ilike ${prefixPattern(term)}` : undefined)
    .orderBy(sql`tag`)
    .limit(SUGGESTIONS_MAX);
  return { items: rows.map((row) => row.value) };
}
