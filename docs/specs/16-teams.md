# 16 — Teams

Maintainer decisions of 2026-11-07. Teams replace the project–user association and every other per-item permission. This overrides `11-project-members.md`, the access parts of `12-14-access-project-tasks.md` (project members, public tasks, assets and properties) and item shares in `04-permissions.md`. The data is fictitious, so drastic changes are fine.

## Model

- **New tables:**
  - `teams`: `id`, `name` (unique, 1..100), `created_at`;
  - `team_members`: `team_id` (cascade), `user_id` (cascade), primary key on both. A user belongs to zero or more teams;
  - `project_teams`: `project_id` (cascade), `team_id` (restrict), `level` (`read`/`write`), primary key on both;
  - `item_teams`: `resource_type` (`task`, `property`, `asset_link`, `note`), `resource_id`, `team_id` (restrict), `level`, primary key on the first three.
- **New column:** `team_override boolean not null default false` on `tasks`, `properties`, `project_assets` and `notes`.
- **Removed:**
  - `project_members`, `shares` and all their code;
  - `notes.visibility`, the `private` marker, `ShareDialog`, the share routes and CLI commands, `NOT_PRIVATE`;
  - the members picker, `--member`, `PUT /members`.

  Notes had no UI to become private, so nothing visible is lost.

## Access rules

- **Project level:** the highest level among the user's teams in `project_teams`. No team in common means no access (404). This holds for admins too.
- **Item level:** the user must first have project access. Then:
  - `team_override = false`: the item inherits the project level;
  - `team_override = true`: the highest level among the user's teams in `item_teams`; none means no access (404);
  - the item's creator always keeps `write` while they have project access. So an override with no teams is a personal item.
- **Override validation:** every team in an override must be one of the project's teams (400 `INVALID_REFERENCE`). Removing a team from a project also deletes its `item_teams` rows for that project, in the same transaction.
- **Who changes access:** project `write` for the project's teams; item `write` for an item's teams. Audited with ids only.
- **Unchanged:**
  - `ASSET_IN_USE`, delete-asset rules (uploader or admin), admin-only project delete, the admin flag;
  - the assignee must be able to read the task;
  - status notifications go only to subscribers who can still read the task.
- **Authorization** stays only in `server/src/authz`, as SQL filters. Search, lists, notifications, the dashboard and task attachments must all go through them.

## Creating projects

A user needs at least one team. They choose one or more of their own teams; all of them are selected by default, at `write`. A user with no team gets 403 `FORBIDDEN`, and the web hides the create action with an explanation. A project always keeps at least one team (400 `VALIDATION_ERROR`).

## Team management (admin only)

- `GET|POST /api/admin/teams`, `PATCH|DELETE /api/admin/teams/:id`, `PUT /api/admin/teams/:id/members`. All audited. Deleting a team used by a project is 409 `CONFLICT`.
- `GET /api/teams` for any user: id and name only, for pickers.
- `PUT /api/admin/projects/:id/teams` replaces `PUT /api/admin/projects/:id/members`. The admin projects list shows teams.
- Web: an Admin → Teams page in admin mode, with create, rename, delete and members, including agent users (removed by task 17). The Users page shows each user's teams.

## Team access control (web)

One shared component, used in the project Edit modal and in the edit forms of tasks, properties, assets and notes.

- **All teams or no team selected:** only a button with the matching label ("All teams", "No teams"). Clicking it shows the checkbox list.
- **Some teams selected:** the checkbox list is shown.
- Each checked team has a `read`/`write` select.
- **On an item:** "All teams" means inherit from the project (`team_override = false`). "No teams" means personal: only the creator. The list offers only the project's teams.
- **On a project:** "No teams" cannot be saved.
- An item with an override shows a small marker in its row, reusing the existing private marker's style.

## CLI

- `prismage teams list`.
- `prismage admin teams list|create|rename|delete|members set <id> --user <userId>...`.
- `prismage projects teams <id>` and `projects teams set <id> --team <teamId>[:read|write]...`; `projects create --team ...`.
- `--teams <teamId>[:level]...` and `--inherit-teams` on the item update commands.
- `admin projects` updated to match. Remove `--member`, `--all-users` and the `shares` commands. Update `docs/cli/INSTALL.md` and `docs/cli/AGENT.md` (task 17 later deleted `AGENT.md`).

## Migration

Plain SQL in the generated file, tested:

1. Create the teams **Terotero** and **Robots**.
2. Add every non-agent user to Terotero. Agent users go to Robots. (History: task 17 removed agent users; the Robots team is kept.)
3. Give Terotero `write` on every project, including projects with no members.
4. Drop the removed tables and columns. Private notes become inherited.

Production starts empty, so the seeded teams are harmless there.

## Docs

Update `00-architecture.md`, `04-permissions.md`, `docs/PLAN.md` and the README smoke checklist. Mark `11-project-members.md` as superseded.

## Tests

Cover:
- the permission matrix: user in no team, in one team, in several teams (highest level wins), admin in no team;
- inheritance, override, override with no teams, the creator's access, a creator who lost project access;
- override validation and the cleanup when a team leaves a project;
- search, lists, notifications and attachments respecting overrides;
- project creation rules;
- team admin routes need the flag; deleting a used team;
- the migration;
- the web control's three states;
- the Teams page.

Commit: `feat(teams): team-based access for projects and items`.
