# Task 12 — Access implementation and verification

Scope: section 12 of `docs/specs/12-14-access-project-tasks.md`, based on the decision in `0150be2` on `main`. Later maintainer spec-only commits through `54c1234` were preserved; section 12 was unchanged by them. Sections 13, 14 and the subsequently added section 15 are not implemented.

## Implemented

- Admin boolean replaces roles across storage, DTOs, auth, tokens, UI and CLI. Last-active-admin protection and transactional session/token revocation remain enforced.
- Explicit project `read`/`write` access for everyone, including admins. Omitted levels default to `write`; every creator is a write member. Existing private-item/share semantics are unchanged.
- Audited admin project metadata/access inventory and orphan-access recovery. Normal project/item endpoints have no admin bypass.
- Browser-persisted admin mode, off by default: account toggle, guarded routes/navigation/actions, full-width bordered accent banner and Exit action. User administration uses admin checkboxes.
- CLI admin commands, admin output column, active-user defaults, updated architecture/permissions/plan/installation docs and regression tests.

## Migration

`npm run db:migrate` applied `drizzle/0012_dizzy_silver_samurai.sql` to dev database `prismage`.

Before/after checks verified 4 user rows and 22 memberships, unchanged hashes of unrelated user fields, expected flag/level conversion, preserved membership timestamps, and unchanged row counts in 14 application tables. `manage` became `write`; `role = 'admin'` became `is_admin = true`. No automatic memberships were invented for unlisted admins.

Migration tests independently seeded the old schema and verified conversion, defaults, timestamps and historical audit preservation in isolated schemas in `prismage_test`. Applied migrations `0000`–`0011` were not changed. No database was dropped or recreated. Stable worktree, services, ports and database were not touched.

Historical `user.role_change` and group audit labels remain read-only so existing history stays valid. New audit writes reject them; current flag changes use `user.admin_change`. Administrative project reads use `project.admin_list`; both normal and administrative access replacements use `project.members` with user ids only.

`npm run db:generate` after the migration reported no schema changes.

## Standard checks

Executed successfully, exit 0:

```sh
npm run typecheck && npm run lint && npm test && npm run build
```

Typecheck passed in shared/server/web/CLI. ESLint passed without warnings/errors. These commands emit no explicit pass-summary lines.

Test/build summary lines, verbatim:

```text
 Test Files  43 passed (43)
      Tests  395 passed (395)
CLI bundled and packed: web/public/cli/prismage-cli.tgz
✓ 2964 modules transformed.
✓ built in 2.30s
```

Build warning, verbatim:

```text
(!) Some chunks are larger than 500 kB after minification. Consider:
```

No bundle splitting was added: it is outside task 12. Full standard-check output on this machine: `/tmp/prismage-access-standard-checks.log`.

## Browser and artifact verification

`npx playwright test --workers=1`, Chromium, exit 0. Summary line, verbatim:

```text
  4 passed (36.8s)
```

Coverage: admin mode defaults, toggle/persistence/exit, hidden admin UI and route redirects, server flag independent of UI mode, orphan-access recovery, private-item isolation, read/write UI, client/project creation and default selections. Both themes passed no-horizontal-page-overflow assertions at 320, 375, 768 and 1280 px.

Eight inventory/banner screenshots were generated under ignored `test-results/access-admin-inventory-and-f421a-s-at-320-375-768-and-1280px/`; the 320 px light and 1280 px dark screenshots were visually reviewed. Full browser output: `/tmp/prismage-access-playwright-final.log`.

The built CLI was checked with `--help` and `--version` (`0.1.0`); its archive contains the bundled executable and package manifest. `git diff --check` passed. Test servers were stopped; ports 3002/5174 were verified free afterward. Dependencies, lockfile, theme tokens and sections 13/14 were not changed.

## Deviations and limits

- Additive endpoint: `GET /api/admin/users` gives CLI `users list` a server-enforced admin-only inventory, while `/api/users` remains available as the active-user picker directory. Authorization remains in `server/src/authz`.
- Administrative lists follow the existing architecture's 200-row cap. Historical audit compatibility is retained read-only rather than deleting old audit labels or rows.
- No other scope deviations; no push, deployment commands, system package installation, new dependencies or Git identity/configuration changes.

## NOT VERIFIED

Production deployment/routing, live Google OAuth, live private Blob operations, Firefox/WebKit and installation of the generated CLI tarball were not exercised. OAuth/Blob boundaries are covered by the existing mocked tests; CLI source commands, bundle generation and built help/version were verified.

## Files changed (83)

### Backend and shared contracts

```text
server/src/auth.test.ts
server/src/authz/assets.ts
server/src/authz/items.ts
server/src/authz/projects.ts
server/src/authz/tokens.ts
server/src/authz/users.ts
server/src/cli.test.ts
server/src/collaboration.test.ts
server/src/core.test.ts
server/src/db/access-migration.test.ts
server/src/db/project-members-migration.test.ts
server/src/db/schema/auth.ts
server/src/db/schema/enums.ts
server/src/lib/session.ts
server/src/lib/validation.ts
server/src/permissions.test.ts
server/src/routes/assets.test.ts
server/src/routes/clients.ts
server/src/routes/project-cover.test.ts
server/src/routes/projects.ts
server/src/routes/properties.test.ts
server/src/routes/users.ts
server/src/search.test.ts
server/src/services/auth.ts
server/src/services/device.ts
server/src/services/projects.ts
server/src/services/tokens.ts
server/src/services/users.ts
server/src/test/project-members.ts
shared/src/auth.ts
shared/src/projects.ts
```

### Web

```text
web/src/components/app-layout.test.tsx
web/src/components/app-layout.tsx
web/src/features/assets/assets.test.tsx
web/src/features/auth/admin-mode.ts
web/src/features/auth/auth.test.tsx
web/src/features/auth/protected-route.tsx
web/src/features/auth/user-menu.tsx
web/src/features/cli/cli.test.tsx
web/src/features/notes/notes-tab.tsx
web/src/features/projects/admin-projects-page.test.tsx
web/src/features/projects/admin-projects-page.tsx
web/src/features/projects/create-project-dialog.test.tsx
web/src/features/projects/create-project-dialog.tsx
web/src/features/projects/project-admin-actions.test.tsx
web/src/features/projects/project-cover.test.tsx
web/src/features/projects/project-cover.tsx
web/src/features/projects/project-detail-page.tsx
web/src/features/projects/project-members.tsx
web/src/features/projects/use-project-members.ts
web/src/features/shares/share-dialog.test.tsx
web/src/features/shares/share-dialog.tsx
web/src/features/tasks/tasks-page.test.tsx
web/src/features/tasks/tasks-tab.tsx
web/src/features/tasks/use-tasks.ts
web/src/features/theme/theme.test.tsx
web/src/features/users/users-page.test.tsx
web/src/features/users/users-page.tsx
web/src/i18n/locales/en/auth.json
web/src/i18n/locales/en/cli.json
web/src/i18n/locales/en/projects.json
web/src/i18n/locales/en/users.json
web/src/main.tsx
```

### CLI

```text
cli/src/cli.test.ts
cli/src/commands/admin.ts
cli/src/commands/index.ts
cli/src/commands/project-members.test.ts
cli/src/commands/projects.ts
cli/src/completion.ts
cli/src/context.ts
cli/src/run.ts
```

### Migration and browser tooling

```text
drizzle/0012_dizzy_silver_samurai.sql
drizzle/meta/0012_snapshot.json
drizzle/meta/_journal.json
e2e/access.spec.ts
e2e/clients-projects.spec.ts
scripts/test-cli-tarball.ts
```

### Documentation

```text
README.md
docs/PLAN.md
docs/cli/INSTALL.md
docs/specs/00-architecture.md
docs/specs/04-permissions.md
docs/reports/12-access.md
```
