# Same-project task parent picker — review contract

## Identity and readiness

- Parent: **Task belongs to** (`c757267e-3afb-4478-9711-cf64715cc271`).
- Specification: **Agent specification: Task belongs to** (`193bf7f4-a777-4b55-b311-6452d18bef97`).
- Basis: local `main`, `4a349ea518bc424e67fac31b820a57980ba5c3ef`.
- Readiness: ready for coordinator review. **Wait for the other task-sheet tabs/creator worker to integrate before overlapping UI edits.** No blocking product ambiguity remains under the user's explicit UI-only scope; do not reinterpret this as an API prohibition. Keep both tasks `doing`.
- Worker: `prismage-app:prism-specs`; Pi, `openai-codex/gpt-6.1-sol`, effort `high`; Pi session `01a1d63b-bfe8-77c7-9cda-792258eecca0`; supervisor task `prism-specs-20261113-1848`.

## Objective and inspected evidence

New parent selections in the browser must come from the task's own project. Existing cross-project relationships remain valid, displayed when readable, and preserved when untouched. Direct API/CLI users keep existing cross-project create/update functionality.

1. `shared/src/tasks.ts`: `TaskRef={id,title,projectName}` has **no projectId**. `taskParentOptionsQuerySchema` accepts optional `taskId` only; create/update accept nullable optional `parentId`. Therefore filtering by project name in the browser is incorrect (duplicate project names), and filtering capped global task lists is not a substitute.
2. `server/src/services/tasks.ts:listTaskParentOptions`: read-authorize supplied `taskId`, compute all descendants (including hidden intermediates/cross-project descendants), exclude task/descendants and archived tasks, then return all readable tasks in project-name/title/ID order. It is intentionally **uncapped**, not limited to 200. Existing test V9 inserts 250 and asserts all 250. Preserve this fact and default behavior; do not introduce a cap as incidental “cleanup.”
3. `createTask` and `updateTask`: parent only requires item read, not project equality or parent write. Update skips a resent current parent as a no-op, including one that became unreadable; changed parent is checked for cycle/archived state under topology lock. `services/task-topology.ts` walks all projects/hidden nodes and serializes graph writes with bounded retry. `moveTask` intentionally keeps `parent_id` across project moves.
4. `web/src/features/tasks/task-parent.tsx:TaskParentPicker`: currently receives task ID/current ref/value but no project ID; fetches global options when opened, and uses current ref fallback so a selected parent can display before/missing from options. `use-tasks.ts:useTaskParentOptions` key currently includes taskId only. Search filters returned options locally by title/projectName; it must not determine project identity.
5. `task-sheet.tsx:TaskForm`: edit sends `parentId` only when changed; unreadable parent's null DTO does not clear the stored relationship on unrelated save. Create sends an explicitly selected initial parent. “Add subtask” uses the selected parent task's **projectId** and readable initial reference, not the surrounding page's project. Existing tests W1/W2 assert untouched parent omission; W3/W4 currently explicitly expect all-project selectable options and need intentional update, not deletion of cross-project preservation coverage. Server parent tests V7–V10 and L1–L12 document existing cross-project capabilities and cycle/privacy protections.

## Additive API/shared contract

Extend the **existing** options endpoint, not general task mutation rules:

```text
GET /api/tasks/parent-options[?taskId=<uuid>][&projectId=<uuid>]
query schema = strict { taskId?: UUID, projectId?: UUID }
response = existing { items: TaskRef[] }
```

- Omit projectId: identical existing all-readable-project behavior, ordering, exclusions and uncapped response. CLI and older integrations must retain this default.
- Include projectId: require caller read on that project; apply `tasks.projectId = projectId` in the database **together with** current ACL, archived and self/descendant exclusions. No direct/child project expansion. Return existing TaskRef shape; adding `projectId` to every TaskRef is unnecessary for this task.
- Include taskId: retain current read requirement and complete graph exclusions, independently of the project scope. If taskId and projectId refer to different projects, no new mismatch prohibition is needed: taskId controls cycle exclusions, projectId controls the candidate directory. Browser sends the task's actual project. Do not leak a hidden task by validating its project before its current access check.
- For invalid UUID/unknown query field return existing `400 VALIDATION_ERROR`; unreadable or nonexistent task/project remains `404 NOT_FOUND`; unauthorized admin gains no bypass; unauthenticated `401`. A readable project with no eligible tasks returns `{items:[]}`. Read-scope tokens can list; mutations still require write scope.
- Keep current options uncapped for compatibility. If pagination becomes necessary later, add a separate reviewed searchable/paginated contract; never apply project filtering after a new/global 200-row cap or loop through all task-list pages in the browser.
- Do not alter `POST /projects/:id/tasks`, `PATCH /tasks/:id`, task moves, schema constraints, topology locks or cross-project parent DTO display. No migration or cleanup of saved relations.

## Browser and cache contract

1. Add required `projectId` to `TaskParentPicker`. Edit scope comes from `task.projectId`; create scope comes from current draft's target project. Add-subtask scope remains its parent task's project. Never use projectName or only the surrounding parent-project tab ID.
2. Extend `useTaskParentOptions` parameters with explicit project scope; query key includes both task ID (or null) **and project ID**, and request sends both where present. Keep lazy enabled-on-open behavior. Scope changes cancel/separate old results: do not display previous project's cached options as selectable while the new request loads/errors.
3. Trigger may show `current` when its ID equals selected value even if absent from same-project options. A readable existing cross-project parent remains a **current value only**, not reinserted into selectable candidates. Preserve its project name/title; “None” and same-project options can replace it explicitly.
4. Untouched edit omits parentId exactly as today. Opening/searching/closing options, changing title/status/assignee, tab switching, query errors and saving must not null or overwrite a cross-project/hidden parent. Explicit “None” sends null. Selecting an eligible same-project task sends its ID. Read-only/archived UI remains unchanged.
5. Create with no initial parent has no selection; fetch project-scoped candidates without taskId. Existing add-subtask path provides an initial same-project parent; retain it. If a future create flow changes draft project, clear a newly picked unsaved parent from the old project or require explicit reconfirmation; do not infer identity by duplicate project name. Do not broaden this patch into a new project picker.

No new UI text is required for the core behavior; reuse translated parent labels/search/empty/error/None strings. If a current-out-of-scope helper message is useful, add an English i18n key with corresponding locale entry, not hardcoded text. Keep keyboard combobox interaction and current-value fallback accessible.

## Ownership, CLI and release contract

- Server/shared: `shared/src/tasks.ts:taskParentOptionsQuerySchema`; `server/src/routes/tasks.ts` already forwards the parsed query; `services/tasks.ts:listTaskParentOptions` accepts/applies optional scope with existing requireProject/item helpers. Keep changes local.
- Web: `features/tasks/task-parent.tsx`, `use-tasks.ts`, the minimal `TaskParentPicker` call in `task-sheet.tsx`; tests in `task-sheet.test.tsx` and `use-tasks.test.tsx`. Coordinator must integrate other task-sheet owner first; avoid changing tabs, creator display, new-task form layout or asset/subscriber placement.
- CLI: extend `tasks parent-options [--task <id>] [--project <id>]` in `cli/src/commands/tasks.ts`, existing parser/help/completion surfaces and API alignment tests. Current parser already knows `project`; its parent-options allowlist currently permits task only. Build the query with shared schema/query helpers, validate both IDs, preserve no-filter and `--task` requests. No restriction on `tasks create/update --parent` cross-project IDs.
- Update `.claude/skills/prismage-cli/SKILL.md`, `docs/cli/API-COVERAGE.md`, command help and relevant release references: optional project filter is for candidate listing; cross-project mutation remains supported.
- Distributed CLI/shared/docs change requires matching next-version increment in `cli/package.json`, `package-lock.json` (`packages.cli.version`), `shared/src/cli.ts`; base is `0.6.0`, choose next available version at integration. Keep the CLI update notice's version-scoped dismissal; regression-test dismissing immediately previous release does not hide this release. `npm run build -w web` must include CLI prebuild and verify downloadable tarball/version and generated skill/coverage docs. Planning-only docs here do not change CLI contents/version.

## Required tests and acceptance

| Scenario | Expected |
| --- | --- |
| No projectId, with/without taskId | Existing V7 ordering, V8 all-descendant exclusions, V9 250-row response and V10 privacy unchanged. |
| Two readable projects with the same name | ProjectId scope selects exact project's task IDs only, not name matches. |
| More than 200 unrelated tasks before matching project candidates | Matching candidates present; project/ACL filtering not performed after a list cap. |
| Readable scoped project contains hidden/archived/self/descendant tasks | Only eligible readable same-project candidates; hidden intermediates cannot reintroduce descendants. |
| Invalid/missing/unreadable projectId or taskId; admin outside project | Existing generic validation/404 behavior; no candidate counts or titles disclosed. |
| Existing readable cross-project parent, open picker and save unrelated title | Current trigger still shows parent; parent absent from choices; PATCH omits parentId and stored relation remains. |
| Existing unreadable parent | No title/project/ID leak; unrelated save omits parentId; explicit clear still works. |
| Explicit same-project replacement or None | Correct ID/null payload; cycles and archived-parent races still rejected server-side. |
| Create / add subtask / child-project page / switch query scope | Correct projectId request, no stale options/cache mixing; default initial parent remains coherent. |
| Direct API/CLI cross-project create/update; move across projects | Existing successful relations/display remain supported; no migration or server equality check. |

Extend `server/src/routes/task-parents.test.ts` rather than replacing its cross-project tests. Preserve concurrent opposite-link/cycle/hidden-descendant topology tests. Add CLI API alignment cases for no flag, task only, project only, both, malformed ID, extra flags; web HTTP assertions must inspect the scoped request and cache separation, not just stub an already-filtered array. Existing W3/W4 selectable cross-project expectation changes to same-project options while W1/W2 and explicit cross-project-current tests remain.

## Integration and actual checks

1. Coordinator reviews additive directory filter and unchanged cross-project API policy.
2. Implement server/shared/CLI scope with tests in non-overlapping files; coordinate `services/tasks.ts` with task-default access owner.
3. After task-sheet tabs/creator work is integrated and verified, apply minimal picker prop/cache/UI/test change.
4. Coordinator verifies API regressions, UI untouched-parent behavior and coordinated CLI release before merge.

Document checks: all six specs passed Prettier; staged planning artifacts passed `git diff --cached --check`. Task-record validation confirmed all twelve records are `doing` with `agent` and all returned note counts match their recorded totals.

Actual checks: all applicable AGENTS and both CLI skills read; original/spec details and all returned notes read with matching counts; source and topology helper inspected, parent API test excerpts V6–V10 and task-sheet W1–W5 read, cross-project mutation test names inspected. **No runtime, DB, integration or UI tests run.** Future tests require a verified isolated local `prismage_test*`; shared-production DB is never permitted, and current test bootstrap itself runs migrations. No production migration/service/port access, deployment, permissions or real notification test is authorized here.
