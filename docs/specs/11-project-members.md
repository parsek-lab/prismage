# 11 — Project members instead of groups

> **Superseded** by [16-teams.md](16-teams.md): project members and item shares no longer exist. Kept as history.

Maintainer decision (2026-11-06). It supersedes `10-team-ownership.md`, which was stopped mid-way. This task removes groups completely. Each project keeps an explicit list of users who can access it.

## Starting point

The checkout contains the **uncommitted** work of task 10:
- owner removed;
- delete restricted to admins;
- admin team reassignment;
- migration `0009_*`, already applied to the dev DB.

Keep the owner removal, the admin-only delete and migration 0009 as they are. Do not regenerate or edit 0009. Remove the team-reassignment parts. Put everything below in a new migration (0010+).

## Model

- **New table `project_members`:**
  - columns: `project_id` (cascade), `user_id` (restrict), `level` enum(`read`,`write`,`manage`), `created_at`;
  - primary key: (`project_id`, `user_id`).
- **Project level:**
  - `admin` has `manage` on every project, whether or not listed;
  - everyone else has their `project_members.level`; not listed means no access (404);
  - disabled users have no access.
- **Guests:** at most `write`. `manage` for a guest is 400 `VALIDATION_ERROR`.
- **Default level when adding a user:** `member` gets `manage`, `guest` gets `read`.
- **Who does what:**
  - Deleting a project is admin-only. A non-admin with access gets 403.
  - Managing the member list requires `manage` (admins and members with `manage`). Guests can never manage.
  - Item rules are unchanged:
    - a `team` item means "visible to project members". Keep the enum value `team`; the UI label becomes "Project";
    - private items work as before;
    - item shares go to **users only**.

## Removed

- **Database:**
  - tables `groups` and `group_members`;
  - `projects.team_group_id`;
  - project-level shares (`shares` rows with `resource_type = 'project'`);
  - group grantees: `grantee_type` disappears and `grantee_id` becomes a user id.
  - Adjust the `resource_type` enum only if needed, with the minimum change.
- **Code:**
  - the system group `Team` and its invariant;
  - groups routes, services, admin page, nav, i18n, CLI `groups` command and completion;
  - error codes `GROUP_IN_USE` and `GUEST_NOT_ALLOWED_IN_TEAM`;
  - group audit actions;
  - the project share dialog, replaced by the members UI below. The item share dialog stays, users only.
- **Audit:** add `project.members` to the audit enum. Remove the group actions. Recreating the enum type is fine, but existing `audit_log` rows with those actions must be converted or kept valid. Choose the minimal safe option and report it.

## Data migration (required: the maintainer's stable instance has real data)

In the migration, before dropping anything:
1. For every project, insert its team-group members: member/admin get `manage`, guest gets `read`. Admins may be skipped, since they always have `manage`.
2. Insert explicit project user shares at their `read`/`write` level. Group project shares expand to their group's members at the share's level. The highest level wins, and a guest is capped at `write`.
3. Turn item shares granted to a group into one share per group member, at the same permission, skipping duplicates.

Write the migration as plain SQL in the generated file and test it: seed groups, members and shares in the old schema, migrate, and assert the resulting rows.

## API

- `POST /api/projects` accepts optional `members: [{ userId, level }]`:
  - each user must be active, with no duplicates; guest levels are capped;
  - the creator, if not an admin, is always included with `manage` even when omitted;
  - if the field is omitted, the creator alone is the member.
- `GET /api/projects/:id/members` (project `read`) returns `{ items: [{ userId, name, email, role, level }] }`.
- `PUT /api/projects/:id/members` `{ members: [...] }` replaces the list atomically. It requires `manage`, uses the same validation, and audits `project.members` with user ids only.
- **User picker:** an endpoint usable by members and admins to list active users (id, name, email, role, avatar). Reuse the existing users list if its authorization already allows members; otherwise add the minimal read-only route.
- Notifications: the existing `project_shared` type is sent to users added to a project, excluding the actor.

## Web

- **Create project dialog:**
  - an "Access" list of all active users except admins, all **selected by default**, each with a level select showing that role's default;
  - the creator is shown checked and disabled;
  - a note says admins always have access.
- **Project detail:**
  - an "Access" panel lists the members and their levels;
  - users with `manage` can edit it: add users, change levels, remove users;
  - "Delete project" is shown only to admins.
- Remove the Groups page and nav entry, the team column, filters and selects, and the "Change team" action.
- Follow `docs/design-system/README.md`.

## CLI

- `prismage projects create ... [--member <userId>[:level]]... [--all-users]`.
- `prismage projects members <id>`.
- `prismage projects members set <id> --member <userId>[:level]...`.
- Remove `--team`, `--owner` and `groups`.
- Update `docs/cli/INSTALL.md`.

## Docs

Update `docs/specs/00-architecture.md` (roles), `docs/specs/04-permissions.md` (project-level table, user-only shares) and `docs/PLAN.md` decisions. Mark `10-team-ownership.md` as superseded by this spec.

## Tests

- **Permission matrix:**
  - admin unlisted has `manage`;
  - member listed at each level;
  - guest at `read`/`write`; guest `manage` is rejected;
  - unlisted member gets 404.
- Delete: a non-admin with `manage` gets 403; an admin gets 204.
- `PUT members`: requires `manage`, is audited, and removing a user revokes access immediately, including to their own items.
- Create with and without `members`; the creator is always included.
- **Data migration test:** as described above.
- Search and notifications still respect access.
- Web: the create dialog selects all users by default; the Access panel is editable only with `manage`; Delete is shown only to admins.
- CLI: the new flags.

## Acceptance

Standard checks pass. One commit: `feat(projects): project members replace groups`.
