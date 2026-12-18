# Archived tasks

Status: implemented; reconciled against `main` at `2630e2d` during repository cleanup.
This recovers the useful decisions from historical specification `9b18db2` without
restoring its obsolete CLI release number or its then-pending UI plan. The final
multi-status UI is documented in `task-status-select-s1.md`.

## State and access

- `archived` is a fourth task status. `done` and `archived` are closed statuses for
  scheduling, due-soon lists and subtask completion.
- Archived tasks are excluded from ordinary API lists by default, but remain
  reachable through authorized detail, subtasks, search and notifications.
- Archived task content is read-only: task fields, team/project/parent changes,
  notes and task-owned assets cannot be written or deleted until restoration.
- A caller with write permission may restore the task to `todo`, `doing` or `done`.
  Restoration is status-only and does not cascade to descendants.
- `canWrite` expresses permission, not archive state: a writer must still be able
  to restore. The web derives content read-only state from `status`.
- Subscribe/unsubscribe and personal ranking remain allowed.

## Archive confirmation and topology

Archiving a task with descendants requires `archiveSubtasks: true`. Without it,
`SUBTASKS_ARCHIVE_REQUIRED` is returned and no task is changed. Confirmation explains
that all descendants, including completed tasks, are archived and Undo restores
only the selected task. Existing archived descendants remain unchanged.

A non-writable descendant that would change aborts the operation with a generic
`SUBTASKS_FORBIDDEN` error. No hidden IDs or counts are returned. The archive and its
notifications commit atomically under the existing topology transaction and task locks.

Archived parents cannot gain new children. A separately restored child remains
under its archived parent. Existing structural behavior is preserved when moving
or deleting a non-archived ancestor; restoring the ancestor never restores children.

## List filters and CLI

The canonical web request uses `statuses=todo,doing` by default. Selecting Archived
adds it to that explicit list. `statuses` cannot be mixed with the legacy `status`,
`hideDone` or `includeArchived` parameters. Existing API callers may still use the
legacy parameters; due-soon always intersects with open statuses.

CLI commands support archived creation/status changes, `tasks list --archived`,
`--include-archived` and `tasks update --archive-subtasks`. The current CLI help and
`docs/cli/API-COVERAGE.md` are authoritative; this cleanup changes no CLI contract
or distributed release. No historical CLI version is restored.

## Web behavior

- Archived rows have a read-only marker; the status control can restore them when permitted.
- The task sheet disables content fields and note/asset mutation controls.
- Archive confirmation is mandatory for a task with subtasks. Undo restores the
  selected task only, not its archived descendants.
- Status/filter URL state and the Filters popover follow `task-status-select-s1.md`.

## Implementation and regression ownership

- Contracts: `shared/src/tasks.ts`, `shared/src/auth.ts`.
- Guards/transactions: `server/src/services/task-archive.ts`, `tasks.ts`, `notes.ts`, `assets.ts`.
- Server regressions: `server/src/routes/task-archived.test.ts`,
  `task-statuses-filter.test.ts`, `task-parents.test.ts`, `task-schedule.test.ts`.
- Web regressions: `web/src/features/tasks/task-sheet.test.tsx`,
  `tasks-page.test.tsx`, `task-status-filter.test.tsx`.
- Schema history: `drizzle/0036_task_archived.sql`. This is existing history,
  not a new migration or approval to rerun it against production.

Historical archive browser screenshots and release notes are retained in the
private cleanup archive. Their old database-seeding test is not reintroduced as a
current test: it predates subsequent authorization, fixture and UI changes.
