import { randomUUID } from 'node:crypto';
import { asc } from 'drizzle-orm';
import { getDb } from '../db/client';
import { assets, auditLog, itemTeams, projectAssets, projects, tasks } from '../db/schema';

/** The opt-in header of the asset ownership contract. */
export const CONTRACT = { 'X-Prismage-Asset-Contract': '1' };

export async function insertProject(name = `Project ${randomUUID()}`) {
  const [row] = await getDb().insert(projects).values({ name }).returning();
  return row!;
}
export async function insertTask(
  projectId: string,
  createdBy: string,
  fields: Partial<typeof tasks.$inferInsert> = {},
) {
  const [row] = await getDb()
    .insert(tasks)
    .values({ projectId, title: `Task ${randomUUID()}`, createdBy, ...fields })
    .returning();
  return row!;
}
/** A ready link asset by default; `projectId` records the owner (null is the legacy state). */
export async function insertAsset(
  uploadedBy: string,
  fields: Partial<typeof assets.$inferInsert> = {},
) {
  const id = fields.id ?? randomUUID();
  const file = fields.kind === 'file';
  const [row] = await getDb()
    .insert(assets)
    .values({
      id,
      kind: 'link',
      status: 'ready',
      name: `Asset ${id}`,
      uploadedBy,
      ...(file
        ? { blobPathname: `assets/${id}/${id}.pdf`, contentType: 'application/pdf', sizeBytes: 10 }
        : { url: 'https://example.com/doc' }),
      ...fields,
    })
    .returning();
  return row!;
}
export async function insertLink(
  fields: Partial<typeof projectAssets.$inferInsert> & { assetId: string; createdBy: string },
) {
  const [row] = await getDb().insert(projectAssets).values(fields).returning();
  return row!;
}

/** Every row an asset operation may touch, so a refusal can prove it wrote nothing. */
export async function snapshot() {
  const db = getDb();
  const tables = {
    assets: await db.select().from(assets).orderBy(asc(assets.id)),
    links: await db.select().from(projectAssets).orderBy(asc(projectAssets.id)),
    teams: await db
      .select()
      .from(itemTeams)
      .orderBy(asc(itemTeams.resourceId), asc(itemTeams.teamId)),
    tasks: await db.select().from(tasks).orderBy(asc(tasks.id)),
    projects: await db.select().from(projects).orderBy(asc(projects.id)),
    audit: (await db.select({ id: auditLog.id }).from(auditLog)).length,
  };
  return JSON.stringify(tables);
}
