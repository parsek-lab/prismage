# Dashboard B — Split inbox

Approved reference: `02-split-inbox.png` from the dashboard layout review, not the earlier aesthetic themes.
Worker: `prismage-app:dashboard-split-b` (new worker, Claude Sonnet, medium effort).
Implementation: `a2cc0a5`; coordinator follow-ups: `2d239cf`, `54d8145`.

## Delivered behavior

- Desktop: unread inbox and selected context in the left column, project rows on the right; stacked at narrow widths. A bounded, genuinely scrollable inbox keeps context reachable when notification text is long or the page is full.
- Selecting a notification previews it without navigating or writing read state. Explicit per-item and bulk read actions use existing mutations. Selected context survives the notification leaving the inbox; opening it does not repeat a successful explicit read action.
- Task notifications load only their selected task. Writable tasks have functional status and assignee selectors; read-only tasks show values. Due date/tags, the latest readable note and first readable asset are compact previews; complete editing remains in the task sheet. Project and note notifications use their own links, never a task-detail request.
- The corresponding eligible project is highlighted and receives a synchronized task summary. Existing todo-only eligibility, ordering/cap, parent links and thumbnail styling are preserved. Completing a project's last todo task can remove that row without discarding selected context.
- Refetch errors hide cached task details/controls and cached note/asset previews. The task's current project determines its highlight/deep link after a move, rather than a stale notification snapshot. Bulk read remembers the selected notification even if it is no longer in the fetched page.
- English i18n and roadmap documentation updated. No API, schema, database, CLI version, global theme or infrastructure changes.

## Independent coordinator checks

- Full web and CLI suites: **369 passed** (45 files), including four added cache/read-state/move regressions.
- Full workspace typecheck, targeted ESLint, touched-file formatting, `git diff --check`, production web build: passed.
- Actual CLI tarball HTTP-installation regression smoke: passed (CLI 0.1.1).
- Actual Chromium at **1440px and 375px**, against the production web build with mocked API responses: passed. Verified no initial task fetch or writes, selection without read writes, actual Radix assignee/status interactions and PATCH payloads, synchronized inline summary, project removal after last-todo completion, non-task notification handling without task fetches, read-only controls, explicit read retaining selection, cached task 404 hiding details, recovery, mark-all refreshing the bell, no duplicate read on Open task, and no page-wide horizontal overflow. Note/asset previews and download target were checked.

Browser script: `/tmp/prismage-split-b-browser-verify.mjs`.
Screenshots: `/tmp/prismage-split-b-verify-1440.png`, `/tmp/prismage-split-b-verify-375.png`.
Worker also produced staged desktop/mobile screenshots in `/tmp/prismage-split-b-shots/`.

## Limits and rollout

Browser mutation checks used mocked APIs, not production task or notification writes. No new backend code was introduced, and backend suites were not rerun for this frontend-only change. UI permission handling does not replace server authorization.

Integrate the verified feature branch into main, update the clean terotero worktree, build web (including the CLI prebuild), restart its existing services, and check local/public health. No migration or Vercel deployment is required. The separate hostname migration remains blocked and must not be resumed implicitly by this dashboard release.
