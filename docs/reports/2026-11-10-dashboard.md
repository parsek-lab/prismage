# Dashboard: unread notifications and project rows

Task: `c53719ee-1329-4d92-9060-2b9c78ae420f`.
Worker: `prismage-app:dashboard-c537`, Claude Sonnet, medium effort.
Implementation commit: `a43f175` on `feat/dashboard-c537`, based on `35e5687`.

## Changes

- Unread notifications are the first dashboard section. The existing notification API filters unread rows server-side, before its page limit. The section has independent loading, empty and error states, mark-on-click navigation and a mark-all-read action. When the response is truncated, it explicitly shows the rendered and total unread counts.
- The notification bell and dashboard reuse the same target/text helpers. The filtered query has its own cache key; existing notification invalidations refresh both filtered and unfiltered lists. Rendering the dashboard does not mark notifications read.
- The second section uses full-width project table rows instead of cards. Rows retain thumbnail/placeholder, project link, parent link, todo count and update age. Thumbnail dimensions, light/dark backgrounds and 4px padding are unchanged.
- A backward-compatible `hasTodoTasks` project filter selects projects with readable direct `todo` tasks before the server limit. Existing `hasOpenTasks` behavior remains unchanged. Doing-only projects no longer appear on the dashboard; child tasks qualify only their own project. No project-status or assignee restriction was introduced.
- English locale keys and `docs/PLAN.md` describe the new dashboard. No migrations, CLI version changes or new permission model.

## Coordinator verification

Executed against the feature worktree before merge:

- Full web suite: **240 passed**.
- Full CLI suite: **113 passed**.
- Dashboard project API tests: **6 passed**, covering todo eligibility, hidden overrides, children and filtering before the 200-project limit, as well as the existing open-task behavior.
- Project/core, collaboration and notification context/snapshot regressions: **26 passed**.
- Full workspace typecheck, ESLint on touched TypeScript source, production web build, and `git diff --check`: passed. The build also regenerated CLI 0.1.1 through the web prebuild hook.
- An additional full backend-suite attempt exceeded its 300-second command timeout without reaching a test summary. It is not counted as passing; the 32 targeted backend tests above completed independently on the isolated localhost `prismage_test_cli*` database.

The coordinator ran actual Chromium against the built React app with mocked API responses, at 1100px and 375px. Checks covered section order, separate filtered/unfiltered notification requests, all five notification types, task deep links, mark-on-click only, mark-all refreshing the dashboard and bell, long project names without page overflow, and 96x54 thumbnails with 4px padding. Screenshots were reviewed:

- `/tmp/prismage-dashboard-c537-1100.png`
- `/tmp/prismage-dashboard-c537-375.png`

Browser fixture script: `/tmp/prismage-dashboard-c537-browser.mjs`. These checks did not read or mutate real notifications. Real authenticated application behavior is not claimed from the mocked browser checks alone.

## Rollout

Update the clean terotero worktree to the verified main commit, build the web distribution (including its CLI prebuild), restart the existing API/web services and check local and public health endpoints. No migration is required. Do not redeploy Vercel or use the production database for test fixtures.
