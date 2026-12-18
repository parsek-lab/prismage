# 04b — Command-line client (CLI) and API tokens

Runs right after task 04, in the sequential spine (before the 05/06/07 parallel group). Users install the CLI on their own machines and use it against the deployed app (or a local instance) with the same permissions they have in the web UI.

## Authentication model

### Personal access tokens

- Table `api_tokens`: `id`, `user_id` (cascade), `name` (1..100), `token_hash` (sha256 hex, unique), `prefix` (first 8 chars after `pmg_`, for display), `scope` enum(`read`,`write`), `created_at`, `expires_at` (not null), `last_used_at` nullable, `revoked_at` nullable.
- Token format: `pmg_` + 43 chars base64url of 32 random bytes. Only the hash is stored; the plain token is shown once.
- Expiry: default 90 days, max 365 days. Expired or revoked tokens → 401.
- Request auth: `Authorization: Bearer pmg_...`. The token acts as its user with that user's current role and status (disabled user → 401). `read` scope: only GET/HEAD; any other method → 403 `INSUFFICIENT_SCOPE`. `write`: everything the user can do.
- A request carrying both a session cookie and a bearer token → 400 `AMBIGUOUS_AUTH`. Bearer requests skip the CSRF check (no cookies involved); cookie requests keep it unchanged.
- `last_used_at` updated at most once per hour per token.
- The OAuth routes (`/api/auth/google*`) and token-management routes below never accept bearer tokens (a token cannot mint or list tokens).
- Self-revocation exception: `POST /api/cli/logout` accepts only a bearer token (no cookie, no body) and revokes exactly the presented token, for both `read` and `write` scope (revoking only removes access). 204; audit `auth.token_revoke`. `prismage logout` calls it.
- Guests never use the CLI or API tokens (maintainer decision, 2026-11-06): a guest gets 403 `FORBIDDEN` on `POST /api/tokens`, `GET /api/tokens` and `POST /api/cli/device/approve`; a bearer token whose user is (now) a guest → 401. Changing a user's role to guest revokes their tokens (already covered by "role change revokes"). The web UI hides `/settings/tokens`, the user-menu link and `/cli/activate` approval for guests (the server check is the real guard).

### Device login (`prismage login`)

Own implementation modeled on the OAuth device flow (RFC 8628):

1. `POST /api/cli/device` (no auth) `{ clientName }` → `{ deviceCode, userCode, verificationUri, verificationUriComplete, interval: 5, expiresIn: 600 }`. `deviceCode`: 32 random bytes, stored hashed. `userCode`: 8 chars from `BCDFGHJKLMNPQRSTVWXZ` shown as `XXXX-XXXX`.
2. The CLI prints the code and opens `verificationUriComplete` (`<APP_URL>/cli/activate?code=XXXX-XXXX`) in the browser; if it cannot open a browser it just prints the URL.
3. `/cli/activate` (web page, session required; redirects through `/login` if needed): shows the client name, request time, requested scope and token lifetime, and asks to confirm the code. "Approve" → `POST /api/cli/device/approve` (session + CSRF) `{ userCode, scope, expiresInDays }`; "Deny" → `POST /api/cli/device/deny`.
4. The CLI polls `POST /api/cli/token` `{ deviceCode }` every `interval` seconds: `authorization_pending`, `slow_down` (polling faster than the interval: add 5 s), `access_denied`, `expired_token`, or success `{ token, expiresAt, scope, user: { email, name } }`. On success the approval creates an `api_tokens` row named `CLI on <clientName>` and the device request is consumed (one-time).
- Device requests table: `cli_device_requests`: `id`, `device_code_hash` unique, `user_code` unique, `client_name`, `status` enum(`pending`,`approved`,`denied`,`consumed`), `user_id` nullable, `scope`, `expires_in_days`, `created_at`, `expires_at`, `last_polled_at`.
- Unknown/expired codes give the same error regardless of existence. User codes are compared case-insensitively, ignoring the dash.

### Token management (web, session only)

- `GET /api/tokens` (own tokens: id, name, prefix, scope, createdAt, expiresAt, lastUsedAt, revokedAt), `POST /api/tokens` `{ name, scope, expiresInDays }` → 201 with the plain token once, `DELETE /api/tokens/:id` → revoke (204). Admins may list/revoke any user's tokens via `GET /api/users/:id/tokens` and `DELETE /api/users/:id/tokens/:tokenId`.
- Disabling a user or changing their role revokes their tokens in the same transaction (as sessions).
- Web page `/settings/tokens`: list, create dialog (shows the token once with a copy button and a warning), revoke. Link from the user menu.
- Audit actions (add to the enum with a migration): `auth.token_create`, `auth.token_revoke`, `auth.device_approve`. `meta`: token id, scope, expiry; never the token or codes.

## CLI

### Package

- New workspace `cli/` (package name `prismage-cli`, binary `prismage`), TypeScript compiled to ESM, Node ≥ 22.
- Runtime dependencies: none except `@vercel/blob` (needed later for asset upload). Use `node:util` `parseArgs`, global `fetch`, `node:readline` for prompts. Request/response types come from `shared` (bundled at build time, so the published package does not depend on the workspace).
- Distribution: `npm run build` produces `web/public/cli/prismage-cli.tgz` (via `npm pack` of the built CLI), so every deployment serves the CLI matching its API. Install with `npm install -g <APP_URL>/cli/prismage-cli.tgz`. `GET /api/cli/version` returns the server version; the CLI warns when it differs from its own.

### Configuration

- Config file: `$XDG_CONFIG_HOME/prismage/config.json` or `~/.config/prismage/config.json` (Linux/macOS), `%APPDATA%\prismage\config.json` (Windows). Created with mode 0600 (directory 0700); the CLI refuses to read a token from a file readable by others on POSIX and says how to fix it.
- Profiles: `{ "current": "default", "profiles": { "default": { "url": "...", "token": "pmg_...", "email": "..." } } }`. `--profile <name>` selects one.
- Environment overrides: `PRISMAGE_URL`, `PRISMAGE_TOKEN` (for CI/scripts; take precedence over the file).
- URLs must be `https://`, except `http://localhost`, `http://127.0.0.1` and `http://[::1]`.
- Tokens are never printed, logged or passed on the command line except `prismage login --with-token`, which reads the token from stdin.

### Commands (this task)

```
prismage login [--url <url>] [--scope read|write] [--days <n>] [--with-token] [--no-browser]
prismage logout                      # revokes the token server-side, then removes it locally
prismage whoami
prismage config list | use <profile> | set-url <url>
prismage projects list [--status <s>] [--client <id>] [--q <text>]
prismage projects show <id>
prismage projects create --name <n> [--description <d>] [--status <s>] [--team <groupId>] [--client <id>...]
prismage projects update <id> [--name ...] [--status ...] [--owner <userId>] [--client <id>...]
prismage projects delete <id> [--yes]
prismage clients list [--q <text>] [--archived] | show <id> | create --name <n> [--notes <t>] | update <id> [...]
prismage shares get <resourceType> <resourceId>
prismage shares set <resourceType> <resourceId> --user <id>:<read|write>... --group <id>:<read|write>...
prismage users list | groups list     # where the role allows it
prismage completion bash|zsh|fish|powershell
```

- Global flags: `--json` (machine output: exactly the API JSON on stdout), `--profile`, `--url`, `--verbose` (request method/path/status on stderr, never headers), `--help`, `--version`.
- Human output: aligned tables / key-value blocks, no colors when stdout is not a TTY or `NO_COLOR` is set.
- Exit codes: 0 ok, 1 generic error, 2 usage error, 3 not authenticated (401), 4 forbidden (403), 5 not found (404), 6 conflict/validation (409/400).
- Destructive commands ask for confirmation unless `--yes`; in non-TTY without `--yes` they fail with exit 2.
- Errors print the API error code and a short English message; `--json` prints the error envelope on stderr.

### Later features

Each later feature task adds its commands in `cli/src/commands/<feature>.ts` (one registration line in the CLI command list, a seam like the others): properties (05), assets incl. `upload`/`download`/`link` (06), notes/tasks/notifications (07), search (08), cover (06b). The installation guide gets a section per feature.

### Copy ID in the web UI

CLI commands take UUIDs, so the web UI exposes them (maintainer decision, 2026-11-06): the detail pages of project and client, and the rows of the admin users and groups lists, get a "Copy ID" action (icon button with tooltip and i18n `aria-label`, `navigator.clipboard.writeText`, a toast "ID copied"). The ID itself is shown in `font-mono` where there is room (detail pages). Guests see it too: IDs are not secret. Later feature tasks add the same action to their items (property, note, task, asset link).

## Installation guide

`docs/cli/INSTALL.md` (English), also served by the app at `/cli` as a simple page linking the tarball:

1. Requirements: Node.js ≥ 22 (how to check, where to get it on Windows/macOS/Linux); an admin or member account (guests cannot use the CLI).
2. Install: `npm install -g <APP_URL>/cli/prismage-cli.tgz`; verify with `prismage --version`. Update = same command; uninstall = `npm uninstall -g prismage-cli`.
3. First login: `prismage login --url <APP_URL>`; device code walk-through; headless option (create a token in `/settings/tokens`, then `prismage login --with-token < token.txt`).
4. Scopes and expiry; listing and revoking tokens in the web UI; what happens on role change/disable.
5. Configuration file location per OS, profiles, environment variables, `--json` for scripts, exit codes, shell completion.
6. Using a local/remote dev instance through an SSH tunnel (`http://localhost:5173`).
7. Troubleshooting: 401 (expired/revoked token), 403 scope, version mismatch warning, proxy/TLS errors, permissions on the config file.
8. Security notes: never share tokens, prefer `read` scope for automation, revoke lost tokens.

## Tests

- Server: token create/list/revoke; bearer auth on API routes; `read` scope blocks mutations; expired/revoked/disabled → 401; cookie+bearer → 400; bearer rejected on token-management and OAuth routes; CSRF still enforced for cookie requests; device flow happy path, deny, expiry, one-time use, `slow_down`, unknown code; role change/disable revokes tokens; guest cannot create/list tokens or approve a device request (403) and a guest's existing token → 401; audit rows without secrets.
- Web: "Copy ID" writes the ID to the clipboard (mocked) on project/client detail and admin users/groups; token settings link hidden for guests.
- CLI (Vitest, against an in-process server or mocked fetch): argument parsing, config file creation with 0600, env overrides, https rule, `--json` output, exit codes, confirmation prompt, `login --with-token` from stdin, device polling.
- One end-to-end run: build the tarball, install it into a temp prefix, `login --with-token`, `projects create`, `projects list --json`.

## Acceptance criteria

- From a clean machine with Node 22, following `docs/cli/INSTALL.md` only: install, `prismage login` (device flow approved in the browser), `prismage projects list` shows exactly what the web UI shows for that user.
- Standard checks pass; commit `feat(cli): api tokens, device login and cli`.
