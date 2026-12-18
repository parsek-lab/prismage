# Task-note notifications: implementation handover

## Scope and identity

- Task: **notifica nota su task** (`884121b0-71aa-40de-b9fc-b052777f1b16`).
- Reviewed specification: **Agent specification: notifica nota su task** (`4a71c214-8565-453b-bbf2-0864ec2a1432`), `docs/specs/agent-task-note-notifications.md`; coordinator reviewed the six planning documents at `148c87d64c3561cf9aa39f880df8f9f12f15415e` before authorizing this implementation.
- Branch: `feat/agent-contract-specs`; worktree: `/home/bandgaze/projects/prismage/prismage-app/.worktrees/agent-contract-specs`. Implementation is a separate commit after the planning commit; its exact hash is recorded in the task handover note.
- Worker: `prismage-app:prism-specs`; harness Pi; provider `openai-codex`; model `gpt-6.1-sol`; effort `high`.
- Actual Pi session: `01a1d63b-bfe8-77c7-9cda-792258eecca0`; session file `/home/bandgaze/.pi/agent/sessions/--home-bandgaze-projects-prismage-prismage-app--/2026-11-13T18-46-42-409Z_01a1d63b-bfe8-77c7-9cda-792258eecca0.jsonl`.
- Implementation supervisor task: `prism-note-events-20261113` (not the Pi session ID). The planning supervisor ID in older notes is historical.

No task-default permission changes, asset/name/private-team work, parent-picker changes, dashboard layout, shell badge palette, main edits, merge, push or deployment. Both original/specification tasks remain for coordinator/maintainer verification; this worker does not mark either done or automatically start dashboard work.

## Implemented contract

1. `task_note_added` is a shared notification type with `resourceType=note`, the real new note ID, current project ID and null payload. Current project context is assembled through existing authorization; note content and task title are not copied into the event or generic push payload.
2. Creation snapshots existing active subscribers before mentions can auto-subscribe others. Successful mention recipient IDs take precedence; merely appearing as an unsupported mention does not suppress a valid subscriber event. Author is excluded. Immediately before insertion the helper rechecks current subscription, active user, task and note read ACL, and the note's ownership by the supplied task. Project notes and ordinary note edits do not emit the new event.
3. The existing creation transaction includes note, mentions, subscriptions, notification rows and push enqueue. Storage/enqueue failure rolls everything back. List/count/show/dispatch check current note readability and, for task-owned notes, current task readability. Existing note/task moves retarget note events; detached notes use current note/project access, and deleted/unreadable resources disappear.
4. Push type defaults false for newly initialized accounts and existing accounts without a stored switch. Explicit opt-in uses existing revision/generation cutoffs; no historical enqueue, implicit master consent, browser enrollment or origin broadening. Existing origin-scoped outbox/delivery and content-free wire format are unchanged.
5. Notification presentation adds a cyan type border and translated text/settings labels; note navigation and selected context recognize the new type without treating the note ID as a task ID. Existing layout and colors for other types remain untouched. CLI help, schemas, bundled skill/docs, tests and release references support the new type.

## Additive migration and release gate

Prepared `drizzle/0038_task_note_added.sql`, journal entry 38 and `0038_snapshot.json`. SQL is only:

```sql
ALTER TYPE "public"."notification_type" ADD VALUE 'task_note_added';
```

Snapshot comparison against `0037_snapshot.json` verified matching `prevId` and no schema difference besides the new enum value and snapshot identity metadata. Migration regression replays prior migrations in a disposable schema, preserves existing notifications and account/type preferences, introduces no consent/history backfill, and verifies the new enum can be stored in notifications and type preferences after migration completion.

**Production release is not authorized.** Obtain explicit production migration approval before applying it, and coordinate matching server/web/CLI consumers across shared-DB instances before the producer emits this type. Old strict consumers can reject the expanded enum/preference vocabulary. Never deploy the producer against a database without the enum addition. Existing consent, origin isolation, secrets, browser permissions and scheduler activation are unchanged; no real pushes were sent.

## Exact local database proof (credentials omitted)

The existing local test credential source was parsed before any connection: `DATABASE_URL_TEST` host `localhost`, port `5432`, original database `prismage_test`. It was **not reused** as the test database. The main worktree's files were not modified. The implementation worktree has its own installed dependencies; `node_modules/shared` resolves to this worktree's `shared`, not another checkout.

- Administrative connection: loopback host `localhost:5432`, database `postgres`; server-reported address `::1/128`.
- Successful test database: **`prismage_test_noteevents5c413ef82d81`**. A uniqueness check against `pg_database` confirmed absence before `CREATE DATABASE`. It was newly created on that local server, not copied from any database and not shared-production Neon.
- Earlier attempt: **`prismage_test_noteevents_4fbb90d428e0`**, also newly created after the same loopback/uniqueness checks. It had zero public tables before bootstrap. Global setup migrated it, but the existing test setup rejected its extra underscore before running any tests. Rather than weaken the guard, the second unique database above was created with a guard-compatible name.
- Test execution environment explicitly used `DATABASE_URL_TEST` for the successful local DB and `DATABASE_URL=postgresql://unused.invalid/prismage_do_not_use` as a nonconnecting sentinel. Global setup targets `DATABASE_URL_TEST` for migration, and the test setup points runtime clients at that same local target. No production/shared URL was used for tests.
- Post-test SQL proof on the successful target: `current_database()=prismage_test_noteevents5c413ef82d81`, address `::1/128`; users=0, notes=0, notifications=0, push deliveries=0. Both disposable databases are retained for coordinator inspection; neither is an application/production database. No forced connection termination or shared resource cleanup was performed.

Sanitized proof/logs are under `/tmp/prism-note-events-*`; credential-bearing environment is outside the repository with mode `0600`. Credentials, tokens and private push material are not recorded here. Push tests create ephemeral test-only keys and use fake `.invalid` devices/transport; no real browser/device or provider was used.

## Verification actually executed

Commands ran in the isolated worktree. `--env-file=/tmp/prism-note-events-db.env` below names the private local-only test configuration, not a committed file.

| Check | Actual result |
| --- | --- |
| `node --env-file=/tmp/prism-note-events-db.env node_modules/vitest/vitest.mjs run --project server --project shared --project cli --maxWorkers 2 --testTimeout 15000` | **71 files / 1,172 tests passed**, final run 324.78 seconds, after final ownership/recheck guard and assertions. Includes existing ACL, mentions, notification resolution/context, push consent/origin/concurrency/dispatch and migration suites. |
| Targeted web command below, final run | **8 files / 100 tests passed**, 28.14 seconds. Includes new note labels/target/color/selected body and stale-error behavior, push settings, and immediately previous `0.6.0` dismissal regression. |
| Focused new route/migration suites | **2 files / 13 tests passed** before the final broader contract suite, which also includes them. Cases cover mention precedence/rejected mentions/self, edits/project notes, disabled/revoked users, post-capture note/task ACL and unsubscribe changes, task ownership mismatch, move/detach/delete resolution, storage/outbox rollback, missing/default-off preferences, explicit opt-in without historical delivery, generic fake push and dispatch cancellation after revocation. |
| `npm run typecheck` | **Passed** shared, server, web and CLI, final code. An initial new-fixture tuple typing error was fixed before successful reruns. |
| `npm run lint` | **Passed**, final code. |
| `npm run test:cli:distribution` | **Passed**, including normal `npm run build -w web` with CLI/service-worker prebuild, temporary local HTTP tarball installation, installed `--version`, new-type opt-in, note-event list/show and copied docs/skill checks. No database/provider dependency. Web build only warned about existing large chunks. |
| Snapshot-only schema comparison | **Passed**: enum value only; no table/column/consent changes. |
| Prettier on changed/new supported files; `git diff --check` | **Passed** before commit. |

Targeted web invocation:

```sh
node node_modules/vitest/vitest.mjs run --project web --maxWorkers 1 --testTimeout 15000 \
  web/src/features/notifications web/src/features/dashboard \
  web/src/features/push/push.test.tsx web/src/features/push/push-release.test.ts \
  web/src/components/cli-update-banner.test.tsx
```

### Broader-suite limits (not hidden)

- An initial unbounded all-project run timed out after 600 seconds, with an unrelated existing task-sheet 250-option test exceeding the default 5-second test limit. It is **not** a passing full-suite result.
- A subsequent complete web-only run with one worker and 15-second test timeout finished: **63 files passed / 1 file failed; 670 tests passed / 1 failed** (212.07 seconds). Failure: `web/src/features/tasks/task-sheet.test.tsx:489`, “retains a hidden description draft across tabs, cancelled discard and failed save,” where the dialog remained after Save. Both `task-sheet.tsx` and its test file are unchanged from `148c87d`. Baseline reproduction was not run, so this report does not assert the failure is proven pre-existing. It was left untouched because task-sheet changes belong to another worker and this task explicitly excludes them.
- The targeted notification/dashboard/push/notice suites passed again afterwards. This does not erase the broader web failure; coordinator must assess it independently before integration/release.
- Browser E2E/manual live UI, live provider push, production migration, deployment, production health checks and server bundle build were **not run**. All repository server/shared/CLI tests and workspace typechecks were run as reported above.

## CLI distribution evidence

`cli/package.json`, `package-lock.json` (`packages.cli.version`) and `shared/src/cli.ts` are all **0.7.0**, based on released **0.6.0**. The update notice remains version-scoped, with regression against dismissal of `0.6.0`. No other worker's `0.6.1` branch/code was read into or modified by this implementation; coordinator owns final integration/version adjustment.

Normal web prebuild regenerated `web/public/cli/prismage-cli.tgz`; extracted package manifest and temporary installed binary report **0.7.0**. Distribution verification confirms generated skill/INSTALL/API-COVERAGE copies exactly match their sources and the shipped static worker/manifest files match their sources. Generated distribution/build files remain ignored rather than committed.

Verified tarball SHA-256:

```text
53a3cb1a1e6c4e15bf5a2bf658364c34d7d640d0fc4172dbf7e80d7fc74cbee5
```

## Coordinator next action

Review the implementation commit and new tests, assess the separate unchanged task-sheet web failure, and independently verify this notification prerequisite before assigning dashboard implementation. Production migration/deployment and shared-instance compatibility remain separate release gates; this worker has not merged, pushed, deployed, changed permissions or marked tasks done.
