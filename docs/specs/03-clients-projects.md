# 03 — Clients and projects

Goal: central entities, CRUD, list/detail UI. Authz here uses a temporary implementation behind the interface below; task 04 completes it without changing callers. Not deployable before task 04.

## Data model

- `clients`: `id`, `name` (unique case-insensitive, 1..200), `notes` nullable (≤ 5000), `created_by` (restrict), `created_at`, `updated_at`, `archived_at` nullable.
- `projects`: `id`, `name` (1..200), `description` nullable (≤ 5000), `status` enum(`planned`,`active`,`on_hold`,`done`,`archived`) default `planned`, `owner_id` (restrict), `team_group_id` (restrict; default = `Team`), `created_at`, `updated_at`.
- `project_clients`: (`project_id`,`client_id`) PK, both cascade.

## authz interface (`server/src/authz/index.ts`)

```ts
type Action = 'read' | 'write' | 'manage';
canProject(user, projectId, action): Promise<boolean>
visibleProjectsFilter(user): SQL          // usable in where()
canCreateProject(user): boolean           // admin | member
visibleClientsFilter(user): SQL
canClient(user, clientId, action: 'read' | 'write'): Promise<boolean>
canCreateClient(user): boolean            // admin | member
```
Temporary rule (this task only): admin → `manage` on all; member → `manage` if owner, `write` if in `team_group_id`; guest → nothing. Clients: admin/member read and write all; guest none.

## API

- Clients: `GET /api/clients?q=&includeArchived=` (archived excluded by default), `POST /api/clients` [admin|member] `{ name, notes? }`, `GET /api/clients/:id` (with linked projects the caller can read), `PATCH /api/clients/:id` [admin|member] `{ name?, notes?, archived?: boolean }` (`archived` maps to `archived_at`). No delete.
- Projects: `GET /api/projects?status=&clientId=&q=` (always through `visibleProjectsFilter`), `POST /api/projects` [canCreateProject] `{ name, description?, status?, teamGroupId?, clientIds? }` → owner = caller, `teamGroupId` must be a group the caller belongs to (admin: any), `GET /api/projects/:id` (with clients the caller can read, owner, team group, `myLevel`), `PATCH /api/projects/:id` [`manage`] `{ name?, description?, status?, teamGroupId?, ownerId?, clientIds? }`, `DELETE /api/projects/:id` [`manage`] → 204.
- `ownerId` target must be an `active` `admin`/`member`; `teamGroupId` follows the create rule; `clientIds` must be readable by the caller; otherwise 400 `INVALID_REFERENCE` without revealing names. Project + links updated in one transaction.
- Status changes are `manage`-only.
- `DELETE /api/groups/:id` now also returns 409 `GROUP_IN_USE` when a project references the group.
- Audit: `project.create`, `project.update`, `project.delete`.

## Web

- `/projects` (default landing): list with status badge, client chips, filters (status, client, text), "New project" dialog (react-hook-form + zod). Empty state.
- `/projects/:id`: header (name, status select, owner, team group, clients add/remove; edit controls disabled unless `myLevel` = `manage`), tabs Properties/Assets/Notes/Tasks rendered disabled with i18n labels (the tab list is the registration seam for later features).
- `/clients` list + create/edit dialog; `/clients/:id` detail with linked projects.
- Navigation: Projects, Clients, Admin (admin only). Status labels `projects:status.<value>`.

## Tests

- Server: CRUD happy paths; validation; guest cannot create (403) or read (404); member cannot see another team's project (404); `manage` only for owner/admin; owner/team/client reference validation; delete removes `project_clients`; many-to-many both directions; group in use → 409; audit rows.
- Web: one component test for the create-project dialog; one Playwright flow (session inserted by the test process into the test DB, cookie set in the browser): create client → create project → see it in the list.

## Acceptance criteria

- Every route calls `authz`; no project or client query bypasses its filter.
- Standard checks pass; commit `feat(core): clients and projects`.
