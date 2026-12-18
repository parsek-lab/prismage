# 04 — Permissions

Security-critical. Authorization lives only in `server/src/authz`. [16-teams.md](16-teams.md) replaces project members and item shares; this file describes the current model.

## Model

- `users.is_admin`: boolean, non-null, default false. No role enum, members/guests distinction or guest-specific caps. Disabled users have no access; sessions and bearer credentials require an active user.
- `teams`, `team_members`, `project_teams` and `item_teams`, plus `team_override` on `tasks`, `properties`, `project_assets` and `notes`: see [16-teams.md](16-teams.md). `item_teams` is polymorphic with no foreign key on `resource_id`, so every item delete clears its rows.
- No groups, personal project owner, project members, item shares or visibility. Creation actors remain in audit only.

## Project access

| Who | Level |
|---|---|
| Active user in one or more of the project's teams, including an admin | Highest `project_teams.level` among those teams |
| Any other user, including an admin | None (404) |
| Disabled user | None (sessions/bearer requests return 401) |

- Every active user can read/edit clients, create clients and use the CLI/API tokens. Creating a project needs a team: 403 `FORBIDDEN` otherwise; the chosen teams must be the creator's own (400 `INVALID_REFERENCE`) and default to all of them at `write`.
- Project fields (name, description, status, clients), cover and team changes require `write`. `read` grants no project mutations or item creation.
- Project deletion requires the admin flag plus project read: a normal user with access gets 403; an admin with no access gets 404. An admin at `read` may delete, but cannot edit project fields/teams through normal project routes.
- Team replacement locks the project row, rechecks authorization, validates existing unique ids, replaces atomically, deletes the `item_teams` rows of removed teams for that project, updates the timestamp, notifies newly added users except the actor and audits `project.teams` with team ids only. An empty list is 400 `VALIDATION_ERROR`. Admins do not retain implicit access.

## Admin-only operations and recovery

- `isAdmin` authorizes user and team management, upload-settings changes, audit, project deletion and administrative project inventory/access recovery. Read-only upload configuration remains available to active users for the upload UI.
- Last-admin guard: at least one active admin must remain; invited/disabled admins do not count. Changing the admin flag or disabling an account revokes its sessions and tokens transactionally.
- `GET /api/admin/projects`: admin flag required, regardless of team. Lists all projects under the shared 200-row list cap, including orphan projects, with id, name, description, status, clients, timestamps and teams. Never returns items or cover/link/asset identifiers. Audits `project.admin_list` with returned project ids in the same transaction.
- `PUT /api/admin/projects/:id/teams` `{ teams: [{ teamId, level? }] }`: admin flag required, no project access required. Same locking, validation, notifications and audit as normal team replacement. Returns the updated teams; never returns items. Missing project returns 404.
- There are no administrative project-content routes. To open a project, an admin first joins one of its teams. Item overrides still apply after recovery.
- Non-admin callers get 403 on administrative endpoints. Unauthenticated/disabled callers get 401. Server authorization never reads UI admin mode or browser storage.

## Items (tasks, properties, asset links, notes)

| Item | Read | Edit / delete / change teams |
|---|---|---|
| Inherited (`team_override = false`) | project ≥ `read` | project `write`, or creator with project access |
| Override (`team_override = true`) | project ≥ `read` **and** (creator or a listed team) | project ≥ `read` **and** (creator or a listed team at `write`) |
| Create item | — | project `write` |

- Project access is always required, including for creators. An override may exceed the project level: a team at project `read` listed at `write` can edit that item.
- An override with no teams is personal to its creator. Every listed team must be one of the project's (400 `INVALID_REFERENCE`).
- Admins get no bypass. Unreadable → 404; readable but action denied → 403. Deleting an item or project removes its `item_teams` rows. Audited mutations use `audit(tx, ...)` in the same transaction; override changes audit `item.teams` with team ids only.
- Any user who can read a task may change their own subscription; changing someone else's requires item `write`, and the target must be able to read the task (else 400 `INVALID_REFERENCE`). Subscriber lists and status notifications recheck access per subscriber in SQL. Creating a task subscribes creator and assignee; reassignment adds the new assignee without removing the previous one. Status notifications exclude the actor and users who lost access. Attached links/assets remain protected by `409 ASSET_IN_USE`.
- The assignee must be able to read the task (409 `ASSIGNEE_CANNOT_READ`), including after an override change.
- An asset's uploader keeps read access to the asset itself, for delete rules, even with no link they can read. Project covers, `linkedProjectIds`, task attachments and `ASSET_IN_USE` task ids are filtered per reader.

## Interface

```ts
projectLevel(user, projectId): Promise<'none'|'read'|'write'>
canProject(user, projectId, action: 'read'|'write'): Promise<boolean>
visibleProjectsFilter(user): SQL
adminProjectsFilter(user): SQL // metadata/teams only; requires admin flag
itemFilter(user, resourceType, cols): SQL
itemAccessFilter(userRef, resourceType, cols, action): SQL // userRef may be a column, for per-recipient checks
canItem(user, resourceType, itemId, action: 'read'|'write'): Promise<boolean>
deleteItemTeamsFor(tx, resourceType, ids: string[]): Promise<void>
deleteProjectItemTeams(tx, projectId, teamIds?): Promise<void>
```

- Column references support aliased tables. Correlated SQL `EXISTS` predicates apply before DISTINCT/ranking/LIMIT in lists, details, counts, search, suggestions and notifications. No JS authorization post-filtering.

## API

- `POST /api/projects` accepts optional `teams: [{ teamId, level? }]`. Omitted levels mean `write`.
- `GET /api/projects/:id/teams` requires project `read`; returns `{ items: [{ id, name, level }] }`.
- `PUT /api/projects/:id/teams` `{ teams: [...] }` requires project `write`.
- `GET /api/teams[?mine=true]` is available to all active users: id and name only.
- `GET|POST /api/admin/teams`, `PATCH|DELETE /api/admin/teams/:id`, `PUT /api/admin/teams/:id/members` are admin-only and audited. Deleting a team used by a project is 409 `CONFLICT`.
- Item `PATCH` routes accept `teams`: `null` inherits, `[]` is personal, a list is an override. Items are created inherited. Item DTOs return `teamOverride` and `teams`.
- `GET /api/admin/users` is admin-only and supplies the CLI `users list` inventory. The active-user picker remains separate.
- `GET /api/users` is available to all active users: normal callers receive active users only (id, name, email, isAdmin, avatar). Admins receive the full user-administration DTO; pickers select active users only. Invites use `{ email, isAdmin }`; user updates accept `isAdmin`, not `role`. Me/user DTOs expose `isAdmin` instead of `role`.
- Project detail returns `myLevel` (`read` or `write`). Authenticated responses are `no-store`.

## Web admin mode and access UI

- Account menu: **Admin mode** checkbox toggle only when `isAdmin` is true; stored under `prismage.adminMode` in localStorage, per browser, off by default. A saved preference never enables admin UI for a normal user.
- Mode off: admin navigation/actions hidden; all `/admin/*` routes redirect to `/`.
- Mode on: Admin navigation contains Users, Teams, Projects, Upload settings and Audit; readable project pages show Delete project. A full-width, 1 px bordered `accent` banner below the header says **Admin mode**, with **Exit admin mode**. Exiting on an admin route redirects immediately.
- The create dialog selects all the user's teams at `write`; a user with no team sees an explanation instead of the action.
- One team access control serves the project Edit modal and item edit forms (see [16-teams.md](16-teams.md)). Admin Projects lists metadata/teams without linking to items and permits access recovery.
- User administration uses an Admin checkbox for invites/updates. No role controls or guest restrictions remain. UI strings use i18n and existing design-system components/tokens.

## CLI

- Repeated `--team <teamId>[:read|write]` defaults to `write`. `projects teams <id>` and `projects teams set <id> --team ...` use normal project permissions; set requires at least one team.
- `--teams <teamId>[:level]...` and `--inherit-teams` on item update commands.
- `teams list`, `admin teams list|create|rename|delete|members set`, `admin projects list` and `admin projects teams set <id> --team ...`. `users list` shows the `admin` column instead of roles. No role output/flags, groups, member, share or owner options.
- Every active account can obtain tokens/use the CLI. Token scope can narrow, never expand current permissions. Web admin mode is irrelevant to CLI/API authorization.

## Migration and historical audit

- Applied migrations `0009`–`0011` remain unchanged. `0010` materialized old team/project grants and item group shares; `0011` aligned foreign-key names. Their migration regression test stops at `0011`.
- New migration `0012` adds `is_admin`, copies `role = 'admin'` to true and other roles to false before dropping the legacy role column/type. All user rows and unrelated fields remain intact.
- `0012` converts membership `manage` to `write`, keeps `read`/`write` and timestamps unchanged, and recreates only the level enum without `manage`. It does not invent memberships for previously unlisted admins: the new explicit-access rule applies to them too.
- Existing audit rows/labels remain valid verbatim. `user.role_change`, `project.members`, `share.update` and historical group actions are read-only; new writes use `user.admin_change`, `project.admin_list`, `project.teams`, `item.teams` and `team.*`.
- The teams migration `0020` seeds Terotero and Robots, gives Terotero `write` on every project, drops `project_members`, `shares` and `notes.visibility`, and keeps historical audit rows. Private notes become inherited.

## Tests and acceptance

- Migrations seed the old schema and check flags, levels, timestamps, unrelated fields, defaults, teams and historical audits. No database is dropped or recreated.
- Project and item matrix: see [16-teams.md](16-teams.md#tests). Also disabled users, revocation, notifications, auditing and audit rollback.
- Administrative endpoints enforce the flag, list orphan metadata/teams without items and recover access transactionally. The last-active-admin guard and session/token revocation remain covered.
- Web covers admin toggle/default/persistence/banner/routes, hidden admin UI, the team control, the Teams page, recovery, errors and admin checkboxes. CLI covers defaults, admin commands, admin output and rejection of removed levels/flags.
- Standard checks: `npm run typecheck && npm run lint && npm test && npm run build`.
