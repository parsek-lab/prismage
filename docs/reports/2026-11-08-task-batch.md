# Task batch: 2026-11-08

## Scope and priorities

The coordinator fetched all 17 todo tasks and their descriptions through the Prismage CLI. Tasks already marked done were excluded.

1. Security: project deletion UI requires admin mode; actual server admin and project-access authorization remain mandatory.
2. Correctness: missing tag suggestions, note notification destinations and self-mention rendering.
3. Behavior: open-task dashboard eligibility, useful notification names/destinations, task search/filtering and Hide done.
4. Usability: dashboard cards, task metadata/density, touch targets, accessible names and mobile project header.
5. Clarity: effective project access, archived-client inclusion and in-app unknown-route recovery.

### Ranked task inventory

Independent low-priority work may run alongside higher-priority work when file ownership does not overlap. Shared tasks are closed only after all contributing areas pass integration checks.

| Rank | Task ID | English scope |
| --- | --- | --- |
| 1 | `9cef2c22-3e77-42fa-bc15-431ff998051c` | Admin-mode project deletion |
| 2 | `68829743-c7be-449a-b896-24a296acb179` | Repair task tag suggestions |
| 3 | `8f3150a3-053d-4079-b5db-a85ea17b285e` | Note mentions open Notes |
| 4 | `c8e3f20f-87b8-4890-9fdb-238b84cfdc9f` | Render self mentions as names |
| 5 | `0f9cea4e-1375-48a3-b282-1a51e1afcf7f` | Dashboard eligibility from readable open tasks |
| 6 | `5d1e4d73-0727-4427-815e-64a62b9f7ba6` | Consistent dashboard cards and relationships |
| 7 | `c0f7d135-1a87-4775-a7ad-8a4936c87e70` | Bell badge geometry and count name |
| 8 | `9e7afdf4-3fdc-497a-a8a8-c2c2e6f466b6` | Identifiable, actionable notifications |
| 9 | `9682e396-5766-424e-b708-11a67d298b02` | Project/task search and combined filters |
| 10 | `81f8b487-f614-4986-8103-9ed42ba22427` | Hide done switch |
| 11 | `2c0764fb-1458-4ea3-8b8e-c6223da198a2` | Task tags, no description preview or zero counters |
| 12 | `efd36eca-2c10-4a23-96f2-992b28d5e1d4` | Compact mobile task rows |
| 13 | `2a0ec770-04a8-4e71-abca-c367d6bea8d5` | Operable touch targets |
| 14 | `d77c3e57-34b1-42aa-bb21-c82272ab764d` | Computed control names and mobile project header |
| 15 | `6304bbb5-d077-4941-85ed-8ff2fa51d416` | In-app unknown-route recovery |
| 16 | `819e0805-2b07-4234-901e-2708c1f75781` | Clear archived-client inclusion semantics |
| 17 | `0191c05a-d913-457f-8e47-2bbbbd457eef` | Current effective project access labels |

## Parallel ownership

Each implementation worker uses its own Git worktree. The coordinator integrates branches and resolves shared translations sequentially.

| Worker | Responsibility | Model / effort |
| --- | --- | --- |
| `prismage-app:batch-api` | Authorized task filters/options, tag suggestions, dashboard eligibility, API hooks/cache | `openai-codex/gpt-6.1-sol` / high |
| `prismage-app:batch-notifications` | Notification context/backend/UI, self mentions, note links, bell badge | `openai-codex/gpt-6.1-sol` / high |
| `prismage-app:batch-tasks` | Shared task UI, filters, metadata, compact rows and touch controls | `openai-codex/gpt-6.1-sol` / high |
| `prismage-app:batch-projects` | Project admin-mode UI, dashboard cards, access labels, project header | `openai-codex/gpt-6.1-sol` / medium |
| `prismage-app:batch-isolated` | Catch-all page and archived-client copy/feedback | `deepseek/deepseek-flash` / high |

`prismage-app:batch-spec` supplied the initial technical specification using `openai-codex/gpt-6.1-sol` / high. All assignments have launcher supervision and a read-only 10-second inbox watcher.

## Recorded decisions

- Latest `main` is the baseline. The historical title-as-edit-trigger header was superseded by later dedicated Edit/header changes. Multi-project task support was explicitly reverted. This batch preserves the current single-project task model and dedicated Edit affordance.
- Dashboard eligibility is any readable project with at least one direct, readable todo/doing task, regardless of assignee or project status. No child-to-parent qualification rollup. Projects discovery remains unchanged.
- Task filtering happens server-side before the existing list cap. Filter options must not disclose hidden tasks, projects or assignees. Filter-excluded task deep links remain usable.
- Actual project levels are read/write. Browser admin mode never grants server permissions.
- Notification names/access are assembled from currently authorized data; historical persisted payloads require no migration.
- Archived-client filtering includes active plus archived clients; it is not archived-only.
- Tag suggestions share readable property, task and ready asset-link tags; no production data repair is required.
- No database migrations are planned. Backend workers have separate disposable local test databases. Browser verification uses a third disposable database and ports 3004/5176, never stable ports.

## Coordinator verification

Baseline before integration:

- `npm run typecheck`: passed.
- `npm test`: 67 files, 730 tests passed.
- Headless Chromium at 390/820/1440px: no task/project page overflow or browser errors in the synthetic fixtures. Baseline task rows measured 213.25–238.25px at 390px.

First integrated milestone:

- Task `6304bbb5-d077-4941-85ed-8ff2fa51d416`: authenticated unknown routes retain the app shell and Dashboard recovery.
- Task `819e0805-2b07-4234-901e-2708c1f75781`: archived-client semantics clarified with existing badges preserved.
- Coordinator reran 9 targeted tests and web typecheck; both passed. Added an explicitly associated/localized checkbox name and description, plus mobile wrapping.
- Real Chromium verified nested unknown-route recovery and active-plus-archived results at 390px without overflow.
- Changes merged into `main`; stable worktree was clean, updated, built and restarted. API and web health checks both returned 200. Both tasks were updated to done through the CLI.

### Final integrated verification

All five implementation branches are integrated into `main`; the coordinator reviewed worker reports and reran verification against the integrated source, rather than relying on end-of-turn notifications.

- Shared/server/web/CLI typecheck: passed.
- Complete server + CLI suites: 42 files, **592 tests passed**.
- Complete web suite: 36 files, **223 tests passed**. Total unit/integration tests: **815 passed**.
- Targeted Chromium suites: **19 tests passed**: 5 project/dashboard, 5 notification/mention and 9 task-layout/order tests. The latter includes the existing database-backed personal-order regression. These are targeted suites, not a claim that every existing E2E file was executed.
- Independent HTTP checks: 9 passed for dashboard eligibility, normal discovery, filtered visibility/literal matching, rejected contradictory filters, safe facets, task-only tag suggestions, legacy notification context, non-admin deletion denial and no admin hidden-project bypass. Mutation requests included the required CSRF header; the initial harness omission was corrected before accepting those authorization results.
- Independent authenticated Chromium smoke checks passed for the 404 shell, archived inclusion, access labels, admin-mode-off deletion visibility, self-mention rendering, dashboard qualification, tag/zero-counter presentation, Hide done, excluded-task deep links and note-notification navigation/read state. No browser JavaScript errors were observed.
- Real task rows at 390px measured **140–141px**, versus **213.25–238.25px** before, without page overflow at 390/820/1440px. Authored task browser tests additionally cover 320px, computed control names, target bounds, keyboard/pointer DnD and touch scrolling.
- Actual UI task creation, completion and reopening each refreshed dashboard eligibility without a page reload. API/hook suites cover deletion/move invalidation and authorization-sensitive eligibility.
- Full CLI/server/web build: passed. Existing bundle-size warnings remain unchanged in scope.
- Source lint (`npx eslint server/src shared/src cli/src web/src e2e`) and formatting checks on changed TS/TSX/JSON files: passed. The broader `npm run lint` command timed out after 120 seconds in this checkout; no success is claimed for that command.

### Independent review and correction

The read-only reviewer found one concrete P2 snapshot race and no P0/P1 findings in the inspected implementation: notification context could reflect a moved resource's destination while the DTO retained its earlier project ID. The coordinator fixed it so destination and authorized context use the same rechecked selection. Both an isolated query-snapshot test and a real-database mid-assembly move/source-access-revocation regression pass. No unresolved finding remains from that review; it is not a claim of exhaustive security certification.

### Deployment/completion gate

No new migrations were added. Final source verification is complete. Stable update, health checks and CLI completion-state reconciliation are performed by the coordinator after this report's commit.

### Explicit limitations

Actual desktop screen-reader testing, Firefox/WebKit, native mobile devices and an explicit 200% zoom audit were not performed. Programmatic computed names, Chromium keyboard behavior, responsive geometry and emulated touch were tested; no complete WCAG-conformance claim is made. All runtime fixtures used disposable local test data, not production accounts. Existing old task descriptions do not supersede later intentional Git changes described above.
