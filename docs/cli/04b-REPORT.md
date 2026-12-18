# Task 04b implementation report

Base: `main` at `b601e73` (including the approved bearer-only self-revocation decision).
Commit message: `feat(cli): api tokens, device login and cli`.

## Implemented

1. Hashed, expiring personal tokens; current-role/status bearer authentication; read/write scopes; ambiguous-auth rejection; cookie-only token administration and OAuth; hourly last-use updates; transactional lifecycle revocation and secret-free audit.
2. Device issuance, session-only metadata/approval/denial, polling/backoff, expiry, one-time redemption and guest exclusion. `POST /api/cli/logout` accepts only the presented bearer token, no cookies/body, and self-revokes both read and write tokens with audit.
3. Dependency-free published ESM CLI, private profile configuration, environment overrides, stdin token login, device login, all specified command groups, JSON/human output, exit codes, confirmations, version warnings and four completion generators. Shared validators/types are bundled using the already-installed esbuild.
4. Translatable token settings and activation pages; guest route/menu hiding; public `/cli` installation page, guide and download. Copy ID actions on project/client details and admin users/groups, with monochrome icon buttons, tooltips, clipboard writes, toasts and monospace IDs.
5. Generated migration, automated server/web/CLI tests, and a repeatable installed-tarball/Chromium smoke test. Auth-cache notifications were narrowed to auth data/entry changes to remove React render warnings found by the browser test; the final browser run is clean.

## Commands and results

All final standard checks passed, in the requested order:

```sh
npm run typecheck && npm run lint && npm test && npm run build
```

Native output lines, copied verbatim (typecheck and ESLint emit no separate success summary; both exited 0):

```text
> npm run typecheck -w shared && npm run typecheck -w server && npm run typecheck -w web && npm run typecheck -w cli
> eslint .
 Test Files  18 passed (18)
      Tests  260 passed (260)
CLI bundled and packed: web/public/cli/prismage-cli.tgz
✓ 2475 modules transformed.
✓ built in 821ms
```

Build warning, not a failure:

```text
(!) Some chunks are larger than 500 kB after minification. Consider:
```

Additional verification:

- `npm install --package-lock-only --ignore-scripts --offline`: workspace metadata only; no new third-party packages or dependency-version changes. The published CLI has no runtime dependencies.
- `npm run db:generate`: generated `drizzle/0004_tense_lethal_legion.sql`; subsequent check: `No schema changes, nothing to migrate 😴`.
- `npm run db:migrate`: applied to dev database `prismage` and separately to `prismage_test` using `DATABASE_URL_TEST` as the migration URL. Both reported `Migrations applied.`. Standard tests migrate the test database again before execution.
- `node --env-file=.env.local --import tsx scripts/test-cli-tarball.ts`: passed on Linux with Node `v22.23.4`. The test installs the actual HTTP-served tarball into a temporary npm prefix, runs outside the repository, feeds a write token on stdin, creates a project, lists JSON and compares results with the session-authenticated API. It also uses the installed binary's real device polling, approves in Chromium, verifies identity, logs out read/write tokens and checks the web Copy ID clipboard/toast.
- Targeted server/web/CLI Vitest runs, formatting of changed source/docs, and `git diff --check`: passed. No TODO/FIXME remains in the new implementation.

Installed-tarball smoke output, verbatim:

```text
Tarball E2E PASS: HTTP install into temp prefix, version, login --with-token, projects create, projects list --json, web/API parity.
Tarball E2E PASS: real Chromium device approval, installed CLI polling, whoami, read/write logout, web Copy ID clipboard/toast.
```

The smoke test uses only `prismage_test`, ephemeral API/web ports, direct DB session fixtures, and temporary config/install directories. It closes its own browser/servers and removes only its own fixtures/directories. No session-minting HTTP endpoint was added.

## Deviations and implementation details

No deviation from the approved guest, bearer, scope, self-revocation, migration, dependency or UI requirements.

- Added session-only `GET /api/cli/device?userCode=...` to supply approval metadata. Requested scope/days are included in the verification URL and displayed as editable choices; only the session-authenticated approval determines the issued token. Plaintext tokens are generated at one-time redemption, never persisted for later retrieval.
- Added `clients update --no-archived` as the restoration counterpart within the specified update command. Changing a config profile's origin drops its old credential; overriding an origin never silently forwards a saved token to another server.
- Shell completion intentionally covers top-level commands/global flags; the limit and upgrade condition are documented in code and the guide.
- Generated CLI binaries/tarballs and the served guide copy are ignored build artifacts. `npm run build` creates them before Vite copies public files into the deployment output. The committed source guide is `docs/cli/INSTALL.md`.

## NOT VERIFIED

### Deployment and account integration

1. Real external Google SSO/provider callbacks: mocked in Vitest; Chromium uses a directly inserted session fixture. Safe local activation redirects are tested, including rejection of external targets.
2. Vercel deployment/rewrite behavior, production HTTPS/CDN download, external proxies and certificate environments. No deployment or Vercel commands were run.
3. A completely fresh operating-system installation following only the guide. The actual tarball was verified on Node 22 in a clean temporary npm prefix/config and working directory, not a newly provisioned machine.

### Platform and visual coverage

1. Native Windows/macOS behavior and real automatic browser launching (`rundll32`, `open`, `xdg-open`). Launch invocation is unit-tested; the installed-binary smoke uses `--no-browser` and opens Chromium explicitly.
2. Loading the generated completion scripts into real Bash, Zsh, Fish and PowerShell sessions; generation is unit-tested for all four.
3. Exhaustive manual light/dark, mobile and assistive-technology visual review. Browser activation and Copy ID are exercised; all four required Copy ID locations and guest hiding are covered by web tests.

## Safety and repository state

Worked on `main` in this checkout, using the existing repository identity without changes or attribution trailers. No push, sudo, apt, Vercel commands, pattern-based process kills, stable service/port use or stable database access. Dev DB changes are the requested migration only; test fixtures are confined to `prismage_test`. The existing untracked `.pi/` directory is excluded from the commit.

## Files created/changed

### Workspace, CLI and verification

```text
.gitignore
package.json
package-lock.json
vitest.config.ts
cli/build.mjs
cli/package.json
cli/tsconfig.json
cli/vitest.config.ts
cli/src/index.ts
cli/src/run.ts
cli/src/config.ts
cli/src/context.ts
cli/src/validation.ts
cli/src/completion.ts
cli/src/commands/index.ts
cli/src/commands/auth.ts
cli/src/commands/projects.ts
cli/src/commands/clients.ts
cli/src/commands/shares.ts
cli/src/cli.test.ts
scripts/test-cli-tarball.ts
```

### Shared contract, backend and migration

```text
shared/src/auth.ts
shared/src/cli.ts
shared/src/index.ts
server/src/app.ts
server/src/auth.test.ts
server/src/cli.test.ts
server/src/authz/tokens.ts
server/src/db/schema/auth.ts
server/src/db/schema/cli.ts
server/src/db/schema/enums.ts
server/src/db/schema/index.ts
server/src/lib/audit.ts
server/src/lib/session.ts
server/src/routes/auth.ts
server/src/routes/cli.ts
server/src/services/device.ts
server/src/services/tokens.ts
server/src/services/users.ts
drizzle/0004_tense_lethal_legion.sql
drizzle/meta/0004_snapshot.json
drizzle/meta/_journal.json
```

### Web UI, localization and documentation

```text
web/src/main.tsx
web/src/components/copy-id.tsx
web/src/features/auth/login-page.tsx
web/src/features/auth/protected-route.tsx
web/src/features/auth/use-me.ts
web/src/features/auth/user-menu.tsx
web/src/features/cli/activate-page.tsx
web/src/features/cli/install-page.tsx
web/src/features/cli/tokens-page.tsx
web/src/features/cli/cli.test.tsx
web/src/features/projects/project-detail-page.tsx
web/src/features/clients/client-detail-page.tsx
web/src/features/users/users-page.tsx
web/src/features/groups/groups-page.tsx
web/src/i18n/index.ts
web/src/i18n/namespaces.ts
web/src/i18n/locales/en/common.json
web/src/i18n/locales/en/cli.json
docs/cli/INSTALL.md
docs/cli/04b-REPORT.md
```
