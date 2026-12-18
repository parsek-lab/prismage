# Task 11 — Project members replace groups

## Result

Explicit project membership replaces groups and project shares across the database, authorization, API, web and CLI. Private-item shares target users only. The UI labels stored `team` visibility as **Project**.

Task 10's owner removal and admin-only project deletion are retained. Its team reassignment is removed. Both `0009_fancy_namor.sql` and `0009_snapshot.json` match the checksums captured before this task. The commit includes the retained uncommitted task 10 work.

## Decisions

- **Audit enum:** retain the four legacy group labels only for historical storage/response decoding, preserving existing audit rows verbatim. Remove them from current audit writers and filter choices; `audit()` rejects new legacy-action writes. Add `project.members` with `ALTER TYPE ... ADD VALUE`, without rebuilding the enum or rewriting history.
- **Resource enum:** retain `project` because notifications still use it. Share request/response schemas accept item types only; the shares table rejects project rows.
- **Directory:** reuse `GET /api/users`; member DTOs add `role` to the existing active-user whitelist. Admin pickers filter their existing administrative DTO to active users. No new route or dependency.
- **Access defaults:** omitted API/CLI members means the creator alone at `manage`. With an explicit list, non-admin creators are still forced to `manage`; admins may remain unlisted. The web and CLI `--all-users` select active non-admin users with role defaults; explicit CLI `--member` entries override individual defaults.
- **Applied migration immutability:** migration `0010` converts data; the data-neutral `0011` aligns its inline foreign-key constraint names with the generated Drizzle metadata instead of editing an already-applied migration.

## Verification

Command: `npm run typecheck && npm run lint && npm test && npm run build` — exit 0. Typecheck passed in all four workspaces; lint passed without warnings. The tools emit no separate typecheck/lint success summary, so their command lines are quoted below. Remaining summary lines are verbatim:

```text
> tsc --noEmit -p tsconfig.json
> eslint .
 Test Files  38 passed (38)
      Tests  369 passed (369)
CLI bundled and packed: web/public/cli/prismage-cli.tgz
✓ 2946 modules transformed.
✓ built in 1.31s
STANDARD_CHECKS_EXIT=0
```

Build warning, verbatim:

```text
(!) Some chunks are larger than 500 kB after minification. Consider:
```

The build succeeds; code splitting was not added as unrelated scope.

Browser flow:

```text
  1 passed (10.6s)
```

Command: `E2E_API_PORT=3002 E2E_WEB_PORT=5174 node_modules/.bin/playwright test`.

Real Chromium verified client/project creation, selected-by-default access, the disabled creator selection, guest default level, the Access panel and hidden non-admin deletion. Playwright owned its servers; ports 3002 and 5174 were free after teardown.

### Migration

`npm run db:migrate` applied both new migrations to dev `prismage`:

```text
Migrations applied.
```

A before/after comparison against the old access model verified 1 project membership, 0 item shares and all 6 original audit rows preserved in dev. No database was dropped or recreated.

The automated migration test creates a uniquely named schema in `prismage_test`, applies migrations 0000–0009, seeds old groups, members, overlapping project/item shares and a historical group audit, applies the new migrations, and asserts strongest grants, guest limits, disabled-user memberships, user-only item grants, historical audit validity, new audit values, removed structures, constraint names and project-member cascade. It removes only its own fixture schema.

### Authorization review

Command:

```sh
rg -n 'from\((projects|properties|notes|tasks|projectAssets)\)|[jJ]oin\((projects|properties|notes|tasks|projectAssets)\)' server/src/routes server/src/services --glob '!*.test.*'
```

Reviewed the matching queries plus the client-project join and notification SQL. Routes introduce no direct table queries. Lists, search, suggestions and notification counts use the authz predicates before limits/ranking. Detail and mutation services use authz helpers; parent-scoped cover/DTO lookups and lock/cleanup queries remain inside authorized operations. Project deletion still cleans hidden private-item shares before cascade. No project authorization was moved out of `server/src/authz`.

Other checks: `git diff --check`; unchanged package manifests/lockfile; unchanged 0009 checksums. `npm run db:generate` reports no schema changes and creates no further migration. After migration 0011, another dev before/after comparison verifies unchanged memberships, item shares and audit rows, plus foreign-key names matching Drizzle. No dependencies, git configuration changes, push, sudo, apt or Vercel commands. The existing repo identity is used without attribution trailers.

## Deviations and NOT VERIFIED

**Product deviations:** none. Migration 0011 is an additional data-neutral metadata alignment. The existing browser test now opens `/projects` directly because `/` is the dashboard, not a projects redirect.

**NOT VERIFIED:** stable/production migration and deployment (intentionally untouched); live Google OAuth and Blob integrations; the standalone installed-tarball smoke script; manual light/dark visual review. Build chunk-size warnings are reported, not suppressed.

The pre-existing untracked `.pi/` settings are excluded from the commit and left unchanged. Stable files, services, database and ports 3001/5173 were not modified or used for verification.

## Files changed

Status relative to `f75a0ee`, including retained task 10 work. `A`: added, `M`: modified, `D`: deleted, `R`: renamed. This report is also added.

```text
M README.md
M cli/src/cli.test.ts
A cli/src/commands/project-members.test.ts
M cli/src/commands/projects.ts
M cli/src/commands/shares.ts
M cli/src/completion.ts
M cli/src/context.ts
M cli/src/run.ts
M docs/PLAN.md
M docs/cli/INSTALL.md
A docs/reports/11-project-members.md
M docs/specs/00-architecture.md
M docs/specs/04-permissions.md
M docs/specs/10-team-ownership.md
A drizzle/0009_fancy_namor.sql
A drizzle/0010_many_omega_red.sql
A drizzle/0011_align_project_member_constraints.sql
A drizzle/meta/0009_snapshot.json
A drizzle/meta/0010_snapshot.json
A drizzle/meta/0011_snapshot.json
M drizzle/meta/_journal.json
M e2e/clients-projects.spec.ts
M scripts/test-cli-tarball.ts
M server/src/app.ts
M server/src/auth.test.ts
M server/src/authz/items.ts
M server/src/authz/projects.ts
M server/src/authz/shares.ts
M server/src/authz/tokens.ts
R server/src/authz/users-groups.ts -> server/src/authz/users.ts
M server/src/cli.test.ts
M server/src/collaboration.test.ts
M server/src/core.test.ts
A server/src/db/project-members-migration.test.ts
M server/src/db/schema/auth.ts
M server/src/db/schema/core.ts
M server/src/db/schema/enums.ts
M server/src/db/schema/shares.ts
M server/src/lib/validation.ts
M server/src/permissions.test.ts
M server/src/routes/assets.test.ts
M server/src/routes/cli.ts
D server/src/routes/groups.ts
M server/src/routes/project-cover.test.ts
M server/src/routes/projects.ts
M server/src/routes/properties.test.ts
M server/src/routes/search.ts
M server/src/routes/settings.ts
M server/src/routes/users.ts
M server/src/search.test.ts
M server/src/services/auth.ts
D server/src/services/groups.ts
M server/src/services/notifications.ts
M server/src/services/projects.ts
M server/src/services/settings.ts
M server/src/services/shares.ts
M server/src/services/users.ts
A server/src/test/project-members.ts
M shared/src/auth.ts
M shared/src/projects.ts
M shared/src/search.ts
M shared/src/shares.ts
M web/src/features/assets/assets-tab.tsx
M web/src/features/assets/assets.test.tsx
M web/src/features/auth/auth.test.tsx
M web/src/features/auth/user-menu.tsx
M web/src/features/cli/cli.test.tsx
M web/src/features/dashboard/dashboard-page.test.tsx
M web/src/features/dashboard/dashboard-page.tsx
D web/src/features/groups/groups-page.test.tsx
D web/src/features/groups/groups-page.tsx
M web/src/features/projects/create-project-dialog.test.tsx
M web/src/features/projects/create-project-dialog.tsx
A web/src/features/projects/project-admin-actions.test.tsx
A web/src/features/projects/project-admin-actions.tsx
M web/src/features/projects/project-cover.test.tsx
M web/src/features/projects/project-detail-page.tsx
A web/src/features/projects/project-members.tsx
M web/src/features/projects/projects-page.tsx
A web/src/features/projects/use-project-members.ts
M web/src/features/projects/use-projects.ts
M web/src/features/shares/share-dialog.test.tsx
M web/src/features/shares/share-dialog.tsx
M web/src/features/users/users-page.tsx
M web/src/i18n/index.ts
M web/src/i18n/locales/en/assets.json
M web/src/i18n/locales/en/auth.json
M web/src/i18n/locales/en/common.json
D web/src/i18n/locales/en/groups.json
M web/src/i18n/locales/en/notes.json
M web/src/i18n/locales/en/projects.json
M web/src/i18n/locales/en/properties.json
M web/src/i18n/locales/en/shares.json
M web/src/i18n/locales/en/tasks.json
M web/src/i18n/namespaces.ts
M web/src/main.tsx
```
