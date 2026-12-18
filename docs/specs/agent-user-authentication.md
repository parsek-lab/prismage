# Agent user: dedicated CLI identity authenticated by API token

Status: **revised engineering contract, implemented on branch
`feat/agent-user-impl`.** This revision supersedes `a78090c` (branch
`docs/agent-user-spec`, left untouched). Product behaviour is approved by the
maintainer (note `477116b8-f37e-465e-b235-dc3e2812bbce`); implementation is
authorized (note `b5e9fbcd-24d4-41d8-9318-3e893d5c4b5a`) under the coordinator's
binding constraints, which override the unsafe parts of `a78090c`:

- `a78090c` §10 relied on a one-time disable/revoke before a downgrade. That is
  **not** sufficient (coordinator blocker
  `5b72e304-aa5d-4018-868c-7507d4469462`): older code can later re-enable a
  never-logged-in identity to `invited`, write a password hash and open a
  browser session. It is replaced by **retained database invariants** (§5).
- `a78090c` §7 called older servers sharing the new database safe because
  response markers are opt-in. Markers only protect payload parsing, not
  identity or session security. Security for any build sharing the database
  comes from the database guards alone (§5, §9).

Related tasks: parent "implementare agent user"
(`bcd5db1d-58cb-4239-9530-00a54473811f`), specification "Agent user:
historical audit and authentication specification"
(`fedde539-4f6f-4901-a557-1e7fb6c37944`). History:
`docs/specs/agent-user-authentication-history.md` (unchanged from `a78090c`).
Base: `main` `d5af992`.

## 1. Approved product behaviour

| #  | Decision |
| -- | -------- |
| A1 | Model A: a service identity is a `users` row with `identity_kind = 'service'`, authenticating with the existing `pmg_…` bearer tokens and ordinary team ACL. |
| A2 | Any administrator manages service identities (create, rename, teams, disable/re-enable, issue/revoke tokens). |
| A3 | Service identities can be task assignees and mention recipients, subject to the ordinary ACL. |
| A4 | A visible "Agent" badge on actor surfaces. |
| A5 | Tokens: default 90 days, 1..365, never perpetual. |
| A6 | Deactivation only (no delete); immediate token revocation; history kept; reactivation is `active` and never restores tokens. |
| A7 | No personal/private team; access only through administrator-assigned normal teams. |
| A8 | Active at creation, no invitation; generated technical email is immutable; name is admin-editable. |

## 2. Engineering choices (resolved within A1–A8)

- **Creation**: `POST /api/users` accepts the legacy body `{ email, isAdmin }`
  (person, `invited`, unchanged) or `{ kind: 'service', name }`. Any admin
  session (cookie or bearer) may create, exactly like inviting a person; the
  response never contains a credential.
- **Issuance**: new `POST /api/users/:id/tokens`, `cookieOnly` +
  `requireAdmin`, body `createTokenSchema`, 201 `createdTokenSchema` (one-time
  reveal). Bearer is rejected twice (CSRF path regex and `cookieOnly`). Person
  or unknown target → 404; disabled service → 409 `CONFLICT`. Inventory and
  revocation reuse the existing cookie-only `GET`/`DELETE
  /api/users/:id/tokens*`. A bearer admin can therefore create a service
  identity but can never obtain its credential.
- **Generated email**: `service-<user id>@agents.invalid` (RFC 2606 reserved
  TLD).
- **Marker negotiation**: request header `X-Prismage-Identity-Kind: 1`
  (`IDENTITY_KIND_HEADER` in `shared`). Only then do responses carry
  `isService: boolean` on every public user object and `identityKind` on admin
  user objects. Without it every payload is byte-for-byte the previous shape,
  so old strict web bundles and older consumers keep parsing. Both fields are
  optional in the shared schemas. The flag is read from a per-request
  `AsyncLocalStorage` scope set by one app-level middleware; all user
  serialization goes through `publicUserDto`/`userDto`, which are the only
  emitters. `meSchema` and `/api/auth/me` are unchanged. The new web client and
  the new CLI always send the header.
- **CLI**: `users create-service --name <name>`; `users list` JSON carries
  `identityKind` (header sent). Token issuance has no CLI command (cookie-only
  explicit exception). Version `0.10.0`.

## 3. Lifecycle (application layer)

- Create: one transaction inserts `identity_kind='service'`, `status='active'`,
  `is_admin=false`, null `google_sub`/`password_hash`/`last_login_at`; audit
  `user.invite` with `fields: ['name', 'kind']`. The private-team trigger skips
  the row; no membership, no grant.
- Update (`PATCH /api/users/:id`, any admin): `name` and `teamIds` allowed;
  `isAdmin: true`, `email` (any change) and `password` → 400
  `VALIDATION_ERROR` before any write.
- Profile (`PATCH /api/users/me` with the agent's own token): locale/theme
  only; `name` → 403 `FORBIDDEN` (the name is admin-managed).
- Disable: existing path; status `disabled`, sessions/tokens/push revoked in the
  same transaction.
- Re-enable: `active` for a service identity (never `invited`); revoked tokens
  stay revoked; no team, no token.
- Login: Google login → `not_invited` before any write; password login → the
  generic 401; device approval/poll require an active **person**; maintenance
  `set-password` refuses non-person targets.

## 4. Credential and session inventory

| Path | Application guard | Database backstop (§5) |
| ---- | ----------------- | ---------------------- |
| Google login → `startSession` (`services/auth.ts`) | service → `not_invited` | `google_sub`/`last_login_at` must stay null; session insert rejected |
| Password login (`services/password-login.ts`) | service → generic 401 | `password_hash` must stay null; `last_login_at` null; session insert rejected |
| `createSession` (`lib/session.ts`) | only reached from logins above | `sessions` insert/update rejected for service owner |
| Device approve/deny (`services/device.ts:decideDevice`) | actor must be an active person (no service session exists) | `cli_device_requests.user_id` cannot reference a service |
| Device poll (`pollDevice`) | approved user must be an active person | same |
| `POST /api/tokens` (self, cookie) | unreachable without a session | token guard |
| `POST /api/users/:id/tokens` (new) | cookie-only admin, service target, active only | token insert requires active owner, expiry ≤ 366 days |
| Admin `PATCH /api/users/:id` | `isAdmin`/`email`/`password` rejected for service | `users_service_identity` check, immutable email/kind trigger |
| Re-enable | `active` for service | `status='invited'` forbidden; reactivation rejected while an unrevoked unexpired token exists |
| Maintenance `server/src/db/set-password.ts` | filters `identity_kind='person'`, message "No person account with this email" | `password_hash` must stay null |
| Push enrollment (`routes/push.ts`, cookie-only) | unreachable without a session | `push_subscriptions` insert/update rejected |
| Private team (`create_private_team` trigger) | trigger returns early for service | `teams.owner_id` cannot reference a service |
| Team membership (`setUserTeams`, admin team routes) | normal teams only (existing) | private team cannot exist |
| Bearer auth (`requireSession`) | existing: unrevoked, unexpired, owner `active` | — |
| Token revoke/logout | existing, immediate | revoked tokens cannot be un-revoked |

Rule: no path may give a service identity a session, password, Google binding,
admin flag, private team, device approval or push subscription, and the only
credential source is the cookie-only admin issuance.

## 5. Retained database invariants (migration `0039_service_identities`)

Enforced by Postgres for **every** writer: new server, the current
`d5af992` build, maintenance scripts, direct SQL. Kept across any supported
downgrade.

1. `users.identity_kind text not null default 'person'`, check
   `users_identity_kind` (`person|service`).
2. Check `users_service_identity`: a service row has `is_admin = false`,
   `password_hash`, `google_sub` and `last_login_at` null, `status <>
   'invited'`, and an email matching `^service-[0-9a-f-]{36}@agents\.invalid$`.
3. Trigger `users_identity_guard` (BEFORE UPDATE on `users`): `identity_kind`
   is immutable; a service email is immutable; a service row cannot leave
   `disabled` while it owns an unrevoked, unexpired token.
4. Trigger function `reject_service_owner(column)` (BEFORE INSERT OR UPDATE):
   `sessions.user_id`, `push_subscriptions.user_id`,
   `cli_device_requests.user_id`, `teams.owner_id` may not reference a service
   identity.
5. Trigger `api_tokens_service_guard` (BEFORE INSERT OR UPDATE on
   `api_tokens`): for a service owner the token row locks the owner row
   (`FOR SHARE`), requires it `active`, bounds `expires_at` to `now() + 366
   days` (one day of clock slack over the 365-day policy), and forbids clearing
   `revoked_at`.
6. `create_private_team()` returns early for service rows.

Effects on older legitimate code (current `main` behaviour): re-enable computes
`invited` for a never-logged-in identity → check violation, the row stays
`disabled`; admin password reset and `set-password` → check violation; any
login → `startSession` sets `last_login_at` → check violation and the session
insert is rejected; email change → trigger; `is_admin` → check. Older code
fails closed with a 500 instead of a clean 400, and nothing is written.

## 6. Contracts and compatibility

1. Legacy `POST /api/users` `{ email, isAdmin }` unchanged (CLI ≤ 0.9.0 and old
   web bundles).
2. No marker without the header, on every endpoint returning a user: admin and
   member user lists, mentionable list, tasks (assignee, creator), task
   assignee list, task filter options, notes and note filter options, assets
   (uploader), teams (owner, members), notifications (actor), user create/update
   responses.
3. `meSchema`, `/api/auth/me`, error codes and envelopes unchanged.
4. `GET`/`DELETE /api/users/:id/tokens*` unchanged; new `POST` additive.
5. CLI `0.10.0` in `cli/package.json`, `package-lock.json`
   (`packages.cli.version`) and `shared/src/cli.ts`; the update notice key is
   version-scoped and a regression test checks that a `0.9.0` dismissal does not
   hide it.

## 7. Evidence matrix (requirement → code → test)

| Requirement | Code | Test |
| ----------- | ---- | ---- |
| Creation admin-only, active, no private team, no token | `services/users.ts:inviteUser`, `routes/users.ts` | `server/src/service-identities.test.ts` "creates" |
| Legacy invite body | `shared/src/auth.ts:inviteUserSchema` | same file "legacy invite" |
| No team → no access; team ACL; admin creator gains nothing | `authz/projects.ts` (unchanged) | "team ACL" |
| Assignment and mentions | `services/tasks.ts`, `authz/users.ts:mentionableFilter` (unchanged) | "assignment and mentions" |
| Update guards (admin/email/password) | `updateUser` | "rejects credential fields" |
| Disable revokes; re-enable active; tokens never restored | `updateUser`, `services/tokens.ts` | "disable and reactivate" |
| Issuance cookie-only, admin-only, service-only, active-only, 1..365 | `routes/cli.ts`, `services/users.ts:issueServiceToken` | "issuance" |
| Disable vs issuance race | row locks + token trigger | "races" |
| Login/device/password guards | `services/auth.ts`, `password-login.ts`, `device.ts`, `db/set-password.ts` | "login paths" |
| Retained DB invariants vs old-style writes | migration `0039` | `server/src/db/service-identities-migration.test.ts` |
| Marker negotiation on every endpoint | `lib/identity-marker.ts`, `userDto`, `publicUserDto` | "marker negotiation" |
| Badge on actor surfaces, admin UI, i18n | `web/src/components/agent-badge.tsx`, users feature | web tests |
| CLI create-service, header, version, coverage, help, skill | `cli/src/commands/users.ts`, `cli/src/context.ts`, docs | CLI tests, distribution test |

## 8. Supported downgrade

Supported targets are builds whose database still has migration `0039`
(Drizzle never rolls migrations back). The guards above make every such build
fail closed for service identities. Before deploying a build older than this
feature, additionally disable service identities and revoke their tokens
(cookie admin UI) so they stop working with code that cannot render or manage
them; this is operational hygiene, not the security boundary. Dropping the
column, checks or triggers is a destructive, separately approved migration and
must first confirm that no service identity exists.

Not claimed: safety of an arbitrary older server whose database lacks the
guards, or of a writer that drops them; a server that predates `0039` cannot
run against a database containing service identities without the guards.

## 9. Not done / requires separate approval

- Running migration `0039` on any shared or production database (including the
  `prismage-terotero` instance) requires separate maintainer consent.
- No real service identity or token was created; tests use disposable local
  databases only.
