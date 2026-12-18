# Prismage — Implementation Plan

Repository: https://bitbucket.org/ramointeractive/prismage-app (branch `main`), local clone at `/home/bandgaze/projects/prismage/prismage-app`. Task specs: `docs/specs/` (start with `00-architecture.md`).

Scale: ~3 users, ~100 projects. No performance engineering needed; favor simplicity.

## Decisions

- Auth: Google SSO only. Sign-in allowed only for invited emails (admin invites). Accounts are bound to their Google `sub` on first login.
- Task 12 removes roles/guests: `users.is_admin` is a boolean, default false. Every active user creates clients/projects, reads/edits clients and uses CLI/API tokens. The admin flag authorizes user management, upload-settings changes, audit, project deletion and administrative project access recovery. At least one active admin must remain.
- Project ↔ client: many-to-many.
- Task 17 removes agent users; every user signs in to the CLI with a personal token.
- Task 16 supersedes project members and item shares: project level is the highest `read`/`write` among the user's teams in `project_teams`; no team in common means no access (404), including admins. `write` edits fields, covers and teams and creates items. Only admins with project access delete projects. Creating a project needs a team; the default is all the user's teams at `write`, and a project always keeps at least one team.
- Team changes require `write`, replace the list atomically, notify newly added users except the actor and audit `project.teams` with ids only. Admin-only `GET /api/admin/projects` lists all project metadata/teams, never items or cover ids; `PUT /api/admin/projects/:id/teams` recovers orphan access. Both are audited (`project.admin_list` for reads, `project.teams` for replacements).
- Web admin mode: per-browser localStorage preference, default off, available only to admins; controls admin routes/navigation/actions plus a bordered accent banner and Exit action. The server checks only the admin flag and resource permissions, never UI mode.
- Migration `0012` maps old admins to `is_admin`, other roles to false, and `manage` memberships to `write`; existing read/write memberships, timestamps and data are preserved. It does not add implicit admin memberships. Applied `0009`–`0011` stay unchanged. Task 11's group/project-share removal remains in force; legacy group and `user.role_change` audit rows remain readable verbatim but new writes reject them. Flag changes use `user.admin_change`; lifecycle changes still revoke sessions/tokens transactionally.
- Private teams: every user owns one team stored as `__private__`, a reserved name that the web shows as `Private team` (`teams.owner_id`, unique), created by a trigger on `users` inserts and backfilled by migration `0028`. It is fixed: no rename, delete or other members (403), and the admin user edit never changes it. Only normal team names are unique. It is a normal team for projects and counts as one of the owner's own teams. Only its owner sees it in `GET /api/teams` and pickers (admins included); a project's team list shows it to anyone who can read the project, and a project keeps one it already has. Admin → Teams lists all of them with their owner. Disabling a user changes nothing.
- Any item (property, note, task, asset link) inherits the project level, or with `team_override` uses the highest level among the user's teams in `item_teams`. An override may exceed the project level, may only name the project's teams and with no teams is personal. The creator keeps `write` while they have project access. Admins get no bypass.
- Asset: one Vercel Blob object (private store) or an external link, linkable to many projects. Each project's "bucket" is its set of asset links; team overrides are per link.
- Project cover: one of the project's project-visible image assets. The dashboard is a split inbox: on desktop unread notifications and a selected-notification context card on the left (about 40%), project rows on the right; stacked on phones. Selecting a notification only previews it (no navigation, no read write); an explicit Mark read, Mark all or Open task marks read, and the preview survives that until another notification is selected. The context card displays the selected event's actor, message and timestamp, preserving historical status transitions separately from current task state. Task notification types fetch only the selected task (description, editable status/assignee when `canWrite`, latest note and first file preview) and show it under its project row. Note mentions fetch the exact referenced note and display its full Markdown body; project shares show the event summary with project/access context. Project/note types never fetch a task. The right list is full-width project rows for readable projects with at least one direct, readable todo task assigned to the reader (`hasMyTodoTasks`; doing-only and other-assignee projects are excluded), regardless of project status; other projects remain discoverable on Projects, and the generic `hasTodoTasks` filter keeps its assignee-agnostic meaning. Child tasks qualify their own project, not an empty parent.
- Property: free-text key, free-text value, 0..n tags (stored lowercase). Keys autocomplete from readable properties; shared tag suggestions combine readable properties, tasks and ready asset links, deduplicated and prefix-filtered.
- Upload limits (allowed types, max size) are admin-configurable. Defaults: pdf, images, md, zip, mp4; 100 MB.
- Files: client-direct upload to the private Blob store; downloads ≤ 4 MB through the API, larger ones via 5-minute signed URLs.
- i18n: all UI strings through `react-i18next`; English is the source locale.
- Themes: light and dark, default `system`, fallback dark when the OS has no preference; choice saved on the user profile (app settings are per user).
- Project statuses: planned, active, on hold, done, archived.
- Notes belong to exactly one of a project or a task (enforced by a CHECK). A new note starts read-only: it gets its own team set (project teams at `read`, private teams at `write`; the creator keeps `write`), fixed at creation. Reading a task's note needs read access to the task as well as to the note (a team removed from the task loses its notes; a note override can narrow, never widen), and its edits follow the note's own set. Notes keep per-note overrides, appear in the project's Notes tab and are deleted with the task. Asset links follow the same model (`project_assets_one_owner` CHECK): an asset added from a task belongs to the task, needs project write and task read to add, follows the task's access, keeps per-link overrides and tags, and appears in the project's Assets tab. Project assets cannot be attached to tasks. Removing a task-owned asset needs write on the task and deletes it; so does deleting its task or project. The stored file goes too unless another link uses the asset, and blob deletion runs best effort after the commit.
- Projects nest one level (`projects.parent_id`): a child has no children and a parent is not a child; setting a parent needs write on both. A parent's views can show its children's tasks, notes, assets and properties, one switch per page, on by default, only what the caller can already read (reading a parent grants nothing on its children). Creating from the parent's view creates in the parent. Deleting a parent frees its children; archiving does not cascade.
- Tasks, properties, notes and asset links move to another project one at a time (row menu, API, CLI), with write on both projects, audited. Overrides are cleared, including those of a moved task's notes. A task takes its notes and assets along, is refused with `409 ASSIGNEE_CANNOT_READ` if the assignee could not read the destination, and loses subscribers who cannot. A task-owned note or asset becomes a plain note or asset of the destination. An asset link clears the source cover if it was the cover, and is refused with `409` if the file is already there. A property whose key already exists at the destination answers `409 CONFLICT` unless `allowDuplicateKey` is sent; the web asks for confirmation first.
- Notifications: in-app only (task assigned, project shared, note mention). "Due soon" tasks are shown as a section, not notifications.
- Audit log from the first auth task onward; admin audit page later.
- Search: plain `ILIKE`, authorization-filtered.
- Stack: React + Vite + TypeScript, Tailwind, shadcn/ui; Node API (Hono) as a single Vercel Function; Postgres (Neon) + Drizzle; Vercel Blob; zod shared validation; Vitest + a few Playwright flows.
- Local development: Vite + Node dev server (no `vercel dev`).
- CI: Bitbucket Pipelines (typecheck, lint, test, build).
- Production migrations: run manually by the maintainer, never by the Vercel build. Previews never touch production resources.

## Phases

1. **Bootstrap**: monorepo, tooling, all dependencies and shadcn components, i18n, health endpoint, local Postgres, Bitbucket Pipelines.
2. **Auth & users**: Google SSO, invites, sessions, roles, users/groups admin, audit helper.
3. **Core**: clients and projects CRUD, many-to-many links, team group; then light/dark themes (3b).
4. **Permissions**: complete authz, private items, user/group shares.
4b. **CLI**: personal API tokens (read/write scope, expiry, revocation), device login from the browser, `prismage` command-line client distributed by the app itself, installation guide (`docs/cli/INSTALL.md`). Later features add their commands.
5. **Properties** · 6. **Assets** · 7. **Collaboration** (notes, tasks, notifications) — in parallel worktrees after phase 4.
6b. **Cover & dashboard**: project cover image chosen among its image assets; dashboard (landing page) with unread notifications and projects with todo tasks as rows.
8. **Search & audit page**.
9. **Deploy**: Vercel config and docs (repo side in parallel with 5–7), then maintainer actions.
10. **Team ownership**: stopped; superseded by task 11. Keep its owner removal, admin-only deletion and migration `0009`.
11. **Project members**: explicit per-project access, user-only item shares, Access UI and CLI; remove groups. Earlier phase descriptions record the original implementation order, not the current permission model.
12. **Access**: admin flag, explicit read/write project membership, administrative project inventory/access recovery, browser admin mode; no roles or implicit admin project access. Scope: section 12 only; sections 13 (project page/theme) and 14 (task features) remain separate follow-ups.
16. **Teams**: team-based access for projects and items; removes project members, item shares and note visibility ([spec](specs/16-teams.md)).
17. **Remove agents**: no agent users; every user signs in to the CLI with a personal token (`login --with-token`) ([spec](specs/17-remove-agents.md)).

Each phase ends with working, tested, locally runnable software and one commit.

## Open points

- None blocking. Maintainer provides Google OAuth credentials before phase 2 and a dev Blob store before phase 6.
