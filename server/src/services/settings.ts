import { eq } from 'drizzle-orm';
import { uploadSettingsSchema, type Me, type UploadSettings } from 'shared';
import { requireAdmin } from '../authz/users';
import { getDb } from '../db/client';
import { settings } from '../db/schema';
import { audit, type Db, type Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { baseContentType } from '../lib/files';

export async function uploadSettings(db: Db | Tx = getDb()): Promise<UploadSettings> {
  const [row] = await db.select().from(settings).where(eq(settings.key, 'upload'));
  if (!row) throw new Error('Upload settings are not seeded');
  return uploadSettingsSchema.parse(row.value);
}
export async function updateUploadSettings(actor: Me, input: UploadSettings) {
  requireAdmin(actor);
  return getDb().transaction(async (tx) => {
    await tx.update(settings).set({ value: input }).where(eq(settings.key, 'upload'));
    await audit(tx, {
      actorId: actor.id,
      action: 'settings.update',
      resourceType: 'settings',
      resourceId: null,
      meta: { fields: Object.keys(input) },
    });
    return uploadSettings(tx);
  });
}
export function checkUpload(
  settings: UploadSettings,
  metadata: { contentType: string; size: number },
) {
  const type = baseContentType(metadata.contentType);
  if (!settings.allowedTypes.some((allowed) => allowed === type))
    throw new ApiError(400, 'VALIDATION_ERROR');
  if (
    !Number.isSafeInteger(metadata.size) ||
    metadata.size < 0 ||
    metadata.size > settings.maxBytes
  )
    throw new ApiError(400, 'VALIDATION_ERROR');
}
