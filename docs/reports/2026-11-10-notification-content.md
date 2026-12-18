# Split inbox correction: selected notification content

## Reported mismatch

The selected-context panel fetched task fields and supporting previews but omitted the selected task notification's actual event message, actor and timestamp. Note mentions only showed a generic summary instead of the referenced note body. This did not fulfill the approved layout's selected-notification content behavior.

## Correction

- Always display the selected notification's event text, actor/avatar, project and localized timestamp. Historical status changes remain distinct from the task's current status.
- Display the selected task's actual description using the existing safe Markdown/mention renderer, alongside the existing controls and contextual note/attachment previews.
- For note mentions, fetch the exact `resourceId` through existing `GET /api/notes/:id`, not a latest-task-note lookup. Render its full Markdown content; hide cached note content after a failed refetch. Its query uses the existing project-note invalidation prefix.
- Selection still performs no navigation or read write. Existing status/assignee controls, explicit read actions, context retention, project highlighting and responsive layout remain unchanged. No new API, schema, database or infrastructure changes.

## Independent verification

- Full web and CLI suites: **373 passed**, including selected-event/history, task Markdown, exact-mentioned-note, cached-note error and note-hook invalidation regressions.
- Full workspace typecheck, targeted ESLint, production web build and diff checks: passed.
- Actual Chromium with mocked APIs at **1440px and 375px**: event text/timestamp, task description and exact referenced-note Markdown verified. Repeated assignee/status PATCH, eligibility refresh, read-only task, non-task selection, explicit read retention, cached task 404, mark-all and duplicate-read regression checks passed. No page-wide horizontal overflow.
- Screenshot paths: `/tmp/prismage-notification-content-task-1440.png`, `/tmp/prismage-notification-content-task-375.png`, `/tmp/prismage-notification-content-note-1440.png`, `/tmp/prismage-notification-content-note-375.png`.
- Script: `/tmp/prismage-notification-content-browser.mjs`.

Browser data and mutations were mocked; no production notification was marked read or task edited during verification. Deployment uses the existing terotero instance and requires no migration. The blocked hostname migration is unrelated and unchanged.
