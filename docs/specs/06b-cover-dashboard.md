# 06b — Project cover image and dashboard

Runs after task 06 is merged (it reuses assets), before task 08. Touches the projects module (shared seam), so it is not part of the 05/06/07 parallel group.

## Cover image

- The cover is one image chosen among the project's assets: `projects.cover_link_id` uuid nullable → `project_assets.id`, `on delete set null`.
- Valid cover: the link belongs to the same project, has `visibility = 'team'` (everyone who can read the project sees the cover), the asset is `kind = 'file'`, `status = 'ready'`, and its `content_type` is one of `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/svg+xml` (SVG allowed since 2026-11-06: shown only through `<img>`, downloads are sandboxed). Otherwise 400 `INVALID_COVER`.
- If the link later becomes `private`, is unlinked or the asset is deleted, the cover is cleared in the same transaction (unlink/delete already remove the row; the visibility change must clear `cover_link_id`).
- Set/clear: `PATCH /api/projects/:id` accepts `coverLinkId: string | null` (requires `manage`, like the other project fields). Audit `project.update` with field name `coverLinkId`.
- Upload shortcut in the UI: "Upload cover" uploads through the normal task 06 flow (same limits and checks), then sets the new link as cover. No separate storage path.
- Project DTOs (list and detail) gain `cover: { linkId, assetId } | null`. The image is fetched with the existing `GET /api/assets/:assetId/download` (same authz; images ≤ 4 MB are proxied, larger ones redirect to a signed URL).

## Dashboard

- New page `/` (default landing after login; `/projects` stays the full list). Navigation gains "Dashboard" as the first entry.
- Shows the projects with `status = 'active'` the caller can read (`visibleProjectsFilter`), as a responsive grid of compact row cards (shadcn `card`): a small cover thumbnail on the left (96 x 54 px; flat `muted` placeholder with a lucide `Image` icon when there is no cover), then name, client chips, team group (see the design system README, "Covers are small"). Sorted by `updated_at` desc, max 50 (`// shortcut: no pagination`).
- Data: `GET /api/projects?status=active` (existing endpoint) — no new API.
- Cover images: `loading="lazy"`, fixed aspect ratio (16:9, `object-cover`), alt text = project name.
- Empty state with a link to `/projects`. Card click opens `/projects/:id`.
- Both themes (task 03b) must look right.
- Namespace `dashboard`.

## Project detail

- Header shows the cover (if any) as a thumbnail, at most 160 x 90 px. Users with `manage` get "Set cover" (pick among the project's eligible image assets), "Upload cover" and "Remove cover".

## Tests

- Server: set a valid cover; reject other project's link, private link, non-image, pending asset; accept SVG (400); non-manager 403, unreadable 404; making the link private / unlinking / deleting the asset clears the cover; DTO exposes `cover`; guests and members see the cover of projects they can read.
- Web: dashboard renders only active projects with cover or placeholder; empty state; cover actions hidden without `manage`.

## Acceptance criteria

- Upload a cover for two active projects; the dashboard shows them with their images; a `planned` project does not appear.
- Standard checks pass; commit `feat(projects): cover image and dashboard`.
