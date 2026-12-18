# 00 — Architecture and shared contract

Binding for every task. A task spec may add detail but never contradict this file. If something is ambiguous or needs a decision not recorded here, STOP and report; do not guess.

Decisions D01–D09 from `REVIEW.md` were resolved by the maintainer by approving every recommendation in `REVIEW-OPUS.md` (2026-11-05). The task specs below already include them; the two review files are history, not instructions.

Scale: 3 users, ~100 projects, internal tool. Prefer the simplest safe option.

## Layout (npm workspaces, ESM, TypeScript strict)

```
api/index.ts          Vercel entry: default-exports the Hono app (thin, no logic)
server/               Hono app + all backend code (workspace "server")
  src/app.ts            builds the Hono app (middleware, route mounts)
  src/dev.ts            local entry (@hono/node-server); dev API_PORT=3002
  src/routes/           one file per resource
  src/services/         business logic (called by routes)
  src/authz/            permission functions (single source of truth)
  src/db/               drizzle client and schema/ (schema/index.ts re-exports every table)
  src/lib/              env, errors, session, files, audit helpers
shared/               zod schemas + inferred types + constants (workspace "shared"; browser-safe)
cli/                  command-line client "prismage" (workspace "cli", task 04b)
web/                  Vite + React SPA (workspace "web")
  src/features/<name>/  feature UI
  src/components/ui/    shadcn components
  src/i18n/locales/en/*.json
drizzle/              generated SQL migrations (committed)
docs/                 PLAN.md and specs/ (these documents)
```

- Production: one Vercel project, Node runtime (never Edge: `postgres` needs TCP). `vercel.json`: build `npm run build`, output `web/dist`, rewrites in this order: `{ "source": "/api/(.*)", "destination": "/api" }`, then `{ "source": "/(.*)", "destination": "/index.html" }` (static files are served before rewrites). Unknown `/api/...` paths return a JSON 404 from Hono, never `index.html`. Do not use the deprecated `hono/vercel` adapter.
  - NOT VERIFIED: that Hono sees the original `/api/...` pathname after the rewrite. If it does not, read the path from the request URL Vercel forwards and document it. The maintainer verifies routing with one preview deploy right after task 01.
- Local: `API_PORT=3002 WEB_PORT=5174 API_PROXY_TARGET=http://localhost:3002 npm run dev` runs Vite and the Node dev server together. Ports 3001/5173 are reserved for the separate stable worktree and must not be used here. `vercel dev` is not used.
- Node >= 22. Package manager: npm.

## Libraries (fixed; all installed in task 01; later tasks never edit `package.json` or the lockfile)

Backend: `hono`, `@hono/node-server`, `@hono/zod-validator`, `zod`, `drizzle-orm` + `drizzle-kit`, `postgres` (postgres-js), `arctic` (exact pinned 3.x), `@vercel/blob` (exact pinned version that exports `issueSignedToken` and `presignUrl`; 2.8.2 or newer), `tsx`, `vitest`.
Frontend: `react`, `react-dom`, `react-router`, `@tanstack/react-query`, `react-hook-form` + `@hookform/resolvers`, `tailwindcss`, shadcn/ui (Radix + Tailwind + `cn`), `lucide-react`, `react-i18next` + `i18next`, `eslint-plugin-i18next`, `react-markdown` (no `rehype-raw`), `vitest` + `@testing-library/react`.
E2E: `@playwright/test`.
Install current stable majors; the committed `package-lock.json` is the version freeze. Need another dependency → stop and ask.

## Conventions

- Language: all code comments, docs, UI labels and messages in English (see `AGENTS.md`). No non-English text outside `web/src/i18n/locales/<other>/`.
- DB: snake_case, `uuid` PKs (`gen_random_uuid()`), `timestamptz` (`created_at`, `updated_at` set by the service on every update). FK policy: references to `users` → `on delete restrict` (users are never deleted, only disabled); `sessions` → cascade; `project_members` → cascade on project, restrict on user; item tables → cascade on `project_id`. Shared enums are declared once in `server/src/db/schema/enums.ts` and mirrored in `shared`.
- API: REST JSON under `/api`. Success: the resource, or `{ items: [...] }` for lists. Lists are capped at 200 (`// shortcut: no pagination, add it if any list nears 200`). Status codes: 201 create, 200 read/update, 204 delete (no body).
- Errors: `{ "error": { "code": "<SNAKE_CASE>", "message"?: string, "issues"?: [...] } }`. 400 `VALIDATION_ERROR` (with `issues`: safe field paths/codes), 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `CONFLICT` or a specific code, 500 `INTERNAL_ERROR` (no stack/SQL). A resource the caller cannot read returns 404, never 403.
- DTOs: request/response zod schemas in `shared/`, used by server (validation) and web (types). Inputs: optional fields may be omitted; unknown fields rejected. Outputs: nullable fields are `null`, never missing; responses whitelist fields (never serialize raw rows). Query params: `q` 1..100 chars, booleans `true|false`. Lists sorted by `name` asc, projects by `updated_at` desc. Route ids validated as uuid.
- Non-JSON exceptions: 204 deletes, OAuth/download redirects, file downloads, Blob SDK protocol responses, 503 health. Authenticated responses must never be CDN-cached.
- Authorization lives ONLY in `server/src/authz`. Routes call it; list queries use its SQL filters, never JS post-filtering. Every route has an authz test.
- Audit: every audited mutation calls `audit(tx, {...})` (created in task 02) inside the same transaction; an audit failure aborts the mutation.
- UI: user-facing strings only via `t('key')`, one namespace per feature. ESLint `i18next/no-literal-string` must pass. Server returns codes; UI maps codes to messages. Dates/numbers through `Intl`. Use shadcn/ui components already installed (task 01 installs the full list); never edit `web/src/components/ui/` in feature tasks.
- Env (zod-validated in `server/src/lib/env.ts`; `.env.example` committed, `.env.local` git-ignored, loaded with `node --env-file`): `DATABASE_URL`, `APP_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `INITIAL_ADMIN_EMAIL`, `BLOB_READ_WRITE_TOKEN`; test-only `DATABASE_URL_TEST`; optional `API_HOST` (Node API bind address, default `127.0.0.1`; read in `lib/env.ts` `apiHost`, not part of the zod schema). The app rejects `/api/*` bodies over 1 MiB with 413 `VALIDATION_ERROR`; the password-login rate limit takes the client IP from the last `X-Forwarded-For` hop. Validate only what the implemented phase needs (01: DB + `APP_URL`; 02 adds Google + admin email; 06 adds Blob). `APP_URL` is the public SPA origin (`http://localhost:5173` locally); derive callback URLs from it, never from Host/forwarded headers. Never prefix secrets with `VITE_` or import server env into `web`/`shared`.
- Database client: `drizzle-orm/postgres-js`, one bounded pool per function instance, TLS URL in hosted environments. Migrations run only via `npm run db:migrate`, never at request time or during the Vercel build.
- Tests: Vitest. DB tests use `DATABASE_URL_TEST` (refuse to run if it equals `DATABASE_URL`), migrated before the run; each file isolates its data. Session fixtures are inserted directly by the test process; no session-minting HTTP route ever. `npm run typecheck && npm run lint && npm test && npm run build` must pass at the end of every task. Concurrency guards are implemented with transactions; no race-condition tests are required.
- CI: `bitbucket-pipelines.yml` runs typecheck, lint, test (with a Postgres service) and build on every push.
- Git: work in the existing clone `prismage-app` (remote `origin`, branch `main`). Use the repo's configured identity; never change it, never add AI attribution, never rewrite history or force-push. Each task ends with one commit `feat(<area>): <summary>`; the worker commits but does not push. The coordinator verifies, then pushes.
- Minimalism: no speculative abstractions, options or features. Mark deliberate shortcuts with `// shortcut: <limit>, <when to upgrade>`.

## Access (detail in 04-permissions.md)

- Task 12 supersedes the role/level rules in task 11: no roles or guests. `users.is_admin` is a non-null boolean, default false. Every active user can create projects/clients, read/edit clients, and use API tokens and the CLI. Disabled users have no access.
- Project access comes only from teams ([16-teams.md](16-teams.md)): the highest `project_teams.level` (`read` or `write`) among the user's teams, for everyone, including admins. No team in common means no access (404); there is no admin bypass to project content. A user needs a team to create a project; the default is all their teams at `write`. A project always keeps at least one team.
- Project `write` permits field/cover changes, team replacement and item creation. Items inherit the project level unless `team_override` is set, in which case the highest `item_teams.level` applies; the creator keeps `write` while they have project access. Project `read` grants no project mutations. Only admins with project access can delete projects.
- The admin flag permits user and team administration, upload-settings changes, audit, project deletion and the administrative project inventory/access-recovery endpoints. `GET /api/admin/projects` exposes all project metadata/teams only (no items or cover identifiers); `PUT /api/admin/projects/:id/teams` can restore orphan access. Both are audited. At least one active admin must remain.
- Web admin mode is a per-browser localStorage preference, off by default and available only to admins. It gates admin navigation/routes/actions and an accent banner, not server authorization. The server checks only the admin flag and applicable project/item permissions.
- Task 16 removes project members, item shares and note visibility. Task 11 still removes groups, team reassignment and personal ownership.
- Audit history retains legacy group and `user.role_change` labels read-only; new writes reject them. New flag changes use `user.admin_change`; administrative project reads use `project.admin_list`; `project.members` records member-list replacements with user ids only.

## Task order

```
01 → 02 → 03 → 03b → 04 → 04b    sequential, each merged and verified before the next (03b = themes, 04b = CLI + API tokens)
then 05 ∥ 06 ∥ 07 ∥ 09-prep in git worktrees (see below), merged 05 → 06 → 07 → 09
then 06b (cover image + dashboard), then 08, then 09 maintainer actions
```

### Frozen before forking (must be on `main` after 04)

1. All dependencies and shadcn components installed (task 01).
2. `authz` API with `resource_type` enum `property | note | task | asset_link` (task 04).
3. `audit()` and the full action enum, including future actions (task 02).
4. Registration seams, one line per feature: `server/src/app.ts` route mounts, `server/src/db/schema/index.ts`, `shared/src/index.ts`, web router, project-detail tab list, i18n namespace list, CLI command list.
5. Bearer-token auth and the CLI skeleton (task 04b). Every later feature task also adds its CLI commands (`cli/src/commands/<feature>.ts`) and a section in `docs/cli/INSTALL.md`.

### Parallel worktree rules

- Each feature owns only its paths (listed in its spec) plus one line per seam. Task 07 alone also edits the access service (for `project_shared` notifications).
- Each worktree uses its own test DB (`prismage_test_05|06|07`) in `.env.local` and runs `npm test`; if a dev server is needed, use other ports.
- Migrations: each branch commits its generated migration for its own tests. At merge, the coordinator deletes the branch's `drizzle/` files and runs `npm run db:generate` on `main`. This is allowed only until the first production migration; after it, applied migrations are never edited.
- After each merge the coordinator runs a fresh test DB migration and the full standard checks.

## Definition of done (every task)

1. Acceptance criteria of the task spec all met.
2. `npm run typecheck && npm run lint && npm test && npm run build` pass; summary lines reported verbatim.
3. No TODO left without a matching entry in the final report.
4. Final report: files created/changed, commands run with results, deviations from spec (ideally none), open questions, anything NOT VERIFIED.
