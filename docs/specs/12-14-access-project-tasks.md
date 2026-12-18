# 12–14 — Admin flag, project page, task features

Maintainer decisions of 2026-11-06. The tasks run in order **12 → 13 → 14**; 13 and 14 may run in parallel worktrees once 12 is on `main`. The binding rules are in `00-architecture.md` and `docs/design-system/` (README and UI-REVIEW).

---

## 12 — Admin flag, per-user project access, admin mode

### Model

- **Roles:** remove the `role` enum (`admin`/`member`/`guest`) and add `users.is_admin boolean not null default false`. There are no guests any more: every active user is a normal user.
- **Data migration:** `role = 'admin'` becomes `is_admin = true`; everyone else becomes `false`.
- **Project access:** each user's access to a project is either `read` or `write`, set per user in `project_members`.
  - Migrate the existing levels: `manage` becomes `write`, `write` stays `write`, `read` stays `read`.
  - Remove the `manage` value.
  - Default level when a user is added without one (create dialog, API, CLI `--member <id>` without `:level`): `write` (decided 2026-11-06).
  - Not listed means no access (404) — **for admins too**. The rule "admins always have access" is removed.
- **`write` on a project allows:**
  - editing name, description, status, clients and cover;
  - editing the access list;
  - creating and editing items.

  `read` allows only reading. Item rules (private items, user-only item shares) are unchanged.
- **Everyone, not only admins, can:**
  - create clients and projects; the creator becomes a `write` member;
  - use the CLI and API tokens;
  - read and edit clients.
- **Admin-only actions** (server-side, `is_admin` required):
  - users management;
  - upload settings;
  - audit;
  - deleting a project;
  - the admin projects list (below).

  The server checks only the flag, not the UI mode.
- **Admin projects list:** `GET /api/admin/projects` lists **all** projects with their access lists. The matching `PUT /api/admin/projects/:id/members` lets an admin restore access to orphaned projects. Both are audited. This is the only way admins reach projects they are not members of; it shows metadata and access, never items.
- **Last-admin guard:** at least one active admin must remain, as before.
- **Remove everything role-related:** role selects, role columns, the guest-specific rules and their error codes, and the guest caps on levels. User invites take an `isAdmin` checkbox.

### Admin mode (web)

- The account menu shows "Admin mode" (a toggle) only for users with `isAdmin`. It is stored in `localStorage`, defaults to off, and is per browser.
- **When admin mode is off:** no admin navigation, pages or actions are visible. Admin routes redirect to `/`.
- **When admin mode is on:**
  - the "Admin" nav menu appears, with Users, Projects (the admin list), Upload settings and Audit;
  - "Delete project" appears on project pages the admin can open;
  - a full-width banner below the header reads "Admin mode" with an "Exit admin mode" button. It uses the `accent` surface and a 1 px border, no new colours.

### CLI

- Remove role output and flags.
- `prismage users list` (admin) shows the `admin` column.
- Add the admin project commands: `prismage admin projects list | members set <id> --member <userId>[:read|write]...`.
- Update `docs/cli/INSTALL.md`.

### Tests

Cover: the migration (roles → flag, `manage` → `write`); non-member admin gets 404 on a project; admin endpoints need the flag (non-admin → 403); delete is admin-only; `write` can edit project and access, `read` cannot (403); the last-admin guard; the admin projects list and member reset; the web admin-mode toggle, banner and hidden admin UI.

Commit: `feat(access): admin flag, per-user project access, admin mode`.

---

## 13 — Project page and dark-mode primary

### Project detail page

- **Header** (`PageHeader`):
  - breadcrumb `Projects / <name>`;
  - title;
  - the **status** as an editable control, a compact `Select` styled as the status badge. Users with `read` see it read-only;
  - meta: clients, updated date, Copy ID;
  - actions: **Edit** (for `write` users), and in admin mode the overflow menu with "Delete project".
- **Status location:** the header is the only place the status appears on this page.
- **Cover:** not shown on the project page; it is still used on the dashboard.
- **Tabs:** right under the header, in this order: **Tasks, Properties, Assets, Notes**. The active tab lives in the URL (`?tab=tasks`, default `tasks`), so search results and links can open a specific tab. Update the search result links to use it.
- **Edit modal** (`Dialog`, `sm:max-w-lg`; content scrolls and the footer stays visible) manages:
  - name;
  - description;
  - clients (multi-select);
  - cover: choose from the project's eligible images, upload a new one, or remove it;
  - access: a list of users with a `read`/`write` select, plus add and remove.

  It saves with one "Save changes" button. Project fields and members are saved in one request when possible. Otherwise save them sequentially and report a partial failure clearly.
- **Remove the old in-page panels** for access, cover and clients.

### Properties tab

- A three-column table, **Key | Value | Tags**. Properties are always visible to everyone with project access (no private marker; see the 2026-11-06 follow-up in 15).
  - Key: `font-mono`, `text-muted-foreground`. With `write` it is a button that opens the Edit dialog (accessible name "Edit <key>"); with `read` it is plain text.
  - Value: `font-mono`; wraps; URLs become links.
  - Tags: small badges in their own column.
  - Row actions: the overflow menu (Edit, Copy ID, Delete).
  - Tag filter: stays above the table.
- Mobile: the same three columns stacked within the row below `sm`: key, value, then tags.

### Dark-mode primary

- **New colour:** the dark theme's primary becomes `#4b8fff` (or the nearest value that passes). This applies to `--primary`, `--sidebar-primary` and the ring if needed.
- **Contrast checks:** measure and keep WCAG AA:
  - `primary-foreground` on `primary`, so the button text passes 4.5:1. Use the dark navy foreground if white fails;
  - `primary` on `background` and on `card`, for links (≥ 4.5:1);
  - the ring (≥ 3:1).
- **Design system:** it is close to the logo's ray blue, so it fits. Record the change and the measured ratios in `docs/design-system/README.md` and `tokens.css`.

### Section colours (maintainer decision 2026-11-06)

This changes the design-system rule "colour only for information": each section now gets a colour, used only for **borders**. Fills and text stay neutral.

- **App areas:** Dashboard, Projects, Clients, Tasks and Admin.
  - Each area has a token `--area-<name>`.
  - Where it appears: a 2 px top border on the page's `PageHeader`, and the active-item indicator in the nav (the underline or the left bar).
  - Detail pages inherit the colour of their area: a project page uses `projects`, an admin page uses `admin`.
  - Admin uses the same colour on the admin-mode banner border.
- **Project tabs:** Tasks, Properties, Assets and Notes.
  - Each tab has a token `--section-<name>`.
  - Where it appears: the active tab's 2 px underline, and a 2 px left or top border on the tab panel's container.
- **Colours:**
  - The colours must be distinct from each other and from the status and semantic colours: destructive, success and warning.
  - Each colour is defined for light and dark, in `tokens.css` plus the Tailwind theme mapping.
  - Each colour must reach a contrast of at least 3:1 against `background` and `card` (WCAG non-text contrast). Measure it and record the ratios.
  - Prefer muted, professional hues, in keeping with the design system's "precise, no frills" direction.
- **Accessibility:** colour is never the only cue. Labels and headings stay.
- **Docs:** document the rule, the tokens and the ratios in `docs/design-system/README.md`, replacing the "colour only for information" wording where needed. Update the preview pages under `docs/design-system/` if they show the nav or the tabs.

### Tests

Section colour tokens exist in light and dark, the page header and the active nav item use the area token, and the active tab uses the section token. Tab order and URL tab; status editable only with `write`; the Edit modal saves each field and is hidden for `read`; the properties table renders key/value; the token values.

Commit: `feat(projects): project page header, edit modal, tabs`.

---

## 14 — Task features

### Model

- **Fields:** tasks keep their existing fields (title, description, status, assignee, due date, visibility).
- **Task notes:** add `notes.task_id` uuid nullable → `tasks.id` with `on delete set null`. It must belong to the same project (400 `INVALID_REFERENCE` otherwise). A note with a task is a "task note". It follows the normal note rules and still appears in the Notes tab with a "Task: <title>" link.
- **Task assets:** new table `task_assets`:
  - columns: `task_id` (cascade) and `link_id` → `project_assets.id` (restrict), unique together;
  - the link must belong to the task's project;
  - attaching needs `write` on the task, and the asset must be readable.

### Attaching assets

- **Ways to attach:**
  - upload a new file, which uses the normal upload flow and lands in the project bucket, then gets attached;
  - add an external link;
  - pick an existing project asset.
- **Detaching** removes only the `task_assets` row.
- **Deleting while attached is forbidden:** while an asset link is attached to any task, unlinking it from the project and deleting the asset both return 409 `ASSET_IN_USE` with the task ids. Making the link private is also refused while it is attached to a team-visible task (409), so task readers never lose it.
- **Assets tab:**
  - shows a "Task" column with the task title(s) linked to `?tab=tasks&task=<id>`;
  - Delete/Unlink are disabled for attached assets, with a tooltip explaining why.

### UI

- **Task detail:** a `Sheet` opened from a task row (deep link `?tab=tasks&task=<id>`) with these sections:
  - edit form: title, description (Markdown), status, assignee (a select of the project's members), due date, visibility;
  - Notes: the list of task notes plus "Add note";
  - Assets: the list with Download/Open and Detach, plus "Attach" (upload, link, existing).
- **Assignee:** the select lists only users with access to the project. The server already checks that the assignee can read the task; keep that check.
- **Task rows:** show assignee, due date (Overdue rule), and counts of notes and assets.

### CLI

- `prismage tasks show|update <id>` (title, description, status, assignee, due date).
- `prismage tasks attach <taskId> --link <linkId> | --file <path>`.
- `prismage tasks detach <taskId> <linkId>`.
- `prismage notes create --task <id>`.
- Update `docs/cli/INSTALL.md`.

### Tests

Cover: the task notes cross-project check; attach, detach and permissions; `ASSET_IN_USE` on unlink, delete and private; search and notifications still correct; audit actions (`task.attach`/`task.detach` if the enum needs them, added with the migration); the web Sheet with edit, notes, assets and the deep link; the Assets tab column and disabled delete.

Commit: `feat(tasks): task editing, notes and attached assets`.

---

## 15 — Public tasks and assets, task subscribers

Maintainer decisions of 2026-11-06. This section runs after 14 and **overrides** it where they conflict.

### Visibility

- **Tasks and asset links are always visible to everyone with access to the project.** Remove their `private` visibility:
  - drop `tasks.visibility` and `project_assets.visibility`;
  - delete the `shares` rows with `resource_type` `task` or `asset_link`;
  - remove the visibility controls, the lock markers, the Share action and the visibility API fields for tasks and assets, in the web UI and the CLI.
- **Data migration:** private tasks and links become visible to the project's members. This is intended.
- **Removed rules:** the 409 rules of 14 about private links are dropped: making a link private, attaching a private link to a team task, and making a task team-visible with private links attached.
- **Unchanged:**
  - notes keep their `private` visibility and their item shares (properties became public later the same day: `properties.visibility` is dropped, their shares are deleted and only `note` shares remain);
  - `ASSET_IN_USE` stays.
- **Enum `resource_type`:** change it only if needed, with the minimum change.

### Task list default

- The Tasks tab shows by default only the tasks **assigned to me**. A control switches between "Assigned to me" and "All".
- The filter lives in the URL as `?tab=tasks&assignee=me|all`; the default is `me`.
- A task deep link (`&task=<id>`) opens the Sheet even when that task is not in the current filter.
- The CLI `tasks list` keeps listing all tasks, plus a `--mine` flag.

### Subscribers

- **New table `task_subscribers`:**
  - columns: `task_id` (cascade), `user_id` (cascade), `created_at`;
  - primary key: (`task_id`, `user_id`).
- **Creator:** the user who creates a task is subscribed to it automatically.
- **Assignee:** the assignee is also subscribed automatically, both on create and whenever the assignee changes. Reassigning does not unsubscribe the previous assignee.
- **Who can change subscriptions:**
  - any user with project access can subscribe or unsubscribe themselves;
  - users with project `write` can add or remove any user who has access to the project. A user without access gets 400 `INVALID_REFERENCE`.
- **API:**
  - `GET /api/tasks/:id/subscribers` returns `{ items: [{ userId, name, email }] }`;
  - `PUT /api/tasks/:id/subscribers/:userId` subscribes a user, idempotently;
  - `DELETE /api/tasks/:id/subscribers/:userId` unsubscribes a user.
  - Audit the changes as `task.subscribe` and `task.unsubscribe`, added to the enum with the migration.
- **Notification:** a new notification type `task_status_changed`.
  - It is sent on every status change to the subscribers who still have project access, excluding the actor.
  - The payload holds the task id and title, the old and new status, and the project id.
  - It works like the existing notification types in the web bell only. No CLI notifications command is added.
- **Web:** the Sheet has a "Subscribers" section with the list, Subscribe/Unsubscribe for me, and add/remove for `write` users, using the project members picker.
- **CLI:** `prismage tasks subscribe <id> [--user <userId>]` and `prismage tasks unsubscribe <id> [--user <userId>]`.

### Tests

Cover:
- the migration: private tasks and links become visible, their shares are deleted;
- every project member reads all tasks and assets;
- the creator is auto-subscribed;
- the subscribe permissions: self, `write` for others, and a user without access;
- the status-change notification goes to subscribers only, never to the actor or to users who lost access;
- the default "Assigned to me" filter and the switch to "All";
- the deep link outside the filter.

Commit: `feat(tasks): public tasks and assets, task subscribers`.
