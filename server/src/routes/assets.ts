import type { Hono } from 'hono';
import { handleUpload } from '@vercel/blob/client';
import {
  assetCompleteSchema,
  assetListQuerySchema,
  assetRenameSchema,
  assetPathnameInputSchema,
  assetTokenEventSchema,
  assetUploadPayloadSchema,
  createProjectAssetSchema,
  moveItemSchema,
  projectAssetFilterOptionsQuerySchema,
  projectAssetListQuerySchema,
  storedFilename,
  updateProjectAssetSchema,
} from 'shared';
import { requireAsset } from '../authz';
import { ApiError } from '../lib/errors';
import { blobToken, baseContentType, contentDisposition, fileStore, isSvg } from '../lib/files';
import { requireSession, type AppEnv } from '../lib/session';
import { body, query, routeId, validate } from '../lib/validation';
import {
  assetDetail,
  completeUpload,
  createAssetPathname,
  createProjectAsset,
  deleteAsset,
  detachAssetLink,
  listAssets,
  listProjectAssetFilterOptions,
  listProjectAssets,
  moveProjectAsset,
  registerPendingUpload,
  renameAsset,
  updateProjectAsset,
  useLinkAsCover,
} from '../services/assets';

/**
 * List thumbnails re-request the same inline image on every render; a short private cache keeps
 * that local to the authorized browser. The asset id never changes its bytes, so 60 s is safe,
 * and anything else (attachments, SVG, PDF, video) stays uncached.
 */
function downloadCacheControl(contentType: string): string {
  return baseContentType(contentType).startsWith('image/') && !isSvg(contentType)
    ? 'private, max-age=60'
    : 'private, no-store';
}

export function registerAssetRoutes(app: Hono<AppEnv>) {
  app.use('/api/assets/*', requireSession);
  app.use('/api/project-assets/*', requireSession);
  app.get('/api/projects/:id/assets', async (c) => {
    const filter = query(c, projectAssetListQuerySchema);
    return c.json(
      await listProjectAssets(
        c.get('user'),
        routeId(c),
        filter.tag,
        filter.includeChildren === 'true',
        {
          ...(filter.q === undefined ? {} : { q: filter.q }),
          ...(filter.kind === undefined ? {} : { kind: filter.kind }),
          hideTaskItems: filter.hideTaskItems === 'true',
        },
      ),
    );
  });
  app.get('/api/projects/:id/assets/filter-options', async (c) => {
    const { includeChildren, hideTaskItems } = query(c, projectAssetFilterOptionsQuerySchema);
    return c.json(
      await listProjectAssetFilterOptions(
        c.get('user'),
        routeId(c),
        includeChildren === 'true',
        hideTaskItems === 'true',
      ),
    );
  });
  app.post('/api/projects/:id/assets', async (c) =>
    c.json(
      await createProjectAsset(c.get('user'), routeId(c), await body(c, createProjectAssetSchema)),
      201,
    ),
  );
  app.post('/api/projects/:id/assets/pathname', async (c) => {
    const input = await body(c, assetPathnameInputSchema);
    return c.json(await createAssetPathname(c.get('user'), routeId(c), input.name));
  });
  app.get('/api/assets', async (c) =>
    c.json(await listAssets(c.get('user'), query(c, assetListQuerySchema).q)),
  );
  app.post('/api/assets/upload-token', async (c) => {
    // Reject callback/non-token events before invoking the SDK; this is never a callback route.
    const event = await body(c, assetTokenEventSchema);
    const token = blobToken();
    return c.json(
      await handleUpload({
        request: c.req.raw,
        body: event,
        token,
        onBeforeGenerateToken: async (pathname, clientPayload) => {
          let payload: unknown;
          try {
            payload = JSON.parse(clientPayload ?? 'null');
          } catch {
            throw new ApiError(400, 'VALIDATION_ERROR');
          }
          return registerPendingUpload(
            c.get('user'),
            pathname,
            validate(assetUploadPayloadSchema, payload),
          );
        },
      }),
    );
  });
  app.get('/api/assets/:id', async (c) => c.json(await assetDetail(c.get('user'), routeId(c))));
  app.patch('/api/assets/:id', async (c) => {
    const input = await body(c, assetRenameSchema);
    return c.json(await renameAsset(c.get('user'), routeId(c), input.name));
  });
  app.post('/api/assets/:id/complete', async (c) => {
    const input = await body(c, assetCompleteSchema);
    return c.json(await completeUpload(c.get('user'), routeId(c), input.projectId, input.taskId));
  });
  app.patch('/api/project-assets/:id', async (c) =>
    c.json(
      await updateProjectAsset(c.get('user'), routeId(c), await body(c, updateProjectAssetSchema)),
    ),
  );
  app.post('/api/project-assets/:id/use-as-cover', async (c) =>
    c.json(await useLinkAsCover(c.get('user'), routeId(c))),
  );
  app.post('/api/project-assets/:id/move', async (c) =>
    c.json(
      await moveProjectAsset(c.get('user'), routeId(c), (await body(c, moveItemSchema)).projectId),
    ),
  );
  // Removing a task link detaches it; nothing is deleted.
  app.delete('/api/project-assets/:id', async (c) => {
    await detachAssetLink(c.get('user'), routeId(c));
    return c.body(null, 204);
  });
  app.delete('/api/assets/:id', async (c) => {
    await deleteAsset(c.get('user'), routeId(c));
    return c.body(null, 204);
  });
  app.get('/api/assets/:id/download', async (c) => {
    // Authorization always precedes every store operation, including metadata lookup.
    const asset = await requireAsset(c.get('user'), routeId(c), 'read');
    if (asset.kind === 'link') return c.redirect(asset.url!, 302);
    if (!asset.blobPathname || asset.sizeBytes === null || !asset.contentType)
      throw new Error('Ready file metadata is missing');
    if (asset.sizeBytes > 4 * 1024 * 1024) {
      c.header('Cache-Control', 'no-store');
      return c.redirect(await fileStore.signGet(asset.blobPathname, 300), 302);
    }
    const stream = await fileStore.get(asset.blobPathname, { access: 'private' });
    if (!stream) throw new ApiError(404, 'NOT_FOUND');
    return new Response(stream, {
      headers: {
        'Content-Type': asset.contentType,
        'X-Content-Type-Options': 'nosniff',
        // The stored file name never changes, whatever the display name says.
        'Content-Disposition': contentDisposition(
          storedFilename(asset.blobPathname),
          asset.contentType,
        ),
        'Cache-Control': downloadCacheControl(asset.contentType),
        // SVG renders through <img>; if opened directly, scripts and external loads stay inert.
        ...(isSvg(asset.contentType)
          ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" }
          : {}),
      },
    });
  });
}
