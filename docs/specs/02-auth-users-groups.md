# 02 — Auth, users, groups, audit helper

Security-sensitive. Follow the spec literally; report any doubt.

## Data model (`server/src/db/schema/`)

- `users`: `id`, `email` (unique, stored trimmed + lowercase), `google_sub` text nullable unique, `name` nullable, `avatar_url` nullable, `role` enum(`admin`,`member`,`guest`), `status` enum(`invited`,`active`,`disabled`), `locale` text default `en`, `created_at`, `updated_at`, `last_login_at` nullable.
- `groups`: `id`, `name` (unique case-insensitive, 1..100), `description` nullable (≤ 500), `is_system` bool, `created_at`, `updated_at`.
- `group_members`: (`group_id`,`user_id`) PK, both cascade.
- `sessions`: `id` (sha256 hex of the cookie token), `user_id` (cascade), `created_at`, `expires_at`, `last_seen_at`.
- `audit_log`: `id`, `actor_id` nullable (→ users, restrict; null for system/failed-login events), `action` enum, `resource_type` text, `resource_id` uuid nullable, `meta` jsonb, `created_at`.
- Seed (idempotent migration): system group `Team` (`is_system = true`).

## Audit helper (`server/src/lib/audit.ts`)

`audit(tx, { actorId, action, resourceType, resourceId, meta })` inserts one row inside the caller's transaction. The action enum is declared now with every action of the project: `auth.login`, `auth.logout`, `user.invite`, `user.update`, `user.role_change`, `user.disable`, `user.enable`, `group.create`, `group.update`, `group.delete`, `group.members`, `project.create`, `project.update`, `project.delete`, `share.update`, `asset.upload`, `asset.link`, `asset.unlink`, `asset.delete`, `settings.update`. `meta` holds ids and changed field names only: never values, names of private items, tokens, cookies, codes, URLs or filenames. This task calls it for `auth.*`, `user.*`, `group.*`.

## Auth flow (Google SSO via `arctic`)

1. `GET /api/auth/google` → `generateState()` + `generateCodeVerifier()`, stored in httpOnly cookies (same Secure/SameSite/path as the session cookie, no Domain, 10 min), redirect to `Google.createAuthorizationURL(state, verifier, ['openid','email','profile'])`.
2. `GET /api/auth/google/callback` → reject missing/duplicate/mismatched `state`/`code` or missing verifier; `validateAuthorizationCode(code, verifier)` (direct server-to-Google exchange: the only trusted source of the ID token); `decodeIdToken()` then check `iss` ∈ {`https://accounts.google.com`, `accounts.google.com`}, `aud` = `GOOGLE_CLIENT_ID`, `exp` in the future, `sub` and `email` strings, `email_verified === true`. Clear flow cookies on success and failure. Provider errors map to fixed codes; never reflect provider messages.
3. Lookup by normalized email. No row → `/login?error=not_invited`; `disabled` → `/login?error=disabled`. No row is ever created here except the bootstrap admin.
4. `google_sub`: if null, set it now. If set and different from the token's `sub` → `/login?error=account_mismatch` (an email change is handled by the admin disabling the old row and inviting the new email).
5. First login of an `invited` user → `active`, fill `name`/`avatar_url`, set `last_login_at`; `admin`/`member` join `Team` in the same transaction.
6. Bootstrap: in one statement `INSERT … SELECT … WHERE NOT EXISTS (SELECT 1 FROM users)` create `INITIAL_ADMIN_EMAIL` as `admin`/`active` (then add to `Team`) only if the token email equals it and the table is empty.
7. Session: new random 32-byte token on every login (never reuse a pre-login token) → cookie `prismage_session` (httpOnly, SameSite=Lax, Secure when `APP_URL` is https, path `/`, 30 days). DB stores only sha256. Sliding expiry: refresh `last_seen_at`/`expires_at` and the cookie together, at most once per hour. Every authenticated request checks expiry and that the user is currently `active`.
8. `POST /api/auth/logout` deletes the session and cookie. `GET /api/auth/me` → `{ id, email, name, avatarUrl, role, locale }` or 401. Auth responses: `Cache-Control: no-store`.
9. CSRF: every non-GET/HEAD request must carry `X-Requested-With: prismage`; if an `Origin` header is present it must exactly equal the `APP_URL` origin; else 403. No exceptions (the Blob upload flow does not use completion callbacks). No credentialed CORS.
10. No OAuth nonce (PKCE + state + server-side exchange), no absolute session lifetime, no rate limiting (invite-only Google login).

## Users and status lifecycle

- Admin may: invite (`POST`, creates `invited`), change `role`, `name`, disable, enable. Enable restores `invited` if `last_login_at` is null, else `active`. `invited`/`active` cannot be set directly.
- Role change and disable delete the user's sessions in the same transaction.
- `Team` invariant (one service function): non-guest active users are in `Team` unless an admin removed them; role → `guest` removes from `Team`; `guest` → `member`/`admin` adds to `Team`; `PUT /api/groups/:id/members` on `Team` with a guest → 409 `GUEST_NOT_ALLOWED_IN_TEAM`.
- Last-admin guard: demoting or disabling the last active admin → 409 `LAST_ADMIN`; implemented in a transaction with `SELECT … FOR UPDATE` on admin rows.

## API (session required unless noted)

- `GET /api/users` [admin: all fields of all users; member: `id, name, email, avatarUrl` of active users; guest: 403].
- `POST /api/users` [admin] `{ email, role }` → 201; duplicate email → 409.
- `PATCH /api/users/:id` [admin] `{ role?, name?, disabled?: boolean }`.
- `PATCH /api/users/me` [any] `{ locale?, name? }` (separate schema; never accepts role/status/email). Register `me` before `:id`.
- `GET /api/groups` [admin: all with member counts; member: all groups `id, name`; guest: 403].
- `GET /api/groups/:id` [admin] with members.
- `POST /api/groups` [admin] `{ name, description? }`; `PATCH /api/groups/:id` [admin] (409 if `is_system` and name changes); `DELETE /api/groups/:id` [admin] (409 `GROUP_IN_USE` if `is_system` or referenced by a project — the project check is added in task 03); `PUT /api/groups/:id/members` [admin] `{ userIds }` replaces membership.

## Web

- `/login`: "Sign in with Google" button, error message mapped from `error` via i18n.
- Auth bootstrap: react-query `me` query; unauthenticated → `/login`; `ProtectedRoute`. Clear the whole query cache on logout or 401.
- `/admin/users` (admin): users table, invite dialog, role select, disable/enable.
- `/admin/groups` (admin): list, create/edit dialog, member multi-select.
- Header user menu (name, avatar, logout). Admin links shown only to admins (convenience; server enforces).
- Namespaces `auth`, `users`, `groups`, `common`. Every mutation sends `X-Requested-With: prismage` (one fetch helper).

## Tests (real test DB; Google mocked at the `arctic` boundary)

- Callback: not invited; invited → active + Team; unverified email; bad `iss`/`aud`/`exp`; wrong/missing state or verifier; `sub` mismatch; bootstrap only on empty table with matching email; disabled.
- Session: cookie flags, expired rejected, logout invalidates, role change/disable invalidates, disabled user rejected at request time.
- CSRF: missing header 403, foreign Origin 403, valid header without Origin passes.
- Matrix: every endpoint × {admin, member, guest, anonymous} gives the specified status.
- Last-admin guard; Team invariant on role changes and member replacement; audit rows written for each audited action with no secrets in `meta`.

## Acceptance criteria

- With real Google credentials (maintainer provides them in `.env.local`; never commit or invent any) login works locally; mocked tests pass.
- Only `/api/health` and the auth flow are reachable without a session.
- Session tokens never stored or logged in clear.
- Standard checks pass; commit `feat(auth): google sso, users, groups, audit`.

## Needs from the maintainer (report, do not block)

Google OAuth client with redirect URI `http://localhost:5173/api/auth/google/callback`, plus `INITIAL_ADMIN_EMAIL`, in `.env.local`.
