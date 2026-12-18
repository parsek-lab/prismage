# 10 — Team ownership

**Superseded by [11-project-members.md](11-project-members.md).** Task 10 stopped mid-implementation. Keep its owner removal, admin-only project deletion and unchanged migration `0009`; discard team reassignment. The historical specification below is not the current permission model.

Maintainer decision (2026-11-06): a project has no personal owner; its team group owns it. Deleting a project and changing its team are admin-only.

## Changes

### Data

- Drop `projects.owner_id` (migration). Production has no data yet, so dropping the column is allowed.
- Remove `ownerId` / `owner` from all project DTOs, inputs, filters and sorts in `shared`, server, web and CLI (`--owner` flag removed from `prismage projects create|update`).
- Who created a project stays visible only in the audit log (`project.create` actor).

### Project level (replaces the table in `04-permissions.md`)

| Who | Level |
|---|---|
| role `admin` | `manage` |
| `member` in `team_group_id` | `manage` |
| `guest` in `team_group_id` | `read` |
| explicit project share (direct or via a group) | its `read`/`write` |
| anyone else | none (404) |

### Admin-only actions (even with `manage`)

- `DELETE /api/projects/:id` → non-admin with access: 403 `FORBIDDEN`; no access: 404.
- Changing `teamGroupId` on `PATCH /api/projects/:id` → non-admin: 403 `FORBIDDEN` (the other fields of the same request are not applied). Any existing group is allowed for admins. Audit `project.update` with field `teamGroupId`.
- At creation, members still choose among their own groups (default `Team`), admins among all groups (unchanged).

### Web

- Remove the owner column/field/filter everywhere.
- Project detail: admins see a "Change team" action (shadcn `Select` of all groups in a dialog, confirm button); non-admins see the team name only. "Delete project" visible to admins only.
- Projects list: team column instead of owner (if the list showed owner).

### CLI

- `prismage projects update <id> --team <groupId>` works for admins only (server enforces; CLI prints the 403 as usual).
- Update `docs/cli/INSTALL.md` (owner removed, team reassignment admin-only).

### Docs

- Update `docs/specs/04-permissions.md` project-level table and `docs/PLAN.md` decisions to match this spec.

## Tests

- Permission matrix: member in team → `manage` (edit fields, cover, shares); guest in team → read; admin → manage.
- Member with `manage` deleting → 403; admin deleting → 204; outsider → 404.
- Member changing `teamGroupId` → 403 and nothing changed; admin → 200, audited, the new team's members gain access and the old team's members lose it.
- No `ownerId` accepted (unknown field → 400) or returned.
- Web: Change team visible only to admins; Delete only to admins. CLI: `--owner` gone.

## Acceptance

Standard checks pass; commit `feat(projects): team ownership and admin team reassignment`.
