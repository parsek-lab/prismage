# Second spec review (Opus)

Scope: `PLAN.md`, `AGENTS.md`, `specs/00`–`07-08`, `specs/REVIEW.md`. Only this file was written. No application code, commits, or account actions.

Method: the original specs were recovered from the spec-writing session log and diffed against the current files. The first reviewer's (GPT) session log was checked for writes to `PLAN.md`.

Guiding rule for every recommendation: 3 users, ~100 projects, internal tool. Pick the option with the fewest moving parts that stays safe. Anything below marked **CHANGE** differs from the current spec text and needs maintainer approval before it is applied.

---

## 1. Did the first review change maintainer decisions?

**Verdict: no maintainer decision in `PLAN.md` was changed.** `PLAN.md` was not edited: the reviewer made no edit/write tool calls targeting it. Every removed or rewritten line in the specs was diffed. All changes add constraints or turn existing text into "blocked pending decision". None reverses a recorded choice.

Drift worth knowing (not violations):

| # | Where | What happened | Assessment |
|---|---|---|---|
| 1 | `04-permissions.md` "decisions already taken" | Several rules under this heading were **not maintainer decisions**. They are assumptions the spec author listed as "decisions taken (to be verified)": admins cannot see private items, guests are read-only unless given a `write` share, the system group `Team` excludes guests, and local dev is Vite + Node. The maintainer never explicitly confirmed them. `REVIEW.md` treats them as fixed. | Confirm or amend these four explicitly (see D04 / D01). |
| 2 | `06-assets.md` download | Original text: ">50 MB → signed URL if available, otherwise proxy and report". The reviewer removed the fallback and blocked the route. | Not a decision change (`PLAN.md` only says "avoid proxying >100 MB"). Resolved simply under D06. |
| 3 | `04`, `05`, `06`, `07` | Original spec-author rules ("project `write` links/unlinks", "writes need project `write`") were rewritten as "reconcile before implementation". | Over-cautious, not a reversal. Resolved under D04/D06. |
| 4 | `00` task order / `REVIEW.md` | "Strictly sequential" is original text. The reviewer kept it and labeled parallelism "proposal only". | The maintainer explicitly asked to evaluate parallel workers, so the question is open, not refused. See section 4. |
| 5 | `REVIEW.md` D09 | "Git worktrees cannot be used until a repository exists." | Outdated: `prismage-app` now exists (Bitbucket clone, `Initial commit`, identity already configured per project). |
| 6 | `08` search scope | `PLAN.md` lists projects/clients/properties/notes; `08` adds tasks/assets (original spec text, not the reviewer's). | Harmless superset; accept `08`. |

Technical corrections by the first reviewer that are **correct and should stay**: `hono/vercel` → default-export the app; `access: 'private'` belongs to `upload()`, not `handleUpload`; `decodeIdToken` does not verify signatures (fine only with direct server code exchange); `X-Frame-Options` header name; migrations live at repo-root `drizzle/`; URL-scheme allowlist for property links; `/api/users/me` route before `/:id`.

---

## 2. Remaining issues the first review missed

### 2.1 Contradictions with the current repository setup (fix before task 01)

1. **Docs location.** The `00` layout lists `specs/` inside the app repo, but the maintainer said docs stay in `/home/bandgaze/projects/prismage`. Remove `specs/` from the layout. Workers read specs from the docs folder and work in `prismage-app`.
2. **Repo already exists.** `01` says `git init`, branch `main`, and a single commit `feat(core): bootstrap`. The clone already has an `Initial commit` and a Bitbucket-template `.gitignore` that lacks `.env*`/`.vercel` and ignores `*.mp4`. **CHANGE `01`:** work in the existing clone, replace `.gitignore`, and add one commit on top. Do not `git init` and do not rewrite history.
3. **CI targets GitHub.** `01` requires `.github/workflows/ci.yml`, but the remote is Bitbucket, so the workflow never runs. **CHANGE:** drop CI from task 01; local `typecheck/lint/test/build` is the gate. Add `bitbucket-pipelines.yml` later if wanted.
4. **Git identity.** The repo already has a per-project identity configured. Specs should say "use the configured repo identity; never override it", matching the global no-AI-attribution rule.
5. **`PLAN.md` wording.** "Asset: one S3 object" is stale: storage is Vercel Blob. Phase 1 still says `vercel dev` (see D01). Phase 9 says "migrations in release step" (see D09). Only the maintainer edits `PLAN.md`.

### 2.2 Spec gaps / contradictions

1. **Item edit rule is odd for a team.** In `04`, a team member with project `write` can create items but cannot edit a teammate's team items (only creator or `manage`). That is a spec-author rule, not a `PLAN.md` decision. It is also the root of most of D04's conflicts. Simplified under D04.
2. **Team group vs guests.** `02` says guests "may be added to non-system groups", which only implies they cannot be added to `Team`. Make it explicit: `PUT /api/groups/:id/members` rejects guests for `Team` (409). Role changes keep `Team` membership consistent (D02).
3. **No group-members read endpoint** for the admin member picker. Add `GET /api/groups/:id` (admin) returning members.
4. **Delete group referenced by `projects.team_group_id`** is undefined. Covered by D03.
5. **Concurrent dev servers.** Parallel worktrees that run `npm run dev` collide on ports 5173/3001 and on the shared `prismage_test` DB. See section 4.
6. **shadcn components added per feature** edit the shared `web/src/components/ui/` folder and `package.json`. Pre-install them all in task 01 (see section 4).

### 2.3 Security notes

- **Blob completion callback exception is self-inflicted.** The spec forbids relying on `onUploadCompleted`, yet carves a CSRF/session exception for the signed callback. If `onUploadCompleted` is not configured, no callback is needed: reject any non-token event. **CHANGE:** remove the callback exception from `02` and `06`. NOT VERIFIED: that `handleUpload` sends no callback URL when `onUploadCompleted` is absent in the pinned SDK version. Task 06 must check this first and report.
- **Registration theft** (pathname guessing) is real, but it needs no separate pending table. Bind the pathname at token time (D06).
- **Guest directory exposure:** guests currently get all active users' emails via `GET /api/users`. Removing guests from share management closes this without new endpoints (D02/D04).
- **SVG via signed URL:** a signed URL serves from the Blob origin, not the app origin. An SVG script there cannot read app cookies. Keep SVG as an attachment on the proxy path. A large-SVG signed redirect is acceptable residual risk.
- **Markdown:** `react-markdown` without `rehype-raw` and with its default URL transform is enough. No extra sanitizer.

### 2.4 Over-complications to cut (3 users, ~100 projects)

| Spec text | Recommendation |
|---|---|
| Concurrency/race **tests** for bootstrap, last admin, share replacement, delete-vs-share | Keep the guards, cut the race tests. Bootstrap = single `INSERT … WHERE NOT EXISTS (select 1 from users)` + unique email. Last admin = transaction with `SELECT … FOR UPDATE` on admin rows. Share replacement = transaction locking the resource row. |
| ETag / `If-None-Match` / 304 on downloads | Drop: `Cache-Control: private, no-store`. |
| Range/206 through the proxy | Drop: large media goes through signed URLs (D06). |
| `pg_trgm` extension + GIN indexes | Drop: plain `ILIKE` on ~100 projects is instant, and it removes the Neon privilege question (D08). |
| Separate pending-upload persistence/API | Fold into `assets.status` (D06). |
| Global `tags` table + `property_tags` + casing rules | Replace with a `tags text[]` column (D05). |
| Audit "retrofit" in task 08 | Create `audit()` in task 02 and use it from the start (D08). |
| Notification stable-id/read-state for due-soon rows | Due-soon is not a notification (D07). |
| Frozen version matrix in the spec, documented Neon prepared-statement behavior, "freeze five contract areas" | The lockfile from task 01 is the version freeze. Contract freeze reduces to section 4's list. |
| Upload rate/storage quotas, OAuth rate limiting, absolute session lifetime, OAuth nonce | Skip: invite-only Google login with 256-bit opaque tokens. Revisit only if the app goes public. |
| `200` cap truncation signalling | Skip: no list reaches 200 at this scale. Add `// shortcut:` in the list helper. |

---

## 3. Recommended resolutions D01–D09

Each item: **recommendation** — rationale.

### D01 — Bootstrap / deployment

1. **Local dev = Vite + Node (`@hono/node-server`); `vercel dev` not required. Maintainer updates `PLAN.md` phase 1.** — Already the spec's design; `vercel dev` adds nothing the Vite proxy doesn't cover.
2. **Vercel entry = `api/index.ts` (default export of the Hono app) + rewrite `{"source": "/api/(.*)", "destination": "/api"}`, then the SPA fallback.** This replaces `api/[[...route]].ts`. — It avoids relying on catch-all filename semantics for non-Next projects. NOT VERIFIED: that Hono receives the original pathname after the rewrite. Verify with one maintainer preview deploy right after task 01 (`/api/health`, an unknown `/api/x` → JSON 404, a deep link).
3. **Task 01 acceptance is local only.** Production routing is verified by that one preview deploy, not by the worker. — Workers must not run `vercel`.
4. **Versions: task 01 installs current stable majors and commits `package-lock.json`. That lockfile is the freeze. Exceptions: pin `@vercel/blob` to an exact version that exports `issueSignedToken`/`presignUrl` (≥ 2.8.2 per `REVIEW.md`) and `arctic` to an exact 3.x version.** — There is no point listing versions in prose.
5. **Install all fixed dependencies in task 01** (including `@vercel/blob`, `react-markdown`, `arctic`). — Later and parallel tasks never touch `package.json`/lockfile.

### D02 — Identity, sessions, membership

1. **Keep `arctic`, pinned exactly; no replacement now.** — It is a thin wrapper over a stable OAuth flow. The security-relevant checks (`iss`/`aud`/`exp`/`email_verified`) are ours. Swap it only on a CVE or breakage.
2. **CHANGE: add `users.google_sub` (nullable, unique). Set it on first login; later logins require both email and `sub` to match. On mismatch → `/login?error=account_mismatch`. A Google email change = admin disables the old row and invites the new email.** — It is one column and prevents takeover through a recycled email.
3. **No OAuth nonce.** — The code is exchanged server-side with PKCE + state, so a nonce adds nothing.
4. **CHANGE: remove `SESSION_SECRET` from the env list.** — Random tokens hashed with SHA-256 use no secret, and an unused required secret misleads.
5. **30-day sliding session, no absolute limit.** — Disable/role change already revokes sessions.
6. **Status transitions: admin may set `disabled`, and may undo it. Undo restores `invited` if `last_login_at` is null, else `active`. Admin cannot set `invited`/`active` directly.** — This gives one toggle with no ambiguous states.
7. **`Team` membership: auto-add on first login for `member` and `admin` (not only the bootstrap admin). On role change to `guest`, remove from `Team` in the same transaction. On `guest` → `member`, add to `Team`. `Team` rejects guests in `PUT …/members`.** — It is one invariant, "`Team` = all non-guest users unless an admin removes someone", enforced in one service.
8. **CHANGE: `GET /api/users` and `GET /api/groups` (list of all groups: id, name) for `admin`/`member`; guests get 403 on both.** Guests never manage shares (D04), so they need no pickers. — This closes the guest email-directory exposure and the group-discovery gap together.
9. **Add `GET /api/groups/:id` (admin) with members.** — The admin editor needs it.
10. **No rate limiting.** — Invite-only, Google-authenticated; no password to brute-force.

### D03 — Core schema and API

1. **FK policy: references to `users` use `on delete restrict` (users are never deleted). `group_members` and `sessions` cascade. `projects.team_group_id` uses `restrict`, and `DELETE /api/groups/:id` returns 409 while projects use the group. Item tables cascade on `project_id`.** — There are no reassignment flows to build.
2. **Owner transfer: the target must be an `active` `admin`/`member`. `teamGroupId` on PATCH uses the same rule as create (caller belongs to the group, or is admin).** — It reuses one check.
3. **Status change stays `manage`-only.** — Zero extra code. Field-level rules only if the team complains.
4. **DTO conventions (put in `00`):** inputs optional, outputs `null` for empty nullable fields; `q` 1..100 chars; boolean query params are `true|false`; lists sorted by `name` asc (projects: `updated_at` desc); 201 create, 200 update, 204 delete. Archived clients are excluded unless `includeArchived=true`. — One rule set prevents per-agent guessing.
5. **Add `visibleClientsFilter(user)` / `canClient(user, id, action)` to `authz`.** — It satisfies "all routes call authz" without copying role checks.

### D04 — Permissions and sharing (most important)

**CHANGE: replace the item rules in `04` with this table.** It removes every conflict listed in `REVIEW.md`:

| | Read | Edit / delete | Change visibility / shares |
|---|---|---|---|
| Project | level ≥ `read` | `manage` (unchanged) | `manage` |
| `team` item | project ≥ `read` | project ≥ `write` | creator only |
| `private` item | project ≥ `read` **and** (creator or item share) | project ≥ `read` **and** (creator or item `write` share) | creator only |
| Create item | — | project ≥ `write` | — |

Consequences, each a one-line answer to a D04 question:

- **Guest with explicit project `write` share** = project `write` = can create and edit `team` items, like a member. — A single expected outcome everywhere. Task 06's "guest read-only" test becomes "guest without write share is read-only".
- **Parent access required** for all item access (the `AND` above). — No orphan deep links, no hidden parent labels in search/notifications, and revocation is automatic. A creator who loses project access loses their items too (acceptable).
- **Only the creator re-shares or changes visibility. Write grantees cannot re-share.** — No delegation leaks.
- **Shares exist only on `private` items. Switching to `team` deletes item shares in the same transaction. `PUT /api/shares` on a `team` item → 409.** — Shares on team items would be meaningless.
- **Admins still don't see private items** (confirm, see section 1 #1).
- **Share management is for `admin`/`member` only. Guests cannot call `PUT /api/shares`, and a guest's own private items stay unshared.** — Guests need no directory.
- **Asset share identity: give `project_assets` a surrogate `id uuid` PK with `unique(project_id, asset_id)`. Shares use `resource_type = 'asset_link'` and `resource_id = project_assets.id`.** — Privacy lives on the link, so the share targets the link.
- **Share cleanup: one `deleteSharesFor(tx, type, ids)` helper, called by each item delete and by project delete (for all child types, before the cascade) and group delete (grantee rows), all in one transaction.** — Polymorphic rows need it, and it is a few lines.
- **Each feature task adds its rows to the shared authz matrix test.** — Task 04 tests projects plus fixture tables only.

### D05 — Property vocabulary

**CHANGE: drop `tags` and `property_tags`; add `properties.tags text[] not null default '{}'`. Normalize keys and tags on write: trim, NFC, lowercase; dedupe tags; key 1..100, tag 1..50, max 20 tags. Drop `key_norm` (the key is stored normalized).** This changes the `PLAN.md` domain model (`tag`, `property_tag`); the maintainer approves.

- Filter: `$tag = any(tags)`; key filter: `key = $key`.
- Suggestions: `select distinct unnest(tags)` / `distinct key` over **readable** properties (same `itemFilter`), prefix match with escaped `ILIKE`, `q` 0..50, alphabetical, max 20. Empty `q` → first 20.

Rationale: lowercase-only storage removes the hidden-casing leak, orphans and the join table, so D05 disappears.

### D06 — Assets

1. **Upload binding without a new table. CHANGE: `assets.status enum('pending','ready')`.** The client calls `upload('assets/<random-uuid>/<sanitized-name>', file, { clientPayload: { projectId, name } })`. In `onBeforeGenerateToken` the server:
   - checks session, CSRF and project `write`
   - checks the pathname pattern and settings limits
   - inserts `assets(status='pending', uploaded_by=caller, blob_pathname)` (unique pathname)
   - returns a token with `allowOverwrite: false`, `addRandomSuffix: false`, the content types, the max size and a short validity

   A retry by the same user on the same pending pathname is allowed. `POST /api/assets/:id/complete` (uploader only, `pending` only) calls `head()`, re-checks limits and project `write`, then sets `ready` and inserts the link in one transaction. — A pathname is bound to its uploader before the blob exists, so it cannot be stolen.
2. **CHANGE: `projectId` required for both files and links; no unlinked uploads.** An asset left with zero links after unlinks stays readable by its uploader only. — This removes the unlinked-asset access/search cases.
3. **Body for links: `POST /api/projects/:id/assets` `{ kind: 'link', name, url }`** (discriminated union in `shared`). — It is the explicit discriminator.
4. **Access: asset read = uploader or ≥ 1 readable link. Link to a project = project `write` + asset read. Unlink/visibility = the D04 item rules applied to the link row. Delete asset = asset read **and** (uploader or admin).** — These are D04 rules, with no special cases.
5. **Add `GET /api/assets?q=` (readable `ready` assets, max 50)** for "Link existing asset". — It was missing.
6. **Limits:** name 1..255, URL ≤ 2048 (http/https), `size_bytes bigint`, `maxBytes` integer 1 B..5 GB, `allowedTypes` ⊆ the fixed allowlist in `shared`.
7. **Delivery: ≤ 4 MB → proxy through `get()` with `Content-Disposition` (SVG always `attachment`), `nosniff`, `Cache-Control: private, no-store`. > 4 MB → 302 to a signed GET URL scoped to that pathname, ≤ 5 min, `Cache-Control: no-store`. No ETag/304/Range in the proxy.** — 4 MB stays under Vercel's 4.5 MB function payload limit. Large media gets Range from the Blob CDN (NOT VERIFIED; check in the task 06 smoke test). Bearer validity up to 5 minutes after revocation is acceptable for 3 users.
8. **Delete: delete the blob first. On failure return 500 and keep the DB rows so the user can retry. On success delete the rows and shares in one transaction.** — No orphaned billed objects and no `warnings` response shape.
9. **Abandoned `pending` rows: hidden everywhere. `// shortcut: no cleanup job; add one if pending rows accumulate`.** — No cron.
10. **No quotas.**

### D07 — Collaboration and notifications

1. **Schemas:** task `description` nullable ≤ 10 000; `status` default `todo`; PATCH partial with at least one field; `due_date` as `YYYY-MM-DD` string; 201/200/204. Note `body` 1..20 000.
2. **"My tasks": `GET /api/tasks?assignee=me`** (readable tasks only).
3. **Assignee must be able to read the task itself (D04 rules), else 409 `ASSIGNEE_CANNOT_READ`. Assigning never creates a share.** — It is a single check.
4. **CHANGE: remove `task_due_soon` as a notification type.** Due soon (`due_date <= current_date + 2`, not done, overdue included, server date in UTC) is a section on `/tasks` and a count in the header. — No stable ids or read markers needed. `// shortcut: UTC date; use user timezone if needed`.
5. **Stored types: `task_assigned` (only when the assignee changes to someone other than the actor), `project_shared` (user grantees plus group members expanded at share time, actor excluded), `note_mentioned` (on note create only, `@email` deduped, recipient must be able to read the note).** — The rules are explicit, with no edit semantics.
6. **On read, list only notifications whose resource the user can still read** (one `EXISTS` per type through `authz`); no stored snippets. — Revocation is handled without extra state.

### D08 — Audit and search

1. **CHANGE: create `audit_log` and `audit(tx, { actorId, action, resourceType, resourceId, meta })` in task 02.** Every task calls it in the same transaction as its mutation, so an audit failure aborts the mutation. Task 08 only adds `GET /api/audit` and the page. — No retrofit, and audit coverage grows with each task.
2. **Actions: keep the `08` list and add `asset.unlink`; no client/property/note/task audit.** `meta` = ids and changed field names only. `actor_id` uses `restrict`. Admins seeing ids of private resources is acceptable (no titles).
3. **Search:** types `project|client|property|note|task|asset`; title ≤ 200, snippet ≤ 160 chars plain text; each source query applies `authz` first. Rank exact > prefix > contains, then by type order, title, id; global max 50. An asset appears once, with `projectId` of any readable link. Only `ready` assets with ≥ 1 readable link. Parent access is guaranteed by D04.
4. **CHANGE: no `pg_trgm`, no GIN indexes.** — Scale; it removes the Neon extension question.

### D09 — Release and execution

1. **CHANGE: migrations are never run by Vercel builds. The maintainer runs `npm run db:migrate` locally against the production `DATABASE_URL` before promoting a deploy.** — There is a single operator and no concurrent runs, so no gate to build. (`PLAN.md` phase 9 says "release step"; the maintainer approves.)
2. **Previews: either disabled, or pointed at a separate Neon branch DB and dev Blob store. Never production resources. Google login works only on production and localhost** (exact redirect URIs). — This keeps previews harmless.
3. **Before 09, one maintainer preview deploy after task 01** to verify routing (D01.2).
4. **Execution: see section 4. Parallelism for 05/06/07 is recommended; it does not need re-architecting the specs.**

---

## 4. Parallelization plan

### Sequential spine (one worker at a time, each task merged to `main` and verified before the next)

```
01 bootstrap → 02 auth+users+groups+audit() → 03 clients+projects → 04 permissions
```

- Decision gates: D01 before 01; D02 + D08.1 before 02; D03 before 03; D04 before 04.
- Concurrent with 01 (no code conflict): the maintainer resolves D02–D09 and applies the spec edits.
- Not worth parallelizing 02 ∥ 03: 03 needs the users/groups schema and session middleware, and both are small.

### Freeze before forking (must be on `main` after 04)

1. **Dependencies:** every library from `00` installed in 01, lockfile committed. Feature branches must not edit `package.json`/`package-lock.json`.
2. **shadcn components:** all components named by tasks 03–08 are added in 01/03: `button card table dialog form input select badge tabs dropdown-menu sonner command popover accordion collapsible toggle-group textarea calendar checkbox`. Feature branches must not edit `web/src/components/ui/`.
3. **`authz` API:** `projectLevel`, `itemFilter`, `canItem`, `deleteSharesFor`, and the `resource_type` enum including `property | note | task | asset_link`, all declared in 04. The enum lives in `shared`.
4. **`audit()`** helper and the action enum, including all future actions (02).
5. **Per-feature registration seams**, so each feature adds one line in a known place:
   - `server/src/app.ts` route mounts
   - `server/src/db/schema/index.ts`
   - `shared/src/index.ts`
   - web router
   - project-detail tab list
   - i18n namespace list

   One line per feature still conflicts textually, but trivially.
6. **DTO conventions** from D03.4 in `00`.

### Parallel group (three worktrees off the same `main` commit)

```
git -C prismage-app worktree add ../prismage-wt-05 -b feat/properties main
git -C prismage-app worktree add ../prismage-wt-06 -b feat/assets main
git -C prismage-app worktree add ../prismage-wt-07 -b feat/collab main
```

| Worktree | Owns (exclusive paths) | Touches shared seams |
|---|---|---|
| 05 properties | `server/src/{routes,services}/properties*`, `server/src/db/schema/properties.ts`, `shared/src/properties.ts`, `web/src/features/properties/`, `locales/en/properties.json` | 1 line per seam |
| 06 assets | `…/assets*`, `…/settings*`, `server/src/lib/files.ts` (FileStore), `web/src/features/{assets,settings}/`, `assets.json`, `settings.json` | seams + admin nav entry |
| 07 collab | `…/notes*`, `…/tasks*`, `…/notifications*`, `web/src/features/{notes,tasks,notifications}/`, three locale files | seams + header bell + `project_shared` hook in the share service (the only cross-feature edit) |

Rules:

- **Migrations:** each branch commits its own generated migration for its tests. At merge, the coordinator deletes that branch's `drizzle/` files and runs `npm run db:generate` on `main`. Nothing has been applied to a shared or production DB yet, so regenerating is safe. After the first production deploy, never edit an applied migration.
- **Test isolation:** each worktree has its own `.env.local` with `DATABASE_URL_TEST=…/prismage_test_05|06|07` (one DB per worktree in the same Docker Postgres). Workers run `npm test`, not `npm run dev`. If a dev server is needed, use different ports.
- **06** needs the real dev Blob store only for the final manual smoke test. Everything else uses the fake `FileStore`.
- **Merge order: 05 → 06 → 07** (07 last because it edits the share service). After each merge, the coordinator regenerates migrations, runs a fresh test DB migration, and runs `typecheck && lint && test && build`. Per `AGENTS.md`, `done` from a worker is not success. The coordinator verifies before merging.

### Tail

- **08 search + audit page:** after 05–07 are merged (it queries all their tables). Sequential.
- **09 deploy prep** (`vercel.json` headers/CSP, README deploy section, env checklist): can run as a 4th parallel worktree during 05–07. It only touches `vercel.json`/`README.md`/`.env.example`. Merge last. Account actions stay with the maintainer.

Expected gain: wall-clock time on 05–07 only. Cost is roughly unchanged. Integration risk is held down by items 1–5 of the freeze list.

---

## 5. Top 5 actions for the maintainer

1. **Approve the D04 permission table** (team items editable by project `write`; private items need project read; only creator re-shares; guests don't manage shares; per-link asset shares). Also confirm the four spec-author assumptions, starting with "admins don't see private items". Every later task depends on this.
2. **Fix the repo-setup contradictions in `01`/`00` before starting:**
   - use the existing `prismage-app` clone (no `git init`, replace `.gitignore`)
   - drop the GitHub CI file
   - remove `specs/` from the app layout
   - Vercel entry `api/index.ts` + rewrite
3. **Approve the simplifications that change recorded text:**
   - `tags text[]` instead of tag tables (D05)
   - `assets.status` pending binding with required `projectId` (D06)
   - 4 MB proxy / signed-URL split (D06)
   - no due-soon notifications (D07)
   - no `pg_trgm` (D08)
   - `audit()` from task 02 (D08)
   - remove `SESSION_SECRET` and add `google_sub` (D02)
4. **Update `PLAN.md` yourself:** phase 1 drops `vercel dev`; phase 9 migrations run manually by you, not in the build; "S3 object" → "Blob object"; domain model per D05/D06. Then remove "None blocking" until items 1–3 are applied.
5. **After task 01 merges, run one preview deploy** to verify `/api/health`, the JSON 404 for unknown `/api/*` and an SPA deep link. Then run 02 → 04 sequentially and fork 05/06/07 (+09 prep) in worktrees using the freeze list in section 4.
