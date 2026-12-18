# Blocked status: release readiness and rollout plan

- Status: **plan for approval only. Nothing in this document has been executed.** It prepares gates D5 (production migration, all-origin write hold, cutover, rollback) and D6 (CLI publication and deploy) of the accepted contract `docs/specs/agent-task-blocked-status.md` at `caf746b9cf7787b6a4aee8380ded604eecb80220`. That contract is not on this branch; it is cited by its accepted commit.
- Parent task: `aggiungere lo stato "blocked"` (`c8c8f43b-d376-420f-93dc-0be802b15bb7`). Readiness task: `Release readiness: blocked status on current main and rollout plan` (`4385d77f-1b8e-4eec-bdc6-739bb7e6e998`).
- Candidate: `main` at `d362f38269e6c24ca6d714ee0e1d54e388c4383f` (CLI `0.15.1`, last migration `0039_service_identities`) merged with the accepted Blocked chain `2a06492172b50fca3d8e805d58b3bd622ee9c2a4` (base `804d040`). CLI `0.16.0`, not published. No asset migration (`0041`/`0042`) is part of this release.

## 1. What the release changes in the shared database

- One migration, `drizzle/0040_flashy_sharon_carter.sql`, journal `when 1794767427392`, SHA-256 `170621c6184c7938bb7ee7392dc527cdc45d12a937c1ce2ca3b21e569b741c13`:
  `ALTER TYPE "public"."task_status" ADD VALUE 'blocked' BEFORE 'done';`
- No DML, no backfill, no table rewrite. Existing rows keep their labels.
- The migrator applies all pending migrations in one transaction and selects them by `when`, not by name. `0040` is newer than `0039` (`1794630665252`), so it is applied.
- PostgreSQL has no `DROP VALUE`: the label cannot be removed without recreating the type.
- **NOT VERIFIED:** the production PostgreSQL/Neon version and the exact lock taken by `ALTER TYPE … ADD VALUE` on it. The approval request must quote the PostgreSQL documentation for that exact version. Local proof ran on PostgreSQL 16.15 only.

## 2. Who reads and writes `blocked`

The code is one release: server, web and CLI bundle the same shared enum. Running origins are not upgraded by a merge.

| Party                                          | Writes `blocked`?                                                                | Reads a `blocked` row or payload                                                                                                                                                                                                                     |
| ---------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New server (any origin)                        | Yes, through task create/update, and `task_status_changed` notification payloads | Yes                                                                                                                                                                                                                                                  |
| Old server (any origin still on `0.15.1` code) | No: its shared schemas reject `blocked` input                                    | **Fails with 500**: `taskSchema.parse` (`server/src/services/tasks.ts:218`) and `notificationSchema.parse` (`server/src/services/notifications.ts:109`) are strict, so any task list/detail or notification list that contains a blocked value fails |
| Old web tab (bundle loaded before the release) | No                                                                               | The whole list or detail shows its error state until reload (accepted under D1)                                                                                                                                                                      |
| Installed CLI `<= 0.15.1`                      | No (rejects `--status blocked` locally)                                          | `tasks attach` and `notes create --task` fail on a blocked task; `VERSION_MISMATCH` is the update message (accepted under D1)                                                                                                                        |
| Third-party scripts with strict enums          | Unknown                                                                          | May reject the value                                                                                                                                                                                                                                 |
| Push delivery                                  | No                                                                               | The push body carries no status (`server/src/services/push-delivery.ts:566-574`); push ships disabled unless separately activated                                                                                                                    |

Therefore the only hazard that must be prevented, not just accepted, is an **old server origin reading the shared database after the first `blocked` value exists**.

## 3. Origins

- Maintainer-reported inventory (not independently inspected): exactly two server origins read the production database, the Vercel production deployment and the self-hosted instance. The maintainer reports no other origins, older deployments or previews that read it.
- **NOT VERIFIED:** their live code versions, the production PostgreSQL version and lock behavior, the existence and restore procedure of a current backup, and how each origin is actually stopped and started. This document did not inspect production, Vercel, the reverse proxy, environments or services.

## 4. Compatibility invariant and what the source supports

- **Invariant:** every old-code server reader has stopped serving **before any new-code server accepts writes**. An old reader must never be online after the first possible `blocked` write.
- The source has **no** maintenance mode, read-only switch or feature flag that can hold back `blocked` writes on a new server. `TASK_NOTE_NOTIFICATIONS_ENABLED` and `PUSH_ENABLED` gate other producers only. Old servers cannot write `blocked`: their validation rejects it.
- Proposed hold, using operator actions only and no new code: a maintenance window in which **both** origins stop serving, the additive migration is applied, the first origin starts on the new code, and the second origin stays off until it also runs the new code. Whether each origin can be stopped and kept off this way is an operator capability that this document has not verified.
- **Consequence for the first new origin:** if it is public and not otherwise held, a customer can write `blocked` **immediately** after it starts, before any controlled check. From that moment, rolling either origin back to old code is unsafe (section 6). This plan does not promise zero `blocked` values until the controlled test, and a backup does not undo such writes.
- **Unresolved:** a stricter requirement, "no `blocked` writes until both origins are verified live", needs an operational mechanism that keeps the first new origin closed to users while it is checked. No such mechanism is proven from the source; it needs a separate infrastructure decision, not new application code.
- Stopped during the window: all requests to both origins, then to the second origin until its upgrade. Read impact: users of a stopped origin get no service; old tabs need a reload and installed CLIs an update (D1).

## 5. Proposed sequence (each step needs the D5/D6 approval first)

1. **Offline checks before any traffic change.** Exact release commit, migration SHA-256 `170621c6184c7938bb7ee7392dc527cdc45d12a937c1ce2ca3b21e569b741c13`, private CLI `0.16.0` tarball digest `c1f68152658acbb2bd7a25199c86062f4524f16d1d77dc5678e76f5b3e1ccad3`, the two-origin inventory (section 3).
2. **Backup and preflight.** Confirm a restorable production backup (not an automatic rollback). Confirm the production PostgreSQL version and lock behavior (section 1). Read-only preflight, run by the maintainer with production credentials outside this repository:
   - `select max(created_at) from drizzle.__drizzle_migrations;` must equal `1794630665252` (`0039`).
   - `select e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'task_status' order by e.enumsortorder;` must return `todo, doing, done, archived`.
3. **Stop both origins.** Confirm that neither serves requests.
4. **Migrate.** Apply the additive migration once (`npm run db:migrate` with the production `DATABASE_URL`, from a machine holding it; builds never migrate). Verify: enum order `todo, doing, blocked, done, archived`; newest migration `created_at = 1794767427392` with the hash above.
5. **Start the first origin on the new code only.** From this point it may receive customer `blocked` writes (section 4). Check on it, with no old reader running: health answers, served CLI version and `/cli/prismage-cli.tgz` report `0.16.0`, a task list and a notification list load.
6. **Upgrade the second origin while it stays off, then start it on the new code only.** Repeat the checks of step 5 on it.
7. **Controlled first `blocked` write** (separate explicit approval): on an isolated, identified test task created for this purpose, set Blocked; check the purple status, the list defaults, the dashboard todo-only behavior and the `task_status_changed` notification on both origins. No existing customer row is changed.
8. **Clients:** old tabs need a reload and installed CLIs `prismage update` (D1). The CLI update notice is version-scoped and appears again for `0.16.0`.

## 6. Rollback limits

- **Before the first new origin starts (steps 1–4):** the code is not live; the additive label can stay. Old code is compatible with it while no row or payload holds `blocked`.
- **From the moment the first new origin starts:** treat `blocked` values as possibly present. Never start old code on any origin, and never convert or delete rows, without a separately approved disposition. A read-only check (`select count(*) from tasks where status = 'blocked';` and `select count(*) from notifications where payload->>'oldStatus' = 'blocked' or payload->>'newStatus' = 'blocked';`, both `0`) is only a precondition for asking that approval, not an automatic permission. Prefer keeping the affected origin off and rolling forward with a compatible fix.
- The enum label cannot be removed (no `DROP VALUE`; section 1).

## 7. Approvals requested

- **D5:** production migration `0040` (section 1), the two-origin maintenance window and its downtime (section 4), the sequence of section 5, and the rollback limits of section 6, including that customers may write `blocked` as soon as the first new origin starts.
- **D6:** publication and deploy of CLI `0.16.0` with the web release on both origins, including the served tarball.
- Controlled first Blocked write on an isolated test task: separate approval.
- Changelog: an English proposal goes to the maintainer per the local operations; nothing is committed without approval.
