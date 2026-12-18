# Task filters: S1 layout and multi-status selection

Status: implemented; reconciled against `main` at `2630e2d` during repository cleanup.
This preserves the approved S1 decisions from `27b1d4a` while removing obsolete
worker handoffs, rollout gates and the historical proposed CLI exception.

## Layout and interaction

The task list and project Tasks tab share the same layout:

1. Search, Status and Filters controls.
2. A wrapping chip row and Clear filters action.
3. The loaded result count above the list; this is not a server-wide total.

On small screens, search occupies the first row and Status/Filters share the next.
The Filters popover groups project (where applicable), assignee and tags. Changes
apply immediately; Done closes the popover, and Reset panel changes panel filters
only. Each chip removes one project, assignee or tag value. Search and status
selection are represented by their controls, not additional chips.

## Status selection

- Four independent status checkboxes: To do, Doing, Done, Archived.
- Default: To do and Doing. The trigger shows the selection, with a non-default indicator.
- The last selected status stays selected. It remains keyboard-focusable, has
  `aria-disabled`, and a linked visible hint explains the constraint.
- Selecting a checkbox keeps the menu open. Reset restores the default selection.
- Radix menu navigation, Escape/focus return and accessible labels are preserved.
- Counts describe selected statuses and loaded rows, never hidden server resources.

## URL and API contracts

`statuses` is canonical, deduplicated and sorted in shared status order. Its URL
parameter is omitted for the default selection, but web list requests send the
explicit resolved statuses. Unknown URL values are ignored; an empty valid
selection falls back to the default. API input is strictly validated instead.

Legacy `showDone=true` URLs are read and migrated on the next filter update;
legacy web URL keys `status` and `hideDone` are dropped. There is no `showArchived`
web flag. API legacy filters remain available to existing clients.

`GET /api/tasks` and `GET /api/projects/:id/tasks` accept `statuses`. It cannot be
combined with `status`, `hideDone` or `includeArchived`. Other filters, authorization
and the 200-row cap remain in force. Due-soon intersects the requested statuses
with open statuses. The CLI also supports `tasks list --statuses`; current help
and API coverage supersede the old design's proposed CLI exclusion.

Project/assignee/tag keys retain their existing meanings. A fresh list defaults
to assigned-to-me and therefore has its corresponding chip. Clear filters chooses
all assignees and default statuses, preserving unrelated navigation such as an
independently opened task. Project children and `taskProject` remain scoped.

## Accessibility and isolation

All controls are labelled, keyboard-operable and touch-sized. Checkbox state and
text convey meaning without relying on colors. Chips wrap; menus/popovers are
viewport-constrained. Removing a chip or clearing filters restores useful focus.

Task-specific layout does not replace the shared filter bars on Projects,
Properties, Assets, Notes or Audit. List ordering, drag-and-drop and task content
are not changed by filtering. Server authorization remains authoritative.

## Implementation and regression ownership

- Web: `web/src/features/tasks/task-filter-state.ts`, `task-filters.tsx`,
  `task-status-filter.tsx`, `task-filters-popover.tsx`, `task-filter-chips.tsx`,
  `use-tasks.ts` and `tasks-tab.tsx`.
- Contracts/server: `shared/src/tasks.ts`, `server/src/services/tasks.ts` and
  `server/src/routes/tasks.ts`.
- Regression suites: `task-filter-state.test.ts`, `task-status-filter.test.tsx`,
  `task-filters.test.tsx`, `tasks-page.test.tsx`, `use-tasks.test.tsx`,
  `server/src/routes/task-statuses-filter.test.ts` and `e2e/task-filters-s1.spec.ts`.

No new API, CLI, schema or runtime behavior is introduced by this documentation recovery.
