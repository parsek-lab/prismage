# Dashboard inbox and assigned tasks — review contract

## Identity and readiness

- Parent: **modifiche dashboard** (`38379627-5bc2-4b68-b0f4-3f781ba824e9`).
- Specification: **Agent specification: modifiche dashboard** (`a61890bc-af48-4c45-b781-2dba2dbf715b`).
- Basis: local `main`, `4a349ea518bc424e67fac31b820a57980ba5c3ef`.
- Readiness: ready for coordinator contract review, **dependent code waits for review/integration of the new-note notification contract** in `agent-task-note-notifications.md`. Approve proposed task status policy and old deep-link presentation below. Keep both tasks `doing`.
- Worker: `prismage-app:prism-specs`; Pi, `openai-codex/gpt-6.1-sol`, effort `high`; Pi session `01a1d63b-bfe8-77c7-9cda-792258eecca0`; supervisor task `prism-specs-20261113-1848`.

## Objective and inspected baseline

Left: exactly the bell's notification selection policy, including recent read notifications, shared type colors, accessible unread indicator, detail directly below the selected row without a visible “Selected notification” title. Right: tasks assigned to the caller, with project thumbnail, task title and due date, not one row per project.

Evidence:

1. `web/src/features/dashboard/dashboard-page.tsx`: `UnreadNotifications` requests `useNotifications({unread:true})`; context is a separate section below the whole list. Right side uses `useProjects({hasMyTodoTasks:true})`, then `.slice(0,50)`; eligibility is currently specifically **todo**. A selected task preview is attached to a project row. This is not already the requested task list.
2. `features/notifications/use-notifications.ts`: unfiltered hook key `['notifications']`, `/notifications`, poll every 60 seconds; unread key is separate but invalidations share the prefix. `notification-presentation.ts:visibleNotifications` keeps all unread in the returned page plus the ten newest read within seven days, preserving server order. Bell already uses this helper and distinct five-type `NOTIFICATION_BORDER` colors. Dashboard must not independently reinterpret “already read” as every historical row.
3. `server/src/services/notifications.ts`: newest `createdAt DESC, id DESC`, cap `NOTIFICATION_PAGE_SIZE=50`; current own/readable filter runs before the cap. `readableNotification` resolves older read events independently of that page. Dashboard uses `/?notification=<id>` for push deep links. Clicking dashboard selection does not itself mark read; explicit mark-read and open-context paths do.
4. `shared/src/tasks.ts`, `server/src/routes/tasks.ts`, `services/tasks.ts:listMyTasks/taskFilters/orderTasks`: existing `GET /api/tasks` requires `assignee=me|all`, supports `statuses`, applies ACL/status/assignee filters before cap 200. Default legacy API excludes archived but includes done. Ordering is due date ascending/null last, rank ascending/null first, created newest, ID ascending. `useMyTasks()` does not send a status filter; `useProjectTasks(undefined,'me',false,{statuses:[...]})` does. Task DTO contains project ID/name but no cover.
5. `features/projects/use-projects.ts:useProject` and `project-cover.tsx:CoverThumb`: existing `GET /api/projects/:id` provides authorized cover; `['project',id]` cache key. `selected-context.tsx` already loads current task/note detail, suppresses stale task data on query errors, supports write controls, and uses accessible headings. `dashboard-page.test.tsx` currently mocks project rather than task lists.

## Existing API reuse and bounded list contract

**No new endpoint, server filter, schema field or migration is needed.**

### Notification column

```text
GET /api/notifications
  -> {items: Notification[], unreadCount}
visible rows = visibleNotifications(items, now)
cache key = ['notifications'] (same as bell)
```

- Render exactly the same IDs/order as bell at the same time, including read-age/read-count boundaries. Share the helper and clock policy, not copied filtering logic. Keep server cap; do not fetch all history, fill pages with unbounded loops, or use `/notifications?unread=true` then append cached read items.
- Use the same `NOTIFICATION_BORDER` mapping (including reviewed `task_note_added` cyan) and `notificationText`. Keep type color when selected: separate selection background/ring from the type border rather than replacing the border with primary.
- Add an appropriate unread icon (e.g. filled circle/mail marker) with translated accessible label; color alone is insufficient. Keep read text muted and hide/disable mark-read for already-read items. Apply the indicator to the bell too if needed for consistent presentation without changing bell navigation.
- Unread count is the authorized total, not `visibleRows.length`. Existing dashboard “shown of unread” wording must not compare a mixed read/unread row count to total unread; count displayed unread separately or remove the inaccurate partial message. No claim that the capped page contains all unread history.

### Assigned-task column

**Proposed conservative status policy:** `todo` only, preserving current dashboard eligibility. The task title asks to change the row unit, not to broaden eligible statuses. `doing` is the most plausible extension, but must be explicitly approved; never include done/archived by accident through `useMyTasks()` defaults.

```text
GET /api/tasks?assignee=me&statuses=todo
  -> existing Tasks shape, at most 200 rows
render first 50 in exact server order
```

Use existing `useProjectTasks(undefined, 'me', false, {statuses:['todo']})`, or a focused wrapper with exactly that query/key; do not fetch all assignees then filter 200 rows client-side. If coordinator approves `todo,doing`, send that explicit status set **to the server**. No due-soon filter: undated and future tasks are included. Two assigned tasks in one project produce two rows; unrelated/hidden/read-only-assignee directories do not decide membership.

- Row: `CoverThumb`, task title linked to `/projects/<projectId>?tab=tasks&task=<id>`, due date formatted through existing calendar-date/age utilities (no timezone conversion), translated no-date state if needed. Task data is authoritative for project/title/due; do not show old project summary metadata/todo counts instead.
- Cover reuse: for distinct project IDs among the **at most 50 displayed tasks**, reuse `useProject(id)` per row (React Query deduplicates shared IDs), or equivalent bounded `useQueries` with existing `['project',id]` keys and `projectDetailSchema`. At most 50 distinct metadata requests; no scans through capped project directories and no invented asset/cover URL. Consider a small bounded concurrency strategy if profiling warrants it, not a new API here.
- A project's absence from `/projects`' first 200 results must not make its assigned task disappear. Do not filter task rows by fetched project presence. Loading/missing/failed/revoked cover detail produces the existing neutral thumbnail and accessible error state, not stale cached cover data on an errored refetch. Cover asset bytes still go through `/api/assets/:id/download` and its ACL.
- If a future task-cover DTO batching change is desired, return to contract review with corresponding shared/CLI/release work. It is not necessary to implement the requested layout.

## Selection, read state and accessibility

1. For a visible selected notification, render `SelectedContext` **inside its list item immediately after its selection/action row**. No standalone visible heading and no empty detail card before selection. Retain a visually hidden heading (`sr-only`) or translated `aria-label`, valid ID association, and focus/expanded state on the controlling button. Do not nest buttons/links inside another button.
2. Selection and mark-read remain distinct actions. Opening context follows current read behavior; marking a row/all read refetches the shared list without dropping a still-eligible selected detail or changing order. Read-state overrides must not leave bell/dashboard membership inconsistent. Prefer confirmed query data; if local optimistic state is used, update the shared cache with rollback.
3. Deep links outside bell's visible subset still resolve via `GET /api/notifications/:id`; preserve access/error behavior. **Proposed exceptional presentation:** show one separately identified resolved-notification row immediately after the standard list, with its own inline detail, only when absent from visible IDs. It is not part of the bell-matching list and must not duplicate a visible event. Coordinator approves this placement; do not silently expand the bell list or lose old push deep links.
4. A note event renders its note, not a task fetched with a note ID. Include `task_note_added` with `note_mentioned` after the notification task integrates. Preserve task write controls, archived behavior, latest note/asset previews and stale-error protections; do not relocate the selected detail into the right task column.
5. Current authorization wins over a saved selected snapshot: when ID/detail resolution says missing/revoked, do not continue showing stale body, controls or copied context. Non-404 errors render retryable error state; no false empty success. Small screens retain readable stacked columns, keyboard operability and wrapping for long task/project/actor names.

## Ownership, CLI, shared and i18n

- Primary files: `web/src/features/dashboard/dashboard-page.tsx`, `selected-context.tsx`, dashboard tests; reuse `features/notifications/{notification-presentation,use-notifications}.ts`, task/project hooks and `CoverThumb`. Optional shared presentational notification row extraction is acceptable only if it reduces actual duplication.
- Shared/API/CLI: **none for this UI-only contract**. Existing CLI equivalent is `tasks list --mine --statuses todo --json`, plus existing notifications list/show/read commands. New notification enum support/versioning belongs to the notification prerequisite, not a redundant dashboard endpoint. If implementation adds an API query/DTO anyway, stop and specify matching CLI flag/schema/tests/help/distributed docs first.
- i18n: `dashboard` namespace for assigned-task heading, empty/loading/no-date and detail accessibility; reuse `notifications`, `tasks`, `projects`, `common` keys where suitable. English source plus matching locale entries; no hardcoded UI strings. Keep a hidden context title rather than deleting accessible naming.
- Distributed CLI changes by prerequisite/combined release require synchronized `cli/package.json`, lockfile `packages.cli.version`, `shared/src/cli.ts`; version-scoped web notice, regression using immediately previous release, `npm run build -w web` including CLI prebuild and tarball/docs verification. Pure dashboard code alone does not justify changing distributed CLI files.

## Required tests and acceptance

| Test | Expected |
| --- | --- |
| Same notification fixtures in bell and dashboard at a fixed clock | Identical visible IDs/order: unread plus newest 10 read within 7 days; edge ages/counts included. |
| All six reviewed notification types | Distinct shared color, translated text; unread icon has accessible text; selected style retains type border. |
| Select middle row, then another; mark it read / mark-all | Exactly one detail, immediately after selected row; no visible context heading; accessible region remains; membership follows shared policy. |
| Deep link older than page/read retention | Resolves once without list mutation or automatic read; one separate resolved row/detail; generic inaccessible-ID state. |
| Current task/note/cover access revoked after cached success | No stale protected content/control/image source; API error/missing state, no admin bypass. |
| 250 irrelevant/hidden tasks followed by an assigned todo | Matching authorized task is not lost to client filtering; server applies filters before its existing cap. |
| Multiple assigned todos in one project; doing/done/archived/unassigned/other-user | One row per eligible task; excluded statuses/users absent under reviewed policy. |
| Null/future/overdue due dates, equal dates and ranks | Existing server ordering and calendar semantics retained; first 50 only. |
| Displayed task's project outside capped directory / repeated project | Task remains; authorized ID lookup retrieves cover; identical project requests deduplicated; maximum bounded by displayed rows. |

Extend `dashboard-page.test.tsx`, selected-context tests, `notification-bell.test.tsx`, notification hook tests; test exact task request with an HTTP mock, not only a mocked React hook. Existing server task filters/ACL tests should continue passing. Do not remove ID-based deep-link tests or test by producing real notifications.

## Integration and actual checks

1. Coordinator reviews this contract and status/deep-link choices.
2. Coordinator verifies notification spec/code and type support first; then dashboard implementation consumes that contract.
3. Rebase after other shell/header changes; keep task-sheet ownership untouched.
4. Coordinator runs pertinent web/shared/CLI tests and a build on the integrated branch, then reviews before merge.

Document checks: all six specs passed Prettier; staged planning artifacts passed `git diff --cached --check`. Task-record validation confirmed all twelve records are `doing` with `agent` and all returned note counts match their recorded totals.

Actual checks: applicable AGENTS/skills, original/spec details and all returned task notes read (matching note counts); source paths above and dashboard test setup inspected at the basis commit. **No runtime/UI/DB/build tests run for this planning work.** Future server tests require a verified isolated local `prismage_test*` target; shared-production DB is never allowed. No migration, deployment, production service/port access, browser permission or real push/notification test is authorized here.
