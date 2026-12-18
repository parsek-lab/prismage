# 07 — Collaboration (notes, tasks, notifications)

Parallel-safe after task 04. Owns: `server/src/{routes,services}/{notes,tasks,notifications}*`, matching schema files, `shared/src/{notes,tasks,notifications}.ts`, `web/src/features/{notes,tasks,notifications}/`, three locale files; one line per seam, the header bell, and the `project_shared` hook in the share service (the only cross-feature edit). Merged last of the parallel group.

## Data model

- `notes`: `id`, `project_id` (cascade), `body` markdown (1..20000), `visibility` enum(`team`,`private`) default `team`, `created_by` (restrict), `created_at`, `updated_at`.
- `tasks`: `id`, `project_id` (cascade), `title` (1..200), `description` nullable (≤ 10000), `status` enum(`todo`,`doing`,`done`) default `todo`, `assignee_id` nullable (restrict), `due_date` date nullable (`YYYY-MM-DD` in JSON), `visibility`, `created_by` (restrict), `created_at`, `updated_at`.
- `notifications`: `id`, `user_id` (cascade), `type` enum(`task_assigned`,`project_shared`,`note_mentioned`), `resource_type`, `resource_id`, `project_id`, `actor_id` nullable, `read_at` nullable, `created_at`. No content stored.

## API (task 04 item rules: reads via `itemFilter`, create needs project `write`, edit/delete/share via `canItem`)

- `GET/POST /api/projects/:id/notes`, `GET/PATCH/DELETE /api/notes/:id`; `GET/POST /api/projects/:id/tasks`, `GET/PATCH/DELETE /api/tasks/:id`. PATCH is partial with at least one field; `project_id`/`created_by` immutable; deletes call `deleteSharesFor`.
- `GET /api/tasks?assignee=me` — readable tasks assigned to the caller, across projects (for "My tasks").
- Assignee must be able to read the task itself (task 04 rules), else 409 `ASSIGNEE_CANNOT_READ`. Assigning never creates a share.

## Notifications (in-app only)

- `task_assigned`: when `assignee_id` changes to someone other than the actor.
- `project_shared`: on project share changes, to newly added user grantees and members of newly added groups (expanded at share time), excluding the actor.
- `note_mentioned` / `task_mentioned`: on creating or editing a note body or a task description; `@email` tokens parsed as plain text and deduplicated. Only new tokens count, and only for active users who share a non-private team with the actor and can read the item, excluding the actor. A mention in a task or in a task note also subscribes the user to the task; removing a mention never unsubscribes. The web `@` picker lists the same users from `GET /api/users/mentionable`.
- `GET /api/notifications?unread=true` lists only rows whose resource the user can still read (one `EXISTS` per type through `authz`), newest first, max 50, plus `unreadCount`. `POST /api/notifications/:id/read` (own rows only; others 404), `POST /api/notifications/read-all`.
- "Due soon" is NOT a notification: tasks with `due_date <= current_date + 2` (overdue included), not `done`, readable and assigned to the caller are a section on `/tasks` and a count in the header. `// shortcut: server UTC date, use the user's timezone if needed`.

## Web

- Project tabs "Notes" (textarea + preview with `react-markdown`, no raw HTML) and "Tasks" (grouped by status, quick add, assignee select, due date picker). Share button on private items.
- `/tasks`: "Due soon" section + all my tasks.
- Header bell: unread count, dropdown list, mark read / mark all read.
- Namespaces `notes`, `tasks`, `notifications`.

## Tests

Authz matrix rows for `note` and `task`; private notes/tasks hidden; assignee validation; notification recipients per rule (actor excluded, no unreadable recipients); notifications hidden after access is revoked; mention parsing and dedup; due-soon query boundaries.

Commit: `feat(collab): notes, tasks, notifications`.

---

# 08 — Search and audit page

Runs after 05–07 are merged.

## Search

- `GET /api/search?q=` (2..100 chars) over project names/descriptions, client names, property keys/values, note bodies, task titles, asset names. Result `{ type: 'project'|'client'|'property'|'note'|'task'|'asset', id, projectId: string|null, title (≤ 200), snippet (≤ 160, plain text) }`.
- Each source query applies its `authz` filter first; escaped `ILIKE` with parameters; no `pg_trgm`, no extra indexes.
- Ranking: exact > prefix > contains, then type order as listed, then title, then id; global max 50.
- Assets: only `ready` assets with ≥ 1 readable link, returned once with the `projectId` of one readable link.
- Web: command palette (shadcn `command`, Ctrl/Cmd+K) in the header.

## Audit page

- `audit_log` and `audit()` exist since task 02 and are already called by every task. This task adds only the read side.
- `GET /api/audit?actorId=&action=&from=&to=` [admin only], newest first, max 200, returns rows as stored (ids and field names; no titles of resources).
- `/admin/audit`: table + filters.

## Tests

Search never returns unreadable items (reuse the task 04 matrix plus feature rows); ranking order; audit endpoint admin-only; every action in the enum has at least one test that writes it; no secrets or private values in `meta`.

Commit: `feat(search): global search and audit page`.

---

# 09 — Deploy

## Repo side (worker; may run as a parallel worktree during 05–07, merged last)

- Validate `vercel.json`; add security headers: `Content-Security-Policy` (self, plus the Blob hosts actually used for uploads/media and Google avatar images), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`.
- README deploy section, production env checklist, complete `.env.example`, post-deploy smoke checklist (login, create project, upload file, share).
- Owns only `vercel.json`, `README.md`, `.env.example`.

## Migrations and environments (decided)

- Vercel builds never run migrations. The maintainer runs `npm run db:migrate` locally against the production `DATABASE_URL` before promoting a deploy.
- Preview deployments either disabled or pointed at a separate Neon branch DB and a dev Blob store; never production resources. Google login works only on production and localhost (exact redirect URIs).

## Maintainer actions (listed in the report, never executed by the worker)

1. After task 01: one preview deploy to verify `/api/health`, JSON 404 for an unknown `/api/*`, and an SPA deep link.
2. Create the Vercel project from Bitbucket `ramointeractive/prismage-app`, connect Neon via the Marketplace, create the private Blob store and link it.
3. Google OAuth production redirect URI `https://<domain>/api/auth/google/callback`; set env vars.
4. Run production migrations, deploy, first admin login via `INITIAL_ADMIN_EMAIL`, run the smoke checklist.

Commit: `chore(deploy): vercel config and docs`.
