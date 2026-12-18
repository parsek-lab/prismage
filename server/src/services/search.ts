import { and, ilike, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import {
  PROPERTY_ENCRYPTION_PREFIX,
  SEARCH_MAX_RESULTS,
  SEARCH_TYPES,
  type Me,
  type SearchResult,
} from 'shared';
import { itemFilter, readableAssetsFilter, visibleProjectsFilter } from '../authz';
import { getDb } from '../db/client';
import { assets, notes, projectAssets, projects, properties, tasks } from '../db/schema';
import { likePattern } from '../lib/validation';

type Hit = SearchResult & { rank: number };
type Row = {
  id: string;
  projectId: string | null;
  title: string;
  text: string | null;
  rank: number;
};

function plain(text: string, markdown: boolean): string {
  const stripped = markdown
    ? text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_~#>|]/g, '')
    : text;
  return stripped.replace(/\s+/g, ' ').trim();
}

/** Window of up to 160 plain-text characters around the first match. */
function snippet(text: string | null, q: string, markdown: boolean): string {
  const clean = plain(text ?? '', markdown);
  const at = clean.toLowerCase().indexOf(q.toLowerCase());
  const start = at > 40 ? at - 40 : 0;
  return clean.slice(start, start + 160);
}

export async function search(user: Me, q: string): Promise<SearchResult[]> {
  const db = getDb();
  const contains = likePattern(q);
  // `%esc%` -> `esc%`: same escaping, anchored at the start.
  const prefix = contains.slice(1);
  const rankOf = (...cols: SQLWrapper[]): SQL =>
    sql<number>`least(${sql.join(
      cols.map(
        (col) =>
          sql`(case when lower(${col}) = lower(${q}) then 0 when ${col} ilike ${prefix} then 1 else 2 end)`,
      ),
      sql`, `,
    )})`;
  const link = sql`(select coalesce(${projectAssets.projectId}, (select ${tasks.projectId} from ${tasks} where ${tasks.id} = ${projectAssets.taskId})) from ${projectAssets}
    where ${projectAssets.assetId} = ${assets.id} and ${itemFilter(user, 'asset_link', projectAssets)}
    order by ${projectAssets.createdAt}, ${projectAssets.id} limit 1)`;
  // Each source applies its authz filter first; the cap per source is safe because
  // within one type the SQL order equals the final order.
  const source = async (
    from: PgTable,
    columns: {
      id: SQLWrapper;
      projectId: SQLWrapper;
      title: SQLWrapper;
      text: SQLWrapper;
      rank: SQLWrapper[];
    },
    where: SQL | undefined,
  ): Promise<Row[]> => {
    const title = sql`left(${columns.title}, 200)`;
    const rank = rankOf(...columns.rank);
    return db
      .select({
        id: sql<string>`${columns.id}`,
        projectId: sql<string | null>`${columns.projectId}`,
        title: sql<string>`${title}`,
        text: sql<string | null>`${columns.text}`,
        rank: sql<number>`${rank}`,
      })
      .from(from)
      .where(where)
      .orderBy(rank, sql`${title} collate "C"`, sql`${columns.id}`)
      .limit(SEARCH_MAX_RESULTS);
  };
  // Search plaintext values only; encrypted properties remain discoverable by key or UUID.
  const propertyText = sql`case when left(${properties.value}, ${PROPERTY_ENCRYPTION_PREFIX.length}) = ${PROPERTY_ENCRYPTION_PREFIX} then null else ${properties.value} end`;
  const rows: Record<(typeof SEARCH_TYPES)[number], Promise<Row[]>> = {
    project: source(
      projects,
      {
        id: projects.id,
        projectId: projects.id,
        title: projects.name,
        text: projects.description,
        rank: [projects.name],
      },
      and(
        visibleProjectsFilter(user),
        or(
          ilike(projects.name, contains),
          ilike(projects.description, contains),
          ilike(sql`${projects.id}::text`, contains),
        ),
      ),
    ),
    property: source(
      properties,
      {
        id: properties.id,
        projectId: properties.projectId,
        title: properties.key,
        text: propertyText,
        rank: [properties.key, propertyText],
      },
      and(
        itemFilter(user, 'property', properties),
        or(
          ilike(properties.key, contains),
          ilike(propertyText, contains),
          ilike(sql`${properties.id}::text`, contains),
        ),
      ),
    ),
    note: source(
      notes,
      {
        id: notes.id,
        projectId: sql`coalesce(${notes.projectId}, (select ${tasks.projectId} from ${tasks} where ${tasks.id} = ${notes.taskId}))`,
        title: sql`split_part(${notes.body}, chr(10), 1)`,
        text: notes.body,
        rank: [notes.body],
      },
      and(
        itemFilter(user, 'note', notes),
        or(ilike(notes.body, contains), ilike(sql`${notes.id}::text`, contains)),
      ),
    ),
    task: source(
      tasks,
      {
        id: tasks.id,
        projectId: tasks.projectId,
        title: tasks.title,
        text: tasks.description,
        rank: [tasks.title],
      },
      and(
        itemFilter(user, 'task', tasks),
        or(ilike(tasks.title, contains), ilike(sql`${tasks.id}::text`, contains)),
      ),
    ),
    // Spec: a readable link is required, so uploader-only access is not enough.
    asset: source(
      assets,
      {
        id: assets.id,
        projectId: link,
        title: assets.name,
        text: assets.contentType,
        rank: [assets.name],
      },
      and(
        readableAssetsFilter(user),
        sql`${link} is not null`,
        or(ilike(assets.name, contains), ilike(sql`${assets.id}::text`, contains)),
      ),
    ),
  };
  const hits: Hit[] = [];
  const results = await Promise.all(SEARCH_TYPES.map((type) => rows[type]));
  SEARCH_TYPES.forEach((type, i) => {
    for (const row of results[i] ?? [])
      hits.push({
        type,
        id: row.id,
        projectId: row.projectId,
        title: type === 'note' ? plain(row.title, true) : row.title,
        snippet: snippet(row.text, q, type !== 'property' && type !== 'asset'),
        rank: row.rank,
      });
  });
  return hits
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        SEARCH_TYPES.indexOf(a.type) - SEARCH_TYPES.indexOf(b.type) ||
        (a.title < b.title ? -1 : a.title > b.title ? 1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .slice(0, SEARCH_MAX_RESULTS)
    .map(({ type, id, projectId, title, snippet }) => ({ type, id, projectId, title, snippet }));
}
