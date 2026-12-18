# 06 — Assets (Vercel Blob private store + external links)

Parallel-safe after task 04. Owns: `server/src/{routes,services}/{assets,settings}*`, `server/src/db/schema/{assets,settings}.ts`, `server/src/lib/files.ts`, `shared/src/{assets,settings}.ts`, `web/src/features/{assets,settings}/`, locales `assets.json`, `settings.json`; one line per seam plus the admin nav entry.

## Prerequisites from the maintainer (report if missing; never fake)

A private Vercel Blob store for development and its `BLOB_READ_WRITE_TOKEN` in `.env.local`. First step of the task: check in the pinned SDK whether `handleUpload` sends or requires a completion callback when `onUploadCompleted` is not configured, and report it. If it does, stop and report: no unauthenticated callback route is allowed.

## Data model

- `assets`: `id`, `kind` enum(`file`,`link`), `status` enum(`pending`,`ready`) (links are created `ready`), `name` (1..255), `blob_pathname` nullable unique, `url` nullable (≤ 2048, `http`/`https` only), `content_type` nullable, `size_bytes` bigint nullable, `uploaded_by` (restrict), `created_at`. Check: `file` ⇒ `blob_pathname` set and `url` null; `link` ⇒ `url` set and `blob_pathname` null.
- `project_assets`: `id` uuid PK, `project_id` (cascade), `asset_id` (cascade), unique (`project_id`,`asset_id`), `visibility` enum(`team`,`private`) default `team`, `created_by` (restrict), `created_at`. Shares on a link use `resource_type = 'asset_link'`, `resource_id = project_assets.id`.
- `settings` (`key` text PK, `value` jsonb): `upload` = `{ maxBytes: 104857600, allowedTypes: ['application/pdf','image/png','image/jpeg','image/gif','image/webp','image/svg+xml','text/markdown','application/zip','video/mp4'] }`, seeded. `maxBytes` integer 1..5368709120; `allowedTypes` ⊆ a fixed allowlist in `shared`.
- Pathnames: `assets/<server-generated uuid>/<sanitized name>` (strip path separators, control chars, CR/LF; max 200 chars).
- For files, `assets.id` is the uuid embedded in the pathname (decided 2026-11-06): step 3 inserts the row with that id, and the browser derives the id from the pathname to call `/complete`. Links get `gen_random_uuid()`.

## Access (task 04 item rules applied to the `project_assets` row)

- Asset read = uploader, or ≥ 1 readable link row. `pending` assets are visible only to the uploader's own completion call.
- Link an existing asset to a project = project `write` + asset read.
- Unlink, visibility and shares of a link = task 04 item rules on that link row. Unlinking never deletes the asset; an asset with zero links stays readable by its uploader only.
- Delete asset = asset read **and** (uploader or admin).
- `FileStore` interface in `server/src/lib/files.ts`: `head`, `get`, `del`, `signGet(pathname, seconds)`; tests use a fake.

## Upload flow (no unlinked uploads; `projectId` always required)

1. `POST /api/projects/:id/assets/pathname` `{ name }` (project `write`) → `{ pathname }` (server uuid + sanitized name; no DB row).
2. Browser: `upload(pathname, file, { access: 'private', handleUploadUrl: '/api/assets/upload-token', clientPayload: JSON.stringify({ projectId, name }), headers: { 'X-Requested-With': 'prismage' } })`.
3. `POST /api/assets/upload-token` uses `handleUpload` with only `onBeforeGenerateToken`, which: checks session, CSRF, project `write`; checks the pathname matches `assets/<uuid>/<sanitized name>`; checks settings; inserts `assets(kind='file', status='pending', uploaded_by=caller, blob_pathname)` (unique pathname; the same uploader retrying the same pending pathname is allowed, anyone else → 409); returns `allowedContentTypes`, `maximumSizeInBytes`, `allowOverwrite: false`, `addRandomSuffix: false` and a validity ≤ 10 minutes. Any non-token event → 400. No `onUploadCompleted`.
4. `POST /api/assets/:id/complete` `{ projectId }` (uploader only, `pending` only): `head()`, re-check settings and project `write`, then in one transaction set `ready` with the real size/content type, insert the link (`team`), audit `asset.upload` + `asset.link`.
- Abandoned `pending` rows are hidden everywhere (`// shortcut: no cleanup job, add one if pending rows accumulate`). No quotas.
- Stored MIME is metadata from the store, not content validation.

## API

- `GET /api/settings/upload` [any], `PUT /api/settings/upload` [admin] (audit `settings.update`).
- `POST /api/projects/:id/assets` — `{ kind: 'link', name, url }` creates a `ready` link asset plus its link row; `{ kind: 'existing', assetId }` links an asset the caller can read (409 if already linked). Discriminated union in `shared`. Audit `asset.link`.
- `GET /api/projects/:id/assets` (readable links, `ready` only; optional `?tag=` filter, normalized like property tags), `PATCH /api/project-assets/:linkId` `{ tags }` (project `write`; audit `asset.update` with `meta.fields = ['tags']`), `DELETE /api/project-assets/:linkId` (unlink; `deleteSharesFor`; audit `asset.unlink`).
- `GET /api/assets?q=` readable `ready` assets, max 50 (for "Link existing asset"); `GET /api/assets/:id` with the ids of linked projects the caller can read.
- `DELETE /api/assets/:id`: delete links, shares and the asset in one transaction and audit `asset.delete`; delete the blob only after the commit (a failed blob delete leaves a private orphan, the rows stay deleted).
- `GET /api/assets/:id/download` (authorize first, before touching the store):
  - link → 302 to its URL;
  - `size_bytes` ≤ 4 MB → stream `get(pathname, { access: 'private' })` with `Content-Type`, `X-Content-Type-Options: nosniff`, `Content-Disposition` (sanitized filename; SVG always `attachment` plus `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`, others `inline`), `Cache-Control: private, no-store`;
  - > 4 MB → 302 to `signGet(pathname, 300)` (scoped to that pathname, GET only, ≤ 5 minutes) with `Cache-Control: no-store`. Never log signed URLs.
  - No ETag/304/Range handling in the proxy. NOT VERIFIED: that Range requests work on signed Blob URLs (check in the smoke test).
- Links are never fetched by the server (no SSRF), with **one exception** (maintainer decision of 2026-11-07): `POST /api/project-assets/:linkId/use-as-cover`. See "Use a link as the project cover" below.

## Web

- Project tab "Assets": list (type icon, name, size, uploader, date, visibility), multi-file drag-and-drop/upload queue with per-file and total progress, "Add link" dialog, "Link existing asset" combobox, unlink, delete, open/download, Share for private links.
- Preview dialog via the download URL: images, PDF, mp4, markdown (`react-markdown`, no raw HTML).
- `/admin/settings`: max size and allowed-types checklist.
- Namespaces `assets`, `settings`.

## Tests

Authz matrix rows for `asset_link`; no access without a readable link or upload; unlink keeps the asset; delete removes links and shares; blob-delete failure keeps rows; foreign pathname registration rejected; `complete` by another user rejected; revoked project `write` between token and completion rejected; disallowed type and oversize rejected at token and completion; download size split and headers; filename sanitization; settings validation.

## Acceptance criteria

- Upload a PDF, image, md, zip and mp4 to a project; download/preview each; open a link asset; link the same asset to a second project; admin changes limits and they apply. Real-store smoke test documented in the report.
- Direct access to a blob URL without credentials fails (verify with curl and report).
- Standard checks pass; commit `feat(assets): private blob storage`.

## Asset tags (maintainer decision of 2026-11-06)

Assets and properties stay in separate tables; project asset links get tags that work like property tags.

- **Model:** `project_assets.tags text[] not null default '{}'`, GIN index `project_assets_tags_idx`, check `cardinality(tags) <= 20`. Tags belong to the project link, not to the asset: the same asset linked to two projects has separate tags.
- **Rules:** the property tag rules apply unchanged (`tagSchema`/`tagsSchema` in `shared`): trimmed, NFC, lowercased, de-duplicated, at most 50 characters each and 20 per link.
- **API:** project asset DTOs return `tags`. `PATCH /api/project-assets/:linkId` accepts `{ tags }` only (anything else, including `visibility`, is `400 VALIDATION_ERROR`) and replaces the whole list. It needs project `write` (`403` for `read`, `404` when unreadable) and is audited as `asset.update`. `GET /api/projects/:id/assets?tag=` filters by one tag.
- **Web:** the Assets tab has a Tags column with badges and the Properties tag filter above the table. `write` users get an "Edit tags" row action opening a dialog with the property tag input; it is hidden for `read` users. Below `sm` the badges stack under the name. The upload flow and the task sheet have no tags.
- **CLI:** `assets project <project-id> --tag <tag>` filters by tag.

## Use a link as the project cover (maintainer decision, 2026-11-07)

An external link asset can become the project cover. The server downloads the image once, stores it as a normal private file asset linked to the same project (no resizing, no local cache) and sets it as the cover. The original link stays. This is the only place where the server fetches a user-supplied URL, so the fetch is isolated in `server/src/lib/safe-fetch.ts` (tests: `safe-fetch.test.ts`).

- **API:** `POST /api/project-assets/:linkId/use-as-cover`, project `write` (`403` for `read`, `404` when unreadable), for `kind = 'link'` only. It returns the updated project. Audited with the existing actions `asset.link`, `asset.upload` and `project.update` (`meta.fields = ['coverLinkId']`), in one transaction.
- **Errors:** every download failure, non-link asset or disallowed type answers `400 INVALID_COVER` with no detail (the cause could reveal internal network layout). Without a Blob token: `503 STORAGE_NOT_CONFIGURED`, checked before any fetch.
- **Safe fetch (all required):**
  - `https` only, default port only, no credentials in the URL; the query string is never logged.
  - The hostname is resolved and rejected unless **every** address is public. Blocked: IPv4 `0/8`, `10/8`, `100.64/10` (CGNAT), `127/8`, `169.254/16` (link-local, including the `169.254.169.254` metadata address), `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.88.99/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4` (multicast) and `240/4` (reserved, broadcast); IPv6 everything outside `2000::/3`, plus `2001::/23` (Teredo and IETF), `2001:db8::/32`, `2002::/16`, `3fff::/20`, `5f00::/16`; IPv4-mapped (`::ffff:a.b.c.d`), IPv4-compatible and NAT64 (`64:ff9b::/96`) addresses are judged by the embedded IPv4 address. Literal IP URLs are checked directly.
  - The socket connects to the address that was validated: the check is a custom `lookup` passed to `node:https`, so DNS cannot change between check and request (DNS rebinding).
  - At most 3 redirects, followed by hand with every check repeated on each hop; 10 s in total; no cookies or credentials and a generic `User-Agent`.
  - The body is streamed and the download stops at the lower of `settings.upload.maxBytes` and 10 MB.
  - The type comes from the first bytes, never from the header or extension: PNG, JPEG, GIF and WebP only. SVG from a link is refused. The type must also be allowed by the upload settings.
- **Storage:** `FileStore.put(pathname, body, contentType)` uploads with private access, no overwrite and no random suffix, at `assets/<uuid>/<sanitized name>`; the asset name is the link name plus the extension. If the database transaction fails after the upload, the blob is deleted.
- **Web:** a "Use as cover" row action in the Assets tab, for link assets and `write` users only, with a busy label and a clear error. The Edit modal is unchanged.
