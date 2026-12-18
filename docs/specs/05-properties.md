# 05 — Properties (key / value / tags)

Encrypted value API/CLI extension (0.11.0): see [encrypted-property-values.md](encrypted-property-values.md). It preserves the existing value column/response DTO and current item-team ACL; the historical visibility/shares design below is not reintroduced.

Parallel-safe after task 04. Owns: `server/src/{routes,services}/properties*`, `server/src/db/schema/properties.ts`, `shared/src/properties.ts`, `web/src/features/properties/`, `web/src/i18n/locales/en/properties.json`; one line per registration seam.

## Data model

- `properties`: `id`, `project_id` (cascade), `key` text, `value` text (1..4000), `tags` `text[] not null default '{}'`, `visibility` enum(`team`,`private`) default `team`, `created_by` (restrict), `created_at`, `updated_at`. Index on (`project_id`, `key`) and GIN on `tags`.
- Normalization on every write: key and each tag trimmed, Unicode NFC, lowercased. Key 1..100 chars, tag 1..50 chars, max 20 tags, duplicate tags removed.
- The same key may repeat in a project with different values/tags (e.g. `public-url=http://website.com` tag `prod`, `public-url=http://dev.website.com` tag `dev`). No uniqueness on (project, key, value).

## API (reads via `itemFilter`; create needs project `write`; edit/delete/share via `canItem`)

- `GET /api/projects/:id/properties?key=&tag=` → items `{ id, key, value, tags, visibility, createdBy, createdAt, updatedAt }`, sorted by key then `created_at`. `key` filter = exact normalized key; `tag` filter = `$tag = any(tags)`.
- `POST /api/projects/:id/properties` `{ key, value, tags?, visibility? }` → 201.
- `PATCH /api/properties/:id` `{ key?, value?, tags?, visibility? }` (at least one field; omitted `tags` keeps them, `[]` clears). Visibility change: creator only (switching to `team` deletes shares). `DELETE /api/properties/:id` → 204 (calls `deleteSharesFor`).
- Suggestions: `GET /api/suggestions/keys?q=` and `GET /api/suggestions/tags?q=` — `q` 0..50 chars (empty → first 20), escaped prefix `ILIKE`, alphabetical, max 20, computed only from properties the caller can read (`select distinct key` / `select distinct unnest(tags)` over `itemFilter`).
- Sharing a private property: `/api/shares` with `resourceType = property`.

## Web

- Project tab "Properties": list grouped by key (collapsible, with count). Row: value (as a link only if it parses as an `http:`/`https:` URL, `target="_blank" rel="noopener noreferrer"`; otherwise plain text), tag chips, visibility icon, edit/delete.
- Tag filter bar (click a chip to filter, "All" resets).
- Add/edit dialog: key combobox (suggestions + free text), value input, tag multi-input (suggestions + free text), visibility toggle, Share button for private items.
- Namespace `properties`.

## Tests

Duplicate keys with different tags; multi-tag values; normalization; tag and key filters; suggestions exclude unreadable properties; private property hidden from admin and teammates; PATCH tag semantics; visibility switch drops shares; validation limits; authz matrix rows for `property`.

## Acceptance criteria

- The brief's example works end to end: both `public-url` values grouped under `public-url`; filtering by `dev` shows only the second.
- Standard checks pass; commit `feat(properties): key-value with tags`.
