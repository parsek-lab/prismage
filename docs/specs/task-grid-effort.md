# Task grid: column headers, rolled-up effort and layout

Prismage task "Griglia task: intestazioni, effort calcolato e layout"
(`24e8333a-8721-4bc6-bc70-a3f183933f34`), subtask of "implementare durata task e \"inizia entro...\""
(`b0574027-0ea3-4cb1-8fb1-2849b4a74f6d`). Reference screenshot: asset
`cf03b26b-79ae-4a81-b2a1-5264f99f31a0` (link `9ac04933-bfa2-4364-85e7-08d3e6e0610b`).

Status: **implemented** on `feat/task-grid-effort` (D1 B, D2 A, plus R1 below), waiting for the
coordinator's verification before merge.

## Current state (main `509f055`)

- `tasks.duration_minutes` (1..100000, nullable) exists; web, API and CLI 0.3.0 read and write it.
- `shared/src/schedule.ts`: `rollup()` and `latestStart()`. `GET /api/tasks/:id/schedule`
  (`getTaskSchedule`) returns `effortMinutes`, `criticalPathMinutes`, `unestimated`, `ignoredOwn`,
  `effectiveDue`, `limitedBy`, `latestStart`. Only the task sheet calls it, once per open task.
- Rollup today: a node **with** open readable subtasks ignores its own estimate (`ignoredOwn`);
  effort = sum of leaf estimates; critical path = the longest single leaf (own estimates of inner
  nodes are dropped, so the "chain" is never longer than one leaf).
- Grid (`web/src/features/tasks/tasks-tab.tsx`, commit `6e290ab`): the effort column shows the row's
  own `durationMinutes`, so it disagrees with the sheet.
- Grid markup: two `ItemGroup` lists (`role="list"`/`listitem`), one per section (with / without due
  date), CSS grid tracks in `ROW_GRID`, no header. Not virtualized; the undated section is
  drag-sortable (dnd-kit). Lists are capped at 200 rows, no pagination.

Problems in the screenshot (to fix, not to copy):

1. No column headers: "6 h", "task durata parent", "Carlo TODO", "agent" are unlabeled.
2. Parent shows 12 h with a 6 h child: own value, not the rolled-up figure.
3. "Set due date" is bold foreground text on every undated row: the loudest text in the row is an
   empty value.
4. Numbers are left-aligned under no header; effort should be right-aligned, tabular.
5. Space is wasted: the assignee track (9rem at `xl`) holds a 32px avatar; the project track is
   reserved even in a single-project list where it is almost always empty; meanwhile titles truncate
   ("aggiungere lo stato archi…").

## D1 — Effort semantics: keep the existing rollup (decided: B)

The grid uses `rollup()` from `shared/src/schedule.ts` unchanged: a task with open readable
subtasks ignores its own estimate; effort = sum of leaf estimates. The request's example (parent
12 h + child 6 h) therefore shows **6 h**, the same figure as the sheet ("Total effort"), whose
"estimate ignored" line keeps explaining the difference. `schedule.ts`, `latestStart` and the
schedule endpoint do not change.

Rejected (A): own + subtasks (example → 18 h).

## R1 — Own estimate replaced: explanation in "Depends on" (added requirement)

In the sheet's "Depends on" section, when the task has an estimate of its own **and** open readable
subtasks, a localized sentence says that the own estimate does not take part in the calculation and
is replaced by the effort aggregated from the subtasks, showing both values:

- en: "This task's own estimate (12 h) is not used while it has open subtasks: it is replaced by the
  effort aggregated from them (6 h)."
- it: "La stima propria di questa attività (12 h) non partecipa al calcolo finché ha sottoattività
  aperte: è sostituita dall'impegno aggregato dalle sottoattività (6 h)."

It never says the saved value is overwritten: `durationMinutes` is untouched and counts again once
no open subtask is left. Visibility comes from the server (`effort.ownIgnored`, below), so the rule
"open and readable" lives in one place. The existing "N tasks with subtasks have their own estimate
ignored" line then counts only tasks below this one (`ignoredOwn` minus the task itself, never
negative).

## Effort in the list DTO

Rejected alternatives:

- One `GET /tasks/:id/schedule` per row: up to 200 requests per list, each with its own recursive
  query and ancestor walk.
- Client-side rollup from list items: wrong. The list is filtered (status, assignee, tags, hide
  done, 200 cap) and descendants can live in other projects; the grid does not hold the subtree.
- New batch endpoint (`POST /tasks/schedule {ids}`): second round trip, separate cache and
  invalidation, for data the list can return in two queries.

Chosen: compute in `assemble()` (`server/src/services/tasks.ts`) for every row it returns, so lists,
detail, create/update responses and the CLI all agree.

Contract (`shared/src/tasks.ts`, `taskSchema`), additive:

```ts
/** Rolled-up effort over the readable, unfinished subtree (see docs/specs/task-grid-effort.md). */
effort: z.strictObject({
  minutes: z.number().int().nonnegative(),
  /** Nodes counted as 0 because they have no estimate. */
  unestimated: z.number().int().nonnegative(),
  /** `durationMinutes` is set but open readable subtasks replace it (R1). */
  ownIgnored: z.boolean(),
}),
```

- Leaf without estimate: `{ minutes: 0, unestimated: 1 }` → grid shows "—".
- The task itself is always counted, whatever its status; descendants only when not finished
  (`status <> 'done'`; after the archived branch merges: `CLOSED_TASK_STATUSES`).
- CLI: `cliTaskSchema` is a `z.looseObject` spreading `taskSchema.shape`, so released CLIs ignore
  the new field; `tasks show/list --json` gains it. A CLI built after this change requires `effort`;
  override it as `.optional()` in `cliTaskSchema` so a new CLI still reads an older server. No CLI
  version bump.

Server algorithm (shared with `getTaskSchedule`, which is refactored to call it):

1. `ids` = row ids (≤ 200). One recursive query over `tasks_parent_idx`:
   `with recursive d(id) as (select id from tasks where parent_id = any(ids) union select t.id from
   tasks t join d on t.parent_id = d.id) select id from d` (`UNION` stops on corrupt cycles, as
   `descendantIds` does).
2. One select of those ids with `itemFilter(actor, 'task', tasks)` and not finished.
3. In memory: `byParent` map; for each row, `rollup(build(row))`, walking only through readable
   children, memoized by id (a list holding a whole tree visits each node once).

Cost: 2 queries per list (plus the existing ones), O(subtree nodes) memory and CPU.

Permissions and hidden data (unchanged from the schedule endpoint):

- A descendant the actor cannot read contributes nothing, **and neither does its subtree** (the walk
  stops there), so no hidden estimate leaks through a total.
- Two users may see different totals for the same task. No "partial" marker: it would reveal that
  hidden subtasks exist.
- Descendants in other projects count when readable; list scope and page filters never change the
  total.

## Grid UI (`tasks-tab.tsx`)

Columns (final order): reorder handle, Status, Title, Project (only when the list can mix projects),
Tags, Assignee, Due date, Effort, Belongs to, Actions.

Semantics (D2, decided: **A**):

- **A. ARIA table.** Each section becomes `role="table"` `aria-labelledby` its `<h3>`; one header row
  (`role="row"` + `role="columnheader"`) per section, sharing `ROW_GRID`, so it aligns by
  construction; rows `role="row"`, cells `role="cell"`. Handle and Actions headers are `sr-only`
  ("Reorder", `common:actions`). The row error becomes a full-width `role="cell"` with
  `aria-colspan`. Dialogs already portal out of the row. No `role="grid"` (that would require arrow
  key navigation).
- Rejected (B): keep the list with `sr-only` labels per cell.

Header rendering:

- `sm` and up: visible, `text-xs font-medium text-muted-foreground`, bottom border, same padding as
  rows; Effort header right-aligned like its cells. Not sortable (rows keep server order and drag
  order): headers are plain text, no buttons.
- Below `sm`: header row is `sr-only` (stays in the accessibility tree; rows wrap into three lines).
  Effort and Belongs to show a short visible prefix (`sm:hidden`) and are omitted when empty, so
  phones do not show bare "—" values.
- Not sticky (YAGNI; lists are short). Drag-and-drop: the header is outside `SortableContext`.

Cells:

- Effort: `t('durationHours', …)` of `effort.minutes`, right-aligned, `tabular-nums`. `minutes = 0`
  → "—". `unestimated > 0` and `minutes > 0` → "18 h+" with `title` and `aria-label`
  "18 h, 2 subtasks without estimate" (i18n plural).
- Due date: empty editable value uses muted text (`text-muted-foreground`, normal weight); hover
  and focus underline stay. Overdue/soon emphasis unchanged.
- Belongs to: unchanged text (truncate + `title`).

Tracks (`ROW_GRID`), two variants: with and without the Project track (`showProjectColumn =
!projectId || includeChildren`; a row's own project link stays as today). Assignee track shrinks to
the avatar (`2.75rem` touch target below `sm`, `2.25rem` above). Freed width goes to the title.
Exact rem values are tuned in the code phase against 640, 768, 1280 and 1440 px.

i18n (en source, it translation): `columns.status|title|project|tags|assignee|due|effort|parent|
reorder`, `effortUnestimated_one|_other` (+ `_many` in it, like existing keys).

## Coordination

- Archived branch (`feat/task-archived`, spec `spec/task-archived`) edits `tasks-tab.tsx` and the
  schedule/due-soon "finished" predicate. Whichever merges second rebases: use
  `CLOSED_TASK_STATUSES` in the shared effort helper.
- S1 status filter (`spec/task-status-select-s1`): filter bar only; its spec expects `tasks-tab.tsx`
  unchanged. No overlap.
- Parent task `b0574027-…`: D1 B leaves the sheet totals and `latestStart` unchanged.

## Files

- `shared/src/tasks.ts`: `effort` in `taskSchema`.
- `shared/src/cli-responses.ts`: `effort` optional in `cliTaskSchema`.
- `server/src/services/tasks.ts`: shared effort helper, used by `assemble()` and `getTaskSchedule`.
- `web/src/features/tasks/tasks-tab.tsx`: headers, roles, tracks, cells.
- `web/src/features/tasks/task-schedule.tsx`, `task-parent.tsx`: R1 sentence (`OwnEstimateReplaced`)
  and the "ignored" count without the task itself.
- `web/src/i18n/locales/{en,it}/tasks.json`.
- Test fixtures building `Task` objects (add `effort`): `tasks-page.test.tsx`, `task-sheet.test.tsx`,
  `use-tasks.test.tsx`, `new-task-bar.test.tsx`, dashboard tests, CLI tests.

No migration. No new dependency.

## Tests

- `server/src/routes/tasks.test.ts` or a new `task-effort.test.ts` (DB):
  - list returns rolled-up `effort` for parent and child (12 h parent + open 6 h child → parent
    6 h, child 6 h); done child excluded; unestimated leaf counted in `unestimated`;
  - hidden child (and its readable grandchild) contributes nothing;
  - cross-project readable child counts; page filters (status, tag, hideDone) do not change it;
  - a list of 200 rows runs a bounded number of queries (no per-row query): assert on a query
    counter or on the helper being called once.
  - `GET /tasks/:id/schedule` and the list agree on `effortMinutes`.
- `tasks-page.test.tsx`: headers present (`getAllByRole('columnheader')`), cells associated, Project
  header absent in a single-project list, "18 h+" label, "—" for zero, muted empty due date.
- Keyboard drag reorder still works with the header present.
- `task-sheet.test.tsx` (R1): sentence with both values when `ownIgnored`; totals line without the
  task's own ignored count; no sentence when the own estimate is counted or missing.
- Batch: the list runs the same number of queries for 2 and 20 listed trees.

## Acceptance criteria

1. Every visible column has a header aligned with its cells at `sm`, `md`, `xl`; screen readers
   announce the column of each cell (D2 A) on phone and desktop.
2. The grid effort equals the sheet's `effortMinutes` for the same task and user.
3. Example: parent 12 h with one open 6 h child shows 6 h (D1 B).
4. No request per row: a list load performs one tasks request; server adds a constant number of
   queries.
5. Hidden subtasks never change a visible total.
6. No horizontal scroll at 360 px; touch targets ≥ 44 px below `sm`.
7. R1: the "Depends on" sentence appears exactly when `effort.ownIgnored` is true and names both
   values; it never claims the saved estimate changes.
8. Typecheck, lint, unit and DB tests green.

## Rebase notes (after the archived branch merges)

- `subtreeRollups` in `server/src/services/tasks.ts` filters descendants with
  `ne(tasks.status, 'done')`: switch to `notInArray(tasks.status, CLOSED_TASK_STATUSES)` and add an
  archived-child case to `task-schedule.test.ts`.
- `tasks-tab.tsx`: archived adds a status trigger class; the row markup now wraps cells in
  `role="cell"` divs. Resolve by keeping both.
