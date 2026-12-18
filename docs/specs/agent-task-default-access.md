# Task access defaults and the read-only assignee confirmation — implementation contract

## Identity and readiness

- Parent: **default permessi task read only** (`ebeca25f-868d-4be4-8e48-48693f3cc807`).
- Specification: **Agent specification: default permessi task read only** (`97fb05e3-d7e6-431a-8cdb-628af060afe8`).
- Product authorization: maintainer note `1c05ca10-875a-4de3-a4fb-80dd593e7bf4` (binding), with the earlier maintainer notes `3e35aca5-6d18-49d6-99fd-b0b16445e7e8`, `a53c53bc-baae-428e-8c72-4a8f693fbd07` and `6533b8a0-3e11-44a7-9241-de458f8d3f39`.
- Rejected revision: `e8b1aa4` (branch `docs/agent-access-spec-review`). Independent review: `/tmp/prismage-access-review-20261114.md`, verdict NOT APPROVED, findings B1-B4 and C1-C9. This revision corrects every finding; the response matrix is in the last section.
- Source baseline: `main` `f303200fcf30abdcae518e604c9189b3a6dc4be5`. Every `file:line` below refers to that commit. The review was written against `d5af992`; its line numbers were re-checked and corrected where they moved. Unqualified `tasks.ts`, `teams.ts`, `users.ts`, `projects.ts` and `assets.ts` mean `server/src/services/…`; `authz/…` means `server/src/authz/…`.
- Released CLI at the baseline: `0.11.0` (`cli/package.json:3`, `package-lock.json` `packages.cli.version`, `shared/src/cli.ts:4`). `0.10.0` shipped with the merged agent-user change (`1dccbce`), `0.11.0` with encrypted properties (`f303200`).
- Status: **specification finalized by the coordinator for a separately supervised implementation**, subject to the runtime acceptance tests below. Coordinator static source review is not a runtime race/deadlock proof. D1, D2, move behaviour and the privacy limitation are explicitly confirmed in the notes below. Both tasks stay `doing`; no source, schema, config, dependency, version or build change is made by this documentation revision.

## Objective

1. New tasks default normal project teams to task read. When the new task is assigned to another person, teams that already have project write get task write. Private teams are always write. Defaults apply at creation only and are never recomputed.
2. A save must never silently leave the assignee read-only. Before such a save, the editor answers one question (Yes = make the task editable, No = save read-only, Cancel = save nothing). The answer is applied atomically, and it is refused when the state it was given against has changed.

## Decision status

### Binding product decisions (note `1c05ca10…`), not reopened here

| Item              | Binding answer                                                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Creation defaults | Private teams write. Other teams read. Assigned to another person: write only for teams that already have project write. Never recomputed on later reassignment.                   |
| When to ask       | Create when the assignee would only read. Reassign when the new assignee would only read. Teams edit when the assignee goes from write to read.                                    |
| When not to ask   | Title, description or due-date edits. A teams edit when the assignee was already read-only and stays read-only.                                                                    |
| Self-assignment   | Same rules, on effective permissions.                                                                                                                                              |
| Dialog text       | The Italian sentence in note `1c05ca10…` §3 (also in `a53c53bc…`), copied verbatim into the `it` locale only.                                                                      |
| Yes               | Write for the task's associated teams, even above their project level. All their members benefit. No project grant change, no new team or member, no per-user grant (`6533b8a0…`). |
| No                | Save without adding write, keeping the team changes made in the form. No extra message. Valid for this save only; nothing persisted.                                               |
| Cancel / close    | Nothing is saved.                                                                                                                                                                  |
| Yes disabled      | With a visible reason when it cannot give the assignee write: no associated team, or the assignee is in none of them.                                                              |
| Concurrency       | If permissions change while the dialog is open, block the save and ask for a reload. Never overwrite.                                                                              |
| CLI               | Interactive: stop before saving and offer Yes / No / Cancel. No interactive terminal: error, nothing saved.                                                                        |

### Technical corrections in this revision

Everything else in this file is an engineering contract that implements those answers. The review's B1-B4 and C1-C9 are all technical; none adds a product choice. They are mapped in the response matrix.

### Additional decisions confirmed on 2026-11-14

| Id      | Confirmed policy                                                                                                                                                                                                                                                                                         | Maintainer decision note               |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| D1      | Fix the associated team set at creation, always using an explicit override even when defaults equal project levels. Later-added project teams get no automatic task access. New members of an already-associated team still obtain that team's current grants; this is not a frozen membership snapshot. | `e9070c66-54a4-43a1-a947-80d62987ba8d` |
| D2      | Do not audit save attempts stopped by the confirmation gate. Keep existing audit behaviour for committed changes only; no separate outside-transaction refusal audit.                                                                                                                                    | `b8446e9b-11e4-46cb-9575-fa296f2faa6c` |
| Move    | Keep existing behaviour: a task moved to another project inherits destination project permissions and loses its source override. This does not authorize unrelated asset-move exceptions.                                                                                                                | `692f35a2-35ee-4415-8fa6-c1e0610a0d53` |
| Privacy | The maintainer explicitly accepts the disclosed silent membership-inference limitation while retaining D2. Do not disclose membership lists or silently add refusal auditing.                                                                                                                            | `4871ea93-219b-4c06-b0db-94f9bdb518e1` |

D1 and D2 are no longer open product questions. Remaining engineering issues must be proven by the acceptance tests, not silently treated as verified.

### Consequences and limitations (ACK), not new product choices

- **ACK-1 (C3, confirmed D1)** An explicit creation override freezes the team audience. A team added to the project later gets no access, not even read, to tasks created under this contract. Today such a team inherits access (`server/src/services/tasks.ts:486-502` inserts without `teamOverride`).
- **ACK-2 (C3, explicitly confirmed)** Moving a task resets it to inherited (`server/src/services/tasks.ts:777`, `teamOverride: false`). A moved task loses its creation defaults. A move is not a confirmation trigger, so no dialog appears. This contract keeps today's move behaviour.
- **ACK-3 (C3)** Every operation that needs task write is denied to members of normal teams on read-default tasks: status and every other edit (`tasks.ts:534`), move (`:711`), delete (`:815`), subscribing someone else (`server/src/authz/task-subscribers.ts:29`), deleting a task-owned link (`server/src/services/assets.ts:413`), editing other people's task-owned notes and links that inherit the task's access (`server/src/authz/items.ts:41-45`). It also applies to subtree operations by the parent's editor: completing or archiving a parent whose read-default subtask the editor cannot write gives `403 SUBTASKS_FORBIDDEN` (`tasks.ts:584-585`), and so does moving it (`tasks.ts:728-729`).
- **ACK-4 (C3)** Quick add and other self-assigned or unassigned creations make the creator's own normal teammates read-only on the new task.
- **ACK-5 (C1)** Under the current ACL the disabled-Yes state cannot occur in practice: whenever the gate fires, the assignee is a member of an associated team (proof in _Eligibility_). The disabled-Yes UI is kept as approved, but only as defensive code.
- **ACK-6 (C6, explicitly accepted)** The gate lets any task writer test, with no side effects, whether an active user belongs to a project team. See _Privacy_.
- **ACK-7 (C8)** The audit cannot tell Yes from No: `item.teams` stores team ids only (`server/src/services/teams.ts:263-269`). Every create now writes one `item.teams` entry.
- **ACK-8 (C9)** Create is not idempotent. Two answers to the same create gate (two windows, or a manual re-run) create two tasks.

## Inspected current behaviour (at `f303200`)

1. Effective level, `server/src/authz/items.ts:27-51`: project read **and** (creator, or no override and the inherited project level, or an override row at the level for a team that holds the user). `canItem` (`:66-80`) also requires the user to be `active` (`server/src/authz/projects.ts:16-18`). The assignee is not a grant, and admin is not a bypass.
2. `validateItemTeams` (`server/src/authz/teams.ts:76-107`) locks the project `FOR SHARE`, accepts project teams only, defaults an omitted level to write and rejects `read` on a private team (`PRIVATE_TEAM_LEVEL`). It does not cap levels: an override can exceed the project level.
3. `createTask` (`server/src/services/tasks.ts:472-518`): project write, parent checks, `activeAssignee` (unlocked read, `:460-464`), insert (inherited), post-insert `requireAssigneeCanRead` (`:503`), subscriptions, assignment notification, mentions. It takes no project lock. The insert takes `KEY SHARE` on the project through the foreign key.
4. `updateTask` (`tasks.ts:520-638`): row lock `FOR NO KEY UPDATE` (`:533`), `requireItem(write)` (`:534`), archived check (`:535-543`), parent checks, subtask checks (`SUBTASKS_ARCHIVE_REQUIRED`, `SUBTASKS_OPEN`, `SUBTASKS_FORBIDDEN`, `:557-586`), `activeAssignee` (`:587`), subtask cascade writes and notifications (`:588-605`), row update (`:606-614`), `replaceItemTeams` when `teams` is present (`:616`), post-write `requireAssigneeCanRead` when the assignee or the teams changed (`:619-620`), subscriptions and notifications.
5. `transaction(topology, fn)` (`tasks.ts:447-448`): with topology it is `topologyTransaction`, which retries `40P01`/`40001` three times, then gives `409 CONFLICT` (`server/src/services/task-topology.ts:34-49`). Without topology it is a plain transaction with no retry, so a deadlock becomes `500 INTERNAL_ERROR` (`server/src/lib/errors.ts:50-61`).
6. Mutations that can change a user's effective level on a task, and their locks:

   | Mutation                                     | Path                                                                                                                      | Locks                                                                                                                                           |
   | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
   | Task override rows / `teamOverride`          | `updateTask` → `replaceItemTeams` (`teams.ts:249-270`)                                                                    | task row `FOR NO KEY UPDATE`, project `FOR SHARE`                                                                                               |
   | Task override reset                          | `moveTask` / `moveOneTask` (`tasks.ts:708-805`)                                                                           | topology lock, task rows `FOR NO KEY UPDATE`                                                                                                    |
   | Project team set or levels, override cleanup | `replaceProjectTeams`, `replaceAdminProjectTeams` → `setTeams` (`projects.ts:336-396`)                                    | project `FOR UPDATE`, teams `FOR SHARE`                                                                                                         |
   | Project deletion                             | `deleteProject` (`projects.ts:434-456`)                                                                                   | topology lock, project `FOR UPDATE`, cascading task deletes                                                                                     |
   | Other project writes                         | `updateProject` (`projects.ts:229-242`)                                                                                   | project `FOR UPDATE`                                                                                                                            |
   | Team membership by team                      | `replaceTeamMembers` (`teams.ts:167-193`)                                                                                 | `users FOR SHARE` for the **new** member list only (a removed user is not locked), team `FOR UPDATE`, delete plus re-insert of every member row |
   | Team membership by user                      | `updateUser` → `setUserTeams` (`users.ts:128-222`, `teams.ts:196-228`)                                                    | admin rows `FOR UPDATE`, target user `FOR UPDATE`, teams `FOR SHARE`                                                                            |
   | User status                                  | `updateUser` (disable / enable); `startSession` (`server/src/services/auth.ts:85-95`, invited → active, only adds access) | user row `FOR UPDATE` / row update                                                                                                              |
   | Team rename or delete                        | `renameTeam`, `deleteTeam` (`teams.ts:129-164`)                                                                           | team `FOR UPDATE`; delete refused while any project uses it                                                                                     |

   No other code inserts into or deletes from `team_members` (private-team membership comes from the `users` insert trigger and is fixed). `item_teams.team_id` references `teams` (`server/src/db/schema/teams.ts:75-77`), so inserting an override row takes `KEY SHARE` on the team row, which conflicts with `lockTeam`'s `FOR UPDATE`.

7. Service identities (merged in `1dccbce`): created `active` with no private team (`users.ts:85-97`), so they belong to normal teams only. They are disabled through `updateUser` like people. `activeAssignee` accepts any `active` user, service users included, and the rules below make no difference between kinds.
8. Error transport drops everything but the code. Server `ErrorBody` (`server/src/lib/errors.ts:10-17`) and shared `apiErrorSchema` (`shared/src/auth.ts:175-182`, `strictObject`) list the allowed keys. Web `ApiClientError(code, status)` (`web/src/lib/api.ts:7-14`, `:33-39`) and CLI `Client.request` (`cli/src/context.ts:187-196`, envelope `{ error: { code } }`) keep only the code.
9. Web task writers: `TaskForm` create (`web/src/features/tasks/task-sheet.tsx:141-157`, via `useCreateTask`, which bypasses the confirmation hook) for the plain draft, the quick-add draft (`new-task-bar.tsx:92-105`, assignee preset to the caller but editable) and the subtask draft (`task-sheet.tsx:582-590`); `TaskForm` edit (`task-sheet.tsx:159-181`); the inline assignee selects in `tasks-tab.tsx:336` and `dashboard/selected-context.tsx:82`. Every update goes through `useConfirmedTaskUpdate` (`use-confirmed-task-update.tsx`), whose confirm `send` (`:81-89`) has no `onError` routing. `ConfirmDialog` hard-codes `variant="destructive"` (`components/confirm-dialog.tsx:53`) and has one action.
10. CLI: `Client.confirm` returns early on `--yes` and refuses without a TTY (`context.ts:201-205`). `tasks create` and `tasks update` do not accept `--yes`: `allowFlags` rejects it before any request (`cli/src/commands/tasks.ts:205-214`, `:222-236`, `context.ts:229-233`). `isTTY` is `process.stdin.isTTY` (`context.ts:140`). Exit codes: 409 → 6, `CliError` default → 2 (`context.ts:143`, `cli/src/config.ts:7-15`). `tasks create` has no `--teams` flag; `createTaskSchema` has no `teams` field (`shared/src/tasks.ts:163-172`).
11. `updateTaskSchema` (`shared/src/tasks.ts:173-195`) refines `Object.keys(value).length > 0`, so a body with only unknown-to-the-service keys would pass that refine.
12. Push delivery rows are written inside the caller's transaction (`server/src/services/push-delivery.ts:43-63`), so a rolled-back request leaves no notification, push delivery, subscription or audit.
13. Test helpers for lock races already exist: `holdTransaction`, `holdRowLock`, `waitForWaiters`, `waitForBlocked` (`server/src/test/locks.ts`).

## Definitions

- **Saved ACL**: the stored `teamOverride` and `item_teams` rows of the task, plus `current.assigneeId`.
- **Pending ACL**: what the request would store. Update: `teams` absent ⇒ the saved ACL; `teams: null` ⇒ inherited; `teams: [...]` ⇒ that validated list. Create: the creation defaults.
- **Target**: the resulting assignee. Update: `input.assigneeId` if supplied, otherwise `current.assigneeId`. Create: `input.assigneeId`.
- **Assignee changed** (update): `input.assigneeId !== undefined && input.assigneeId !== current.assigneeId`. It is computed from the input and the locked row, never from the post-write row.
- **Level**: the result of `canItem(user, 'task', id, 'write' | 'read', tx)`: `write`, `read`, or `none`. It is always evaluated by the real filter, never re-implemented (C2).
- **Associated teams**: pending override ⇒ its rows; pending inherited ⇒ every project team.
- **Raise**: the associated team ids, all at `write`, as an explicit override (`teamOverride = true`). No team is added or removed and no per-user grant exists. Private teams are already write.
- **Creation defaults**: one row per project team. A private team (`teams.name = PRIVATE_TEAM_NAME`) gets write. A normal team gets write when the assignee is set, the assignee is not the creator, and the team's project level is write. Every other normal team gets read. Stored with `teamOverride = true` (confirmed D1).

## When the gate is evaluated and when it fires

A request is **evaluated** when the target is non-null and it is a create, or an update where the assignee changed or `teams` is present. Only evaluated requests take the extra locks below. Every other request keeps today's path unchanged.

`before` is the current assignee's level on the saved ACL. `after` is the target's level on the pending ACL.

```text
gated := evaluated
         and after == read
         and (create or assigneeChanged or before == write)
```

| Request                                                                                  | Gate                                                                      |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Create unassigned, or assigned to the creator (creator exception ⇒ write)                | no                                                                        |
| Create assigned to another person who would read                                         | **yes**                                                                   |
| Create assigned to another person who has a project-write team                           | no (that team defaults to write)                                          |
| Reassign to a person who would read                                                      | **yes**                                                                   |
| Reassign to a person who would write, or clear the assignee                              | no                                                                        |
| `teams` present, assignee unchanged, `before == write`, `after == read`                  | **yes**                                                                   |
| `teams` present, assignee unchanged, already read and staying read, or ending with write | no                                                                        |
| Title, description, due date, tags, duration, parent or status only                      | not evaluated                                                             |
| `after == none` (no read under the pending ACL)                                          | no gate; today's post-write `409 ASSIGNEE_CANNOT_READ` with full rollback |
| Unknown or inactive target                                                               | `409 ASSIGNEE_CANNOT_READ` before evaluation (existing)                   |
| Archived task / caller without task write                                                | `409 TASK_ARCHIVED` / `403` before evaluation (existing)                  |

Self-assignment follows the same table. The creator exception grants write **only while the target is active and has project read**; it is not a bypass of project access or active-user checks. A former creator with no project access still gets `ASSIGNEE_CANNOT_READ` and a full rollback.

## Eligibility (`canMakeEditable`) and why the disabled state is unreachable

```text
editable := target is a member of at least one associated team  (team_members lookup)
reason   := associated empty ? NO_ASSOCIATED_TEAMS : ASSIGNEE_NOT_IN_ASSOCIATED_TEAMS   (only when !editable)
```

Membership is the only fact needed, because after Raise every associated team is a write override row, and the target already has project read (the gate fired on `read`).

**Proof that `gated ⇒ editable` under the current filter (C1).** `after == read` requires project read and one of: (a) creator, which gives write, a contradiction; (b) no override and inherited project read, which means membership in a project team, and every project team is associated when the pending ACL is inherited; (c) an override and a row for a team holding the user, and that team is associated. Override rows are always project teams (`validateItemTeams`, `teams.ts:88-101`; team removal clears overrides, `projects.ts:379-383`).

Consequences:

- `teams: []`, or a selection that excludes every team of the target, gives `after == none`. The gate does not fire, the write happens, and the existing post-write check answers `409 ASSIGNEE_CANNOT_READ` with full rollback. It is never a disabled Yes.
- `canMakeEditable: false` is kept in the contract, the web and the CLI as approved defensive behaviour (ACK-5). It is tested with a pure unit test of the eligibility function and with mocked envelopes in web and CLI tests, not with route scenarios.

## Contract

### Request fields (create and update)

```text
assigneeAccess?:     'make-editable' | 'read-only'
accessPrecondition?: string   // ^v1:[0-9a-f]{64}$, from the gate response
```

Schema refinements in `shared/src/tasks.ts`:

1. Both fields together or neither, otherwise `400 VALIDATION_ERROR`.
2. Create: a decision requires a non-null `assigneeId`.
3. Update: a decision requires `assigneeId !== undefined || teams !== undefined`. A PATCH carrying only a decision, or a decision with only fields that are never evaluated, is `400 VALIDATION_ERROR`. It can therefore never pass the `keys > 0` refine as a silent `updatedAt` bump (B2).
4. Create keeps no `teams` field.

The client never sends `canMakeEditable`, a grant list or any membership fact for this purpose. The server recomputes everything.

### Error responses

```text
409 ASSIGNEE_READ_ONLY
  error.assigneeAccess = {
    canMakeEditable: boolean,
    reason?: 'NO_ASSOCIATED_TEAMS' | 'ASSIGNEE_NOT_IN_ASSOCIATED_TEAMS',  // present iff canMakeEditable is false
    precondition: string                                                  // ^v1:[0-9a-f]{64}$
  }

409 ACCESS_CHANGED     // no extra fields
```

- Both codes are added to `API_ERROR_CODES` (`shared/src/auth.ts:145-174`).
- `assigneeAccess` is added as a strict object to `apiErrorSchema` (`shared/src/auth.ts:175-182`) and to the server `ErrorBody` type (`server/src/lib/errors.ts:10-17`). `errorBody` already spreads the details. No other error gets this field.
- `reason` names no team, user or membership list.

### Decision semantics

```text
read-only      -> store exactly the pending ACL (update: the form's teams when supplied, else the saved ACL;
                  create: the creation defaults). No level is raised.
make-editable  -> store Raise(associated). Then assert canItem(target, 'write') before commit.
```

## The precondition token

**Purpose:** detect that the state a decision was given against is no longer current. It stores nothing and needs no table, column or cache; several Vercel instances may serve the two requests.

**Canonical input (B1, C6):** `JSON.stringify` of this fixed-order array. Every component is a UUID from the database, an enum value, a boolean or `null`, so the array has no framing ambiguity.

```text
[ "v1",
  op,                    // "create" | "update"
  projectId,
  taskId | null,         // null on create
  actorId,
  targetId,
  savedOverride | null,  // update: current.teamOverride; create: null
  savedRows,             // update: [[teamId, level], ...] sorted by teamId; create: []
  savedAssigneeId | null,// update: current.assigneeId; create: null
  pendingOverride,       // boolean
  pendingRows,           // [[teamId, level], ...] sorted, before any Raise
  projectTeams,          // [[teamId, projectLevel], ...] sorted
  editable               // boolean, already disclosed by canMakeEditable
]
token := "v1:" + hex(SHA-256(canonical))
```

- The saved ACL and the current assignee are inside the token, so a concurrent team, override or assignee change by another editor always mismatches (B1 races a-c).
- `op`, `projectId`, `taskId`, `actorId` and `targetId` bind the token to one operation, task and user pair.
- **No membership list is ever hashed.** Membership enters only as `editable`, which the response already returns. An unkeyed hash of a low-entropy membership set could be brute-forced offline (C6). If a membership set is ever needed, the token must become an HMAC with a server secret; that would be a new decision.
- **What the token is not:** it authorizes nothing and gives no integrity guarantee against the client. A client that knows the inputs can compute it. All it lets the server do is refuse a stale decision. The dialog and the prompt are a client-side contract: a custom client can send a decision without asking a human. This is the same trust level as today's `completeSubtasks` / `archiveSubtasks` flags (C6 rewording).

**Validation rule (B2):** whenever `assigneeAccess` is present, the server always evaluates the request (if it is not evaluable, it is not gated) and:

```text
if not gated                          -> 409 ACCESS_CHANGED
if accessPrecondition != token(state) -> 409 ACCESS_CHANGED
```

So a decision is never applied silently when the gate has disappeared. An update replay fails when the first success changed the relevant saved state or removed the gate; R5 covers a replayed No after reassignment. **Do not promise single-use tokens or exactly-once updates:** a teams-only write-to-read proposal answered Yes may restore the already-saved write ACL, leaving the fingerprint state unchanged. Replaying that same Yes can then succeed, repeating today's audit/updatedAt effects without granting additional access. Test this case explicitly (R17), and do not silently add persistent replay state or a schema change. Create is also not idempotent (ACK-8).

## Server algorithm

All steps run in one transaction. A refusal throws `ApiError`, which rolls back everything, including the subtask cascade, the probe savepoint and the push outbox (item 12). Nothing is committed on any refusal.

### Lock protocol (B3)

Evaluated requests take these locks in this order, **after** the existing task-row lock and before reading any ACL input:

| Step | Lock                                                                                                                               | Blocks                                                                                                                                         |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| L1   | task row `FOR NO KEY UPDATE` (existing, update only)                                                                               | concurrent `updateTask`, `moveTask`, `deleteTask` on the task                                                                                  |
| L2   | project row `FOR SHARE`, **always** for evaluated requests, also when `teams` is absent                                            | `setTeams` (project team set and levels), `deleteProject`, `updateProject` (all `FOR UPDATE`)                                                  |
| L3   | target `users` row `FOR SHARE`. The existing `activeAssignee` select takes this lock in evaluated requests and runs right after L2 | `updateUser` status and `setUserTeams` changes of the target (`FOR UPDATE`); sign-in activation and profile updates of the target wait briefly |
| L4   | every `teams` row of the project's teams, `FOR SHARE`, ordered by id (the team set is stable under L2)                             | `replaceTeamMembers`, `renameTeam`, `deleteTeam` on those teams (`lockTeam` `FOR UPDATE`)                                                      |

Why L4 locks `teams` rows and not `team_members` rows, a correction of the review's B3 step 4:

- `replaceTeamMembers` locks the team `FOR UPDATE` and then deletes **and re-inserts** every member row. A transaction holding `team_members` `FOR SHARE` makes it wait on the delete. That transaction's own override insert then needs `KEY SHARE` on the same `teams` row, through the foreign key, while `replaceTeamMembers` holds `FOR UPDATE` on it. That is a lock cycle, a deadlock.
- A row-level share lock also cannot see members re-inserted by the concurrent transaction, so it would report false non-membership.
- A `teams` `FOR SHARE` lock conflicts with `lockTeam` directly, so one of the two transactions waits before the other touches anything. Under READ COMMITTED every later statement in the transaction takes a new snapshot, so the probe and `canItem` see the state that committed before the locks were granted, and nothing that affects the target's level can commit until this transaction ends.

Order compatibility with the existing writers (statically reasoned, not executed):

- `replaceTeamMembers`: users `FOR SHARE` (compatible with L3), then team `FOR UPDATE` (waits for L4, or L4 waits for it). It takes no task or project lock. No cycle.
- `updateUser`: admin rows, then the target, `FOR UPDATE` (waits for L3). `setUserTeams` takes teams `FOR SHARE` (compatible with L4).
- `setTeams`: project `FOR UPDATE` (waits for L2, or L2 waits). It touches `item_teams` and `project_teams`, never task rows. No cycle.
- `moveTask`: task row first (L1 serializes it), destination project only through the foreign key's `KEY SHARE` (compatible with L2).
- **Known cycles, not prevented.** `deleteProject` (project `FOR UPDATE`, then a cascading delete of task rows) against a non-topology `updateTask` (L1, then L2). This inversion already exists today on the `teams` path, and this contract widens it to evaluated reassignments. Also, an admin `updateUser` holding admin rows `FOR UPDATE` can meet a task write that inserts audit or notification rows referencing those admins through foreign keys, while it waits for L3. A similar foreign-key `KEY SHARE` on the assignee exists today. PostgreSQL detects both cycles and aborts one transaction with `40P01`.
- **Retry (C9/B3):** `createTask` and `updateTask` run in a retrying transaction for both values of `topology`. It uses the same loop as `topologyTransaction`: 3 attempts on `40P01`/`40001`, then `409 CONFLICT`. Without topology it takes no advisory lock. Both functions have database-only side effects (item 12), so a retry is safe. A retried attempt evaluates the gate again from scratch, so a stale decision still gets `ACCESS_CHANGED`. Today a non-topology deadlock gives `500`; afterwards it is retried. This is an engineering change for the coordinator to verify.
- **Retry input isolation (coordinator correction):** capture the original validated request and create fresh mutable working copies inside each attempt. Current `updateTask` deletes `input.parentId` when it matches the saved parent; reusing that mutated object across retries can drop a request field if the saved parent changes before the next attempt. Never mutate the caller input, captured grants or confirmation state. R14 must verify the original request is unchanged and every attempt re-evaluates its complete original fields.
- Lock waits add latency. Saves on the same project, team or target user serialize briefly with project, team-membership, user-admin, sign-in and profile writes. No lock timeout is added.

The caller's own `requireItem(write)` check (`tasks.ts:534`) has the same unlocked-membership window as every other write in the app. That predates this change and is out of scope.

### Probe: pending level from the real filter (C2)

```text
probe(tx, taskId, pending) -> { read: boolean, write: boolean }
  inside a savepoint (nested tx.transaction) that is always rolled back:
    update tasks set team_override = pending.override where id = taskId
    delete item_teams of the task; insert pending.rows (no audit)
    read  := canItem(target, 'task', taskId, 'read',  sp)
    write := canItem(target, 'task', taskId, 'write', sp)
  roll back to the savepoint, return { read, write }
```

- When the pending ACL equals the saved ACL (update without `teams`), the probe calls `canItem` directly with no writes.
- The ACL does not depend on `assignee_id`, so the probe never writes the assignee.
- Parity with `canItem` holds by construction. A parity test still covers the full matrix (inherited, override, `[]`, creator, private team, project read versus write, inactive target).

### `createTask`

```text
retrying transaction (topology when parentId)
  requireProject(actor, write); parent checks                         (existing)
  L2: lock the project FOR SHARE                                      (404 if gone)
  defaults := creation defaults from project_teams joined to teams    (read under L2)
  if assigneeId: activeAssignee FOR SHARE (L3)                        -> 409 ASSIGNEE_CANNOT_READ
  evaluated := assigneeId != null and assigneeId != actor.id
  if evaluated: L4
  insert task row (teamOverride = true)                               (existing insert + override flag)
  if evaluated:
     after := probe(tx, task.id, defaults); editable; gated := after == read
     decision rules (below)
  final := make-editable ? Raise(defaults) : defaults
  replaceItemTeams(tx, actor, 'task', task.id, projectId, final)      (one item.teams audit)
  if assigneeId: requireAssigneeCanRead                               (existing)
  if make-editable: assert canItem(target, write) else 409 ACCESS_CHANGED
  subscriptions, assignment notification, mentions                    (existing)
```

A self-assigned create (`assigneeId == actor.id`) is not evaluated, because the creator exception gives write. A decision sent with it is not gated, so `409 ACCESS_CHANGED`. L2 is taken on every create, because the default rows must name the project teams that exist at commit. `replaceItemTeams` validates the final list again through `validateItemTeams`, which re-takes the same share lock.

### `updateTask`

```text
retrying transaction (topology when parentId or status, as today)
  destructure { teams, completeSubtasks, archiveSubtasks, assigneeAccess, accessPrecondition, ...input }
  L1 lock row; requireItem(actor, write)                              (existing)
  archived check, parent checks, subtask checks                       (existing; throw before any write)
  target, assigneeChanged, evaluated                                  (definitions)
  if evaluated:
     L2 (project FOR SHARE)
     if input.assigneeId: activeAssignee FOR SHARE (L3)               -> 409 ASSIGNEE_CANNOT_READ
     else: lock current assignee's users row FOR SHARE (L3)
     L4
     pending := teams === undefined ? saved : teams === null ? inherited : validateItemTeams(teams)
                                                                      -> 400 INVALID_REFERENCE / PRIVATE_TEAM_LEVEL
     before  := !assigneeChanged && teams !== undefined ? canItem(current assignee, write) on saved : n/a
     after   := probe(tx, id, pending); editable; gated
  else if input.assigneeId: activeAssignee                            (existing, unlocked)
  decision rules (below)
  finalTeams := make-editable ? Raise(associated) : teams
  subtask cascade writes                                              (existing, now after the gate)
  row update with ...input (decision fields excluded), teamOverride when finalTeams !== undefined
  if finalTeams !== undefined: replaceItemTeams(..., finalTeams)      (one item.teams audit)
  post-write requireAssigneeCanRead when the assignee changed or finalTeams !== undefined   (existing condition)
  if make-editable: assert canItem(target, write) else 409 ACCESS_CHANGED
  subscriptions, notifications, mentions                              (existing)
```

- The decision fields are destructured, so the archived-edit check (`tasks.ts:536-541`) and `.set({ ...input })` (`:606-612`) never see them (C9).
- `make-editable` without `teams` writes an override, sets `teamOverride = true` and writes one `item.teams` audit entry (C8).

### Decision rules (create and update)

```text
if assigneeAccess === undefined:
    if gated -> 409 ASSIGNEE_READ_ONLY { canMakeEditable: editable, reason?, precondition: token(state) }
else:
    if not gated                          -> 409 ACCESS_CHANGED
    if accessPrecondition != token(state) -> 409 ACCESS_CHANGED
    if make-editable and not editable     -> 409 ASSIGNEE_READ_ONLY { canMakeEditable: false, reason, precondition }  (defensive)
```

### Precedence (C9)

`404` project or task not readable → `403` no task write → `409 TASK_ARCHIVED` → parent errors → `409 SUBTASKS_ARCHIVE_REQUIRED` / `SUBTASKS_OPEN` / `403 SUBTASKS_FORBIDDEN` → `409 ASSIGNEE_CANNOT_READ` (unknown or inactive target, before any write) → `400 INVALID_REFERENCE` / `PRIVATE_TEAM_LEVEL` → `409 ASSIGNEE_READ_ONLY` / `409 ACCESS_CHANGED` → writes → `409 ASSIGNEE_CANNOT_READ` (post-write, no read) → `409 ACCESS_CHANGED` (failed final write assertion) → success. This is today's order for every existing code, with the gate inserted before the first write. A `400 VALIDATION_ERROR` from the schema comes before all of these.

## Privacy (C6)

- `ASSIGNEE_READ_ONLY` tells a task writer that this user would only read this task, plus one membership bit for the associated set. The approved disabled-Yes requirement needs that bit.
- **Silent membership probe (ACK-6, explicitly accepted in note `4871ea93-219b-4c06-b0db-94f9bdb518e1`).** Team membership is admin-only today (`listTeams` returns no members, `teams.ts:21-52`; the assignee directory lists project users without their teams, `tasks.ts:246-259`). Any task writer can send `PATCH {assigneeId: U, teams: [{teamId: T, level: 'read'}]}` and learn whether U ∈ T. If U ∈ T, the answer is `ASSIGNEE_READ_ONLY`; if U ∉ T, it is `ASSIGNEE_CANNOT_READ`. Neither answer writes anything. Today the positive case commits, with an `item.teams` audit entry and a notification to U, so the probe is visible. After this change it is silent. With the gate it is also available on create, without `teams`.
- **No refusal audit (confirmed D2).** Auditing refusals needs a write that survives the rollback, either a second transaction or a write after the rollback. The maintainer explicitly chose not to record these normal confirmation steps (note `b8446e9b-11e4-46cb-9575-fa296f2faa6c`) and accepted the disclosed inference limitation. Do not add such an audit or a rate limit implicitly.
- The token carries only ids, levels the caller can already read (task teams in the task DTO, project teams through `listProjectTeams`, `projects.ts:330-334`) and `editable`.

## Web flow

### One confirmation module for every writer (C5)

`use-confirmed-task-update.tsx` owns one access-confirmation state machine. Every task create and update in the web app uses it:

| Entry point                                                     | Input                      | Notes                                                |
| --------------------------------------------------------------- | -------------------------- | ---------------------------------------------------- |
| `TaskForm` create (plain draft, quick-add draft, subtask draft) | create input               | today `useCreateTask` directly; switch to the module |
| `TaskForm` edit                                                 | update input incl. `teams` | existing hook                                        |
| `TaskForm` restore of an archived task                          | `{ id, status }`           | never evaluated                                      |
| `tasks-tab.tsx:336` inline assignee                             | `{ id, assigneeId }`       | dialog already rendered at `:446`                    |
| `selected-context.tsx:82` inline assignee                       | `{ id, assigneeId }`       | dialog already rendered at `:92`                     |
| inline status / due date                                        | status or due date only    | never evaluated, same hook                           |

Behaviour:

1. Build the input once and capture it. Form state is never re-read while a confirmation is pending.
2. Every send goes through **one** error handler: the first send, the send after a subtask confirmation, and the send after Yes or No. Today's confirm `send` (`use-confirmed-task-update.tsx:81-89`) has none, so it must be added.
3. `SUBTASKS_OPEN` / `SUBTASKS_ARCHIVE_REQUIRED`: existing dialog. Confirm merges the flag into the captured input.
4. `ASSIGNEE_READ_ONLY`: keep the captured input (with any subtask flag) plus `{ canMakeEditable, reason, precondition }`, close the subtask dialog if open, and open the access dialog. Nothing was saved.
5. Yes: send the captured input plus `assigneeAccess: 'make-editable'` and the token. No: the same with `'read-only'`. Exactly one request per answer. Both buttons are disabled while it is pending.
6. `ACCESS_CHANGED`: close the dialog and drop the captured decision. Show `common:errors.ACCESS_CHANGED`, which asks the user to reload the permissions. No automatic retry. In `TaskForm` the form stays open with its values; refetching the task is allowed only if it does not overwrite unsaved form values. Inline controls invalidate `['tasks']` and `['task', id]` and show the message through the hook's existing error surface or a toast.
7. Cancel, Escape or overlay close: send nothing and drop the captured input and flags. On create no task exists. On edit the form stays dirty, and the existing discard confirmation still applies.
8. Success: today's behaviour (callbacks, archive toast and Undo). No extra notice after No.

### Dialog

- `ConfirmDialog` gets an optional `variant` prop (default `'destructive'`, so existing callers do not change), an optional secondary action, and an optional disabled state for the primary action. Cancel stays the `AlertDialogCancel`. The access dialog uses the non-destructive variant.
- Buttons: Yes (primary, `make-editable`), No (secondary, `read-only`), Cancel.
- `canMakeEditable: false` (defensive, ACK-5): Yes is disabled and the reason is rendered in the dialog body (`tasks:assigneeReadOnly.noAssociatedTeams` / `.notInTeams`).
- i18n keys (`en` source, `it` translation, parity enforced by `web/src/i18n/i18n.test.ts`):
  - `tasks:assigneeReadOnly.title`, English "Make the task editable?";
  - `tasks:assigneeReadOnly.description`, English "The assignee will not be able to change this task's status. Do you want to make it editable?". The `it` value is the maintainer sentence from note `1c05ca10…` §3, verbatim, including the typographic apostrophe;
  - `tasks:assigneeReadOnly.yes`, `.no`, `.noAssociatedTeams`, `.notInTeams`;
  - `common:errors.ASSIGNEE_READ_ONLY`, `common:errors.ACCESS_CHANGED`.
- No Italian text outside `web/src/i18n/locales/it/`.

### Error details transport (C4)

- `ApiClientError` gets an optional readonly `details` holding the parsed `error` object without `code`. `api()` fills it from `apiErrorSchema`. Existing callers that read only `code`/`status` are unchanged.
- An older bundle facing a newer server fails the strict parse and shows `INTERNAL_ERROR`, which fails closed. Server and web deploy together.

## CLI flow

### Interactive (C7)

`tasks create` and `tasks update` send the request as today. On `409 ASSIGNEE_READ_ONLY`:

1. If `!io.isTTY` (`process.stdin.isTTY`), use the non-TTY path below. Nothing is read from stdin.
2. Print one English line to stderr: the condition, plus the reason when Yes is unavailable.
3. Ask once through a new `IO.choose(message)` method that returns `'yes' | 'no' | 'cancel'`. It writes to stderr and is implemented with `createInterface`, like `confirm`, with no new dependency. Accepted answers, case-insensitive, trimmed: `y`/`yes`, `n`/`no`, `c`/`cancel`. **Empty input, any other answer, EOF / Ctrl-D, readline close or abort, and any read error mean Cancel.** When `canMakeEditable` is false, the prompt offers only No / Cancel, and `y` is treated as Cancel with the reason printed.
4. Cancel: throw `CliError('Cancelled.')`, exit 2, no second request.
5. Yes or No: resend the identical body plus `assigneeAccess` and `accessPrecondition`. Any error on that second request is reported normally: `ACCESS_CHANGED` exits 6 with a reload instruction, a second `ASSIGNEE_READ_ONLY` exits 6. There is never a second prompt or a loop.

`--yes` never answers this prompt. `tasks create` and `tasks update` keep rejecting `--yes` through `allowFlags`, and the new code never goes through `Client.confirm`. There is no decision flag (binding: no terminal ⇒ error).

### Without a terminal

Error, exit 6, nothing saved, no retry, no stdin read:

- update: `ASSIGNEE_READ_ONLY: The assignee would only be able to read this task. Answering requires an interactive terminal; to give write without a prompt, pass --teams <teamId>:write for the teams that should write.`
- create: `ASSIGNEE_READ_ONLY: The assignee would only be able to read this task. Answering requires an interactive terminal. Without one, create the task unassigned, then run tasks update <id> --assignee <user-id> --teams <teamId>:write ...`. It must not suggest `--teams` on create, because create has none.

### Details and output

- `CliError` (`cli/src/config.ts`) gets an optional `details` property for the command code. `Client.request` keeps the parsed `error` there. The printed envelope stays `{ error: { code } }`, and the details are never printed.
- `messages` (`context.ts:207-228`) gains entries for `ASSIGNEE_READ_ONLY` and `ACCESS_CHANGED`.
- `--json` success output is unchanged (raw server JSON on stdout). The prompt goes to stderr only.
- An older CLI sees an unknown code as `INTERNAL_ERROR`, which fails closed.

## Files and ownership (implementation phase)

| Area         | Files                                                                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contract     | `shared/src/auth.ts` (codes, `apiErrorSchema.error.assigneeAccess`), `shared/src/tasks.ts` (fields and refinements)                                                                                                                                                |
| Server       | `server/src/services/tasks.ts` (defaults, locks, probe, gate, token, decision, assertion), `server/src/services/task-topology.ts` (shared retry loop for non-topology transactions), `server/src/lib/errors.ts` (`ErrorBody` type)                                 |
| Server tests | new `server/src/routes/task-access.test.ts` (gate, decisions, tokens, races); `server/src/routes/tasks.test.ts`, `server/src/teams.test.ts` and every legacy test broken by ACK-1..4                                                                               |
| Web          | `web/src/lib/api.ts`, `web/src/components/confirm-dialog.tsx`, `web/src/features/tasks/use-confirmed-task-update.tsx`, `web/src/features/tasks/task-sheet.tsx`; `tasks-tab.tsx` and `dashboard/selected-context.tsx` only if their render or error surface changes |
| Web tests    | `task-sheet.test.tsx`, `use-confirmed-task-update` tests, `tasks-tab` / `selected-context` tests, `confirm-dialog` test, `web/src/components/cli-update-banner.test.tsx` (release regression)                                                                      |
| i18n         | `web/src/i18n/locales/{en,it}/tasks.json`, `.../common.json`                                                                                                                                                                                                       |
| CLI          | `cli/src/context.ts` (`IO.choose`, details, messages), `cli/src/config.ts` (`CliError.details`), `cli/src/commands/tasks.ts`, help in `cli/src/run.ts`, `cli/src/cli.test.ts`, `cli/src/api-coverage.test.ts`                                                      |
| Docs         | `.claude/skills/prismage-cli/SKILL.md` (bundled into the CLI by `cli/build.mjs:31`), `docs/cli/API-COVERAGE.md`                                                                                                                                                    |
| Release      | `cli/package.json`, `package-lock.json` (`packages.cli.version`), `shared/src/cli.ts`                                                                                                                                                                              |

Not owned: `server/src/authz/items.ts`, `server/src/authz/teams.ts`, `server/src/services/teams.ts` (`replaceItemTeams` is reused unchanged), `projects.ts`, `users.ts`, notification services, `web/src/features/teams/use-teams.ts`, `web/src/components/cli-update-banner.tsx` (its key stays version-scoped). No schema, migration or new dependency.

**Overlap.** The agent-user implementation is merged (`1dccbce`, CLI `0.10.0`), and so are encrypted properties (`f303200`, `0.11.0`). Before coding, the implementer re-checks `main` and every open branch for edits to `shared/src/auth.ts`, `server/src/lib/errors.ts`, `server/src/services/tasks.ts`, `cli/src/context.ts` and the three version files, and rebases on whatever merged first.

## Test matrix (acceptance criteria)

Tests run only against an isolated local `prismage_test*` database, never a shared or production Neon database. This phase ran none of them.

### Server — creation

| #   | Scenario                                                                                  | Expected                                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Create unassigned / self-assigned                                                         | `201`, no gate; `teamOverride: true`; private rows write, normal rows read; creator writes; one `item.teams` audit                                             |
| S2  | Create assigned to another person with a project-write team                               | `201`, no gate; that team write, project-read teams read                                                                                                       |
| S3  | Create assigned to another person who reaches the project only through project-read teams | `409 ASSIGNEE_READ_ONLY`, `canMakeEditable: true`, token `^v1:[0-9a-f]{64}$`; no task row, grant, subscription, notification, push delivery or audit committed |
| S4  | S3 + `read-only` + token                                                                  | `201`; defaults stored; target reads, cannot write                                                                                                             |
| S5  | S3 + `make-editable` + token                                                              | `201`; every project team at write, including project-read teams; project grants and membership unchanged; target writes                                       |
| S6  | Create with a decision and `assigneeId` null or missing                                   | `400 VALIDATION_ERROR`                                                                                                                                         |
| S7  | Create with only one of the two fields                                                    | `400 VALIDATION_ERROR`                                                                                                                                         |
| S8  | Create, decision on a non-gated create (self, writable target)                            | `409 ACCESS_CHANGED`, no row                                                                                                                                   |
| S9  | Create with a wrong token                                                                 | `409 ACCESS_CHANGED`, no row                                                                                                                                   |
| S10 | Inactive or unknown target                                                                | `409 ASSIGNEE_CANNOT_READ`, never the gate; nothing committed                                                                                                  |
| S11 | Same decision replayed twice                                                              | two `201` and two tasks (ACK-8; documents the limit)                                                                                                           |

### Server — update

| #   | Scenario                                                                                                    | Expected                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| U1  | Reassign to a read target, no decision                                                                      | `409 ASSIGNEE_READ_ONLY`; assignee, `teamOverride`, rows, subscriptions, notifications byte-identical |
| U2  | U1 + `read-only`                                                                                            | `200`; rows unchanged when `teams` absent                                                             |
| U3  | U1 with pending `teams` + `read-only`                                                                       | `200`; the pending selection is stored                                                                |
| U4  | U1 + `make-editable`, override task                                                                         | `200`; same team ids, all write; one `item.teams` audit; target writes                                |
| U5  | U1 + `make-editable`, inherited task, no `teams`                                                            | `200`; `teamOverride: true`; every project team at write                                              |
| U6  | Reassign with `teams: null` + `make-editable`                                                               | `200`; explicit all-write override                                                                    |
| U7  | Teams edit, assignee unchanged, write → read                                                                | gate; Yes raises; No stores the selection                                                             |
| U8  | Teams edit, assignee already read and stays read; or stays write                                            | `200`, no gate                                                                                        |
| U9  | `teams: []`, or a selection excluding every team of the target, with a target                               | `409 ASSIGNEE_CANNOT_READ`, full rollback (C1)                                                        |
| U10 | Title/description/due/status-only save with a read-only assignee                                            | `200`, not evaluated                                                                                  |
| U11 | Reassign to a writable target or to the creator; clear the assignee                                         | `200`, no gate                                                                                        |
| U12 | Self-assignment that leaves the caller read                                                                 | gate; same rules                                                                                      |
| U13 | PATCH with only `assigneeAccess` + `accessPrecondition`                                                     | `400 VALIDATION_ERROR` (B2)                                                                           |
| U14 | Decision with `assigneeId` equal to the current assignee and no `teams`                                     | `409 ACCESS_CHANGED`                                                                                  |
| U15 | Decision on an archived task / caller without write                                                         | `409 TASK_ARCHIVED` / `403`                                                                           |
| U16 | Gate + `completeSubtasks`                                                                                   | gate refused before the cascade; nothing committed; the retry with both flags completes               |
| U17 | Later read-only reassignment after a No                                                                     | gate fires again                                                                                      |
| U18 | Service-identity target in a project-read team                                                              | same as U1-U5                                                                                         |
| U19 | Reassign to the task creator after that creator lost project read; caller is another authorized task writer | `409 ASSIGNEE_CANNOT_READ`, no creator bypass, full rollback                                          |

### Server — staleness and races (B1, B2, B3)

| #   | Scenario                                                                                                                                                                  | Expected                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | A gets the gate; B saves `teams` on the same task; A answers No                                                                                                           | `409 ACCESS_CHANGED`; B's rows and `teamOverride` byte-identical                                                                                             |
| R2  | Same, B changes only the assignee                                                                                                                                         | `409 ACCESS_CHANGED`                                                                                                                                         |
| R3  | Same, B changes only `teamOverride` (inherit ↔ `[]`, or `[]` ↔ rows)                                                                                                      | `409 ACCESS_CHANGED`                                                                                                                                         |
| R4  | A gets the gate; B adds U to a project-write team (gate disappears); A answers                                                                                            | `409 ACCESS_CHANGED`, nothing saved                                                                                                                          |
| R5  | No replayed after success (update)                                                                                                                                        | `409 ACCESS_CHANGED`                                                                                                                                         |
| R6  | A gets the gate; a project team level changes; A answers                                                                                                                  | `409 ACCESS_CHANGED`                                                                                                                                         |
| R7  | Token from another task, project, operation, actor or target                                                                                                              | `409 ACCESS_CHANGED`                                                                                                                                         |
| R8  | A team leaves the project between gate and answer                                                                                                                         | `409 ACCESS_CHANGED` (the project team list changed) or `400 INVALID_REFERENCE`, whichever comes first under the precedence; nothing saved                   |
| R9  | Lock: a held `teams` row `FOR UPDATE` (stands for `replaceTeamMembers`) delays A's evaluated Yes (`waitForWaiters`). The holder then deletes U's membership and commits   | A gets `ACCESS_CHANGED` or `ASSIGNEE_CANNOT_READ`; never a committed Yes that leaves U without write                                                         |
| R10 | Lock: a held target `users` row `FOR UPDATE` that disables U                                                                                                              | A waits, then `ACCESS_CHANGED` or `ASSIGNEE_CANNOT_READ`; nothing committed                                                                                  |
| R11 | Lock: a held project row `FOR UPDATE` that changes `project_teams` levels, on a reassignment **without** `teams`                                                          | A waits (L2 always taken), then `ACCESS_CHANGED`                                                                                                             |
| R12 | Reverse order: A holds L2-L4 (paused after the probe); `replaceTeamMembers` and `updateUser` on U wait for A's commit                                                     | they block until A commits (`waitForBlocked`)                                                                                                                |
| R13 | Final assertion: `canItem(target, write)` false after a `make-editable` write (forced through a test seam)                                                                | `409 ACCESS_CHANGED`, rollback                                                                                                                               |
| R14 | Retry: first attempt fails with `40P01` (injected through a test seam or a real cycle); exercise parentId normalization and a changed saved parent between attempts       | retried, then success or `409 CONFLICT` after 3 attempts; never `500`; original caller input is unchanged and each attempt uses every original request field |
| R15 | Probe parity: for every matrix cell (inherited, override, `[]`, creator, private team, project read/write, inactive), the probe result equals `canItem` after a real save | equal                                                                                                                                                        |
| R16 | Eligibility unit test                                                                                                                                                     | `NO_ASSOCIATED_TEAMS` for an empty set, `ASSIGNEE_NOT_IN_ASSOCIATED_TEAMS` for no membership, `true` otherwise                                               |
| R17 | Saved explicit team grant is write; teams-only pending edit makes it read; answer Yes restores the original write grant, then replay the answer                           | no exactly-once guarantee: the unchanged-state replay may succeed, without further access escalation; document repeated audit/updatedAt effects              |

### Server — consequences (ACK-1..4), legacy tests

| #   | Scenario                                                                                                                                      | Expected                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| A1  | A team added to the project after creation                                                                                                    | cannot read the new task                 |
| A2  | Move a task created with defaults                                                                                                             | `teamOverride: false` in the destination |
| A3  | A normal read-team member on an unassigned new task: status update, subscribe others, delete a task-owned link, edit another user's task note | `403` each                               |
| A4  | Complete a parent whose read-default subtask the editor cannot write                                                                          | `403 SUBTASKS_FORBIDDEN`                 |

Legacy tests: every server test that creates a task and then writes it as a non-creator project-write user changes meaning. Candidate files (from a static search, count not verified): `server/src/routes/tasks.test.ts`, `teams.test.ts`, `collaboration.test.ts`, `routes/task-archived.test.ts`, `routes/task-parents.test.ts`, `routes/task-schedule.test.ts`, `routes/task-filters.test.ts`, `routes/moves.test.ts`, `routes/dashboard-projects.test.ts`, `routes/nested-projects.test.ts`, `routes/hide-task-items.test.ts`, `routes/notification-delete.test.ts`, `routes/task-note-notifications.test.ts`, `routes/search-by-id.test.ts`, `search.test.ts`, `service-identities.test.ts`, `services/notification-context.test.ts`. Each failure is fixed deliberately (assign the task, write as the creator, or set `teams` explicitly), never by weakening an assertion. The implementation handover lists every changed test.

### Web

W1 the dialog opens on create (plain, quick-add with another assignee, subtask draft), on reassign in `TaskForm`, on inline reassign in the tasks tab and the dashboard, and on a write → read teams edit. W2 no dialog for read → read edits, title-only saves, the creator or a `null` assignee. W3 Yes and No each send exactly one request containing the captured input, the decision and the token. W4 SUBTASKS_OPEN → Confirm → ASSIGNEE_READ_ONLY → Yes sends `completeSubtasks`, the decision and the token together. W5 a disabled Yes with the visible reason, from a mocked `canMakeEditable: false` envelope. W6 `ACCESS_CHANGED` keeps the form values, shows the reload message and does not retry. W7 Cancel, Escape or overlay sends nothing; a later create creates exactly one task. W8 no toast after No. W9 the access dialog is non-destructive, and existing `ConfirmDialog` callers stay destructive. W10 `ApiClientError.details` parses the envelope. W11 i18n parity for every new key.

### CLI

C1 TTY: `y` → `make-editable`, `n` → `read-only`, one resend each. C2 empty input, an unknown answer, EOF and abort → Cancel, exit 2, no second request. C3 non-TTY update and create messages as specified, exit 6, one request, no stdin read. C4 the create message does not mention `--teams` on create. C5 `--yes` on create/update is rejected before any request. C6 `ACCESS_CHANGED` after the answer exits 6 with no second prompt. C7 `canMakeEditable: false` offers only No/Cancel. C8 the printed envelope stays `{ error: { code } }`, details are never printed, and `--json` success is unchanged. C9 `api-coverage.test.ts`: no new endpoint.

### Release (B4)

V1 `cli/package.json`, `package-lock.json` `packages.cli.version` and `shared/src/cli.ts` are identical and equal the newly reserved version. V2 `cli-update-banner.test.tsx`: dismissing the immediately previous **released** version's notice keys (`0.11.0` at this baseline, following the existing `0.10.0` pattern at `:56-59`) does not hide the new notice. V3 the downloadable tarball reports the new version after `npm run build -w web`.

## Release sequence (implementation phase only)

1. Reserve the next **unused** CLI version at implementation time. Re-check `main` and the open branches first. At this baseline that is `0.12.0`, a minor release for the additive request fields, error codes and prompt. If another release merges first, take the next one after it and move the V2 regression to the version that actually shipped before.
2. Contract and server, then web and i18n, then CLI, docs and version, in one change.
3. `npm run build -w web` (its prebuild regenerates the CLI tarball). Verify the tarball version and the update notice.
4. Coordinator review and merge. The `prismage-terotero` update is a separate coordinator step after merge. No migration is involved.

No version bump, build or runtime test happens in this docs-only phase.

## Review response matrix

| Finding                                     | Correction                                                                                                                                                                                                                                       | Contract section                                                   | Source evidence (`f303200`)                                                                                                                                                                    | Acceptance              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| B1 token omits saved ACL / current assignee | saved override, saved rows and saved assignee are in the canonical array; the out-of-scope last-write-wins paragraph is removed                                                                                                                  | _The precondition token_                                           | `tasks.ts:533` (locked `current`), `teams.ts:231-246` (rows)                                                                                                                                   | R1, R2, R3              |
| B2 precondition checked only while gated    | a supplied decision is always evaluated: not gated or mismatch → `ACCESS_CHANGED`; decision-only and decision-without-assignee/teams → `400`; "No twice idempotent" removed                                                                      | _Validation rule_, _Request fields_, _Decision rules_              | `shared/src/tasks.ts:189` (`keys > 0`)                                                                                                                                                         | U13, U14, R4, R5, S6-S9 |
| B3 lock coverage overstated                 | L2 always on evaluated paths; L3 target user `FOR SHARE`; L4 team rows `FOR SHARE` (not `team_members`, which deadlocks via the `item_teams → teams` FK); final `canItem(write)` assertion; retry on `40P01`/`40001`; residual cycles documented | _Lock protocol_, _Probe_, algorithms                               | `authz/teams.ts:81-85`; `teams.ts:116-193`; `users.ts:144-150`, `:216`; `projects.ts:336-358`, `:434-443`; `schema/teams.ts:75-77`; `task-topology.ts:34-49`; `test/locks.ts`                  | R9-R14                  |
| B4 stale CLI baseline                       | baseline is `0.11.0`; reserve the next unused version at implementation; regression against the immediately previous released version                                                                                                            | _Release_, _Release sequence_                                      | `cli/package.json:3`, `shared/src/cli.ts:4`, `cli-update-banner.test.tsx:56-59`                                                                                                                | V1-V3                   |
| C1 disabled-Yes unreachable                 | proof `gated ⇒ editable`; `[]`/excluding selections → `ASSIGNEE_CANNOT_READ`; disabled Yes kept defensive; ACK-5                                                                                                                                 | _Eligibility_                                                      | `authz/items.ts:33-50`, `authz/teams.ts:88-101`, `projects.ts:379-383`                                                                                                                         | U9, R16, W5, C7         |
| C2 hand-written level                       | savepoint probe with the real `canItem`; parity test                                                                                                                                                                                             | _Probe_                                                            | `authz/items.ts:66-80`                                                                                                                                                                         | R15                     |
| C3 scope of explicit defaults               | ACK-1..4 listed; legacy test procedure and candidate files; D1 subsequently confirmed as explicit creation overrides                                                                                                                             | _Decision status_, consequences tests                              | `tasks.ts:486-502`, `:777`, `:584-585`, `:728-729`; `task-subscribers.ts:29`; `assets.ts:413`; `items.ts:41-45`                                                                                | A1-A4                   |
| C4 details dropped                          | `assigneeAccess` in the strict schema and `ErrorBody`; `ApiClientError.details`; `CliError.details` not printed                                                                                                                                  | _Error responses_, _Error details transport_, _Details and output_ | `errors.ts:10-17`, `auth.ts:175-182`, `api.ts:7-39`, `context.ts:187-196`, `config.ts:7-15`                                                                                                    | W10, C8                 |
| C5 other web paths                          | inline tasks-tab / dashboard, quick-add, subtask draft and create all through one module; one error handler for every send; `ConfirmDialog` variant prop                                                                                         | _Web flow_                                                         | `tasks-tab.tsx:336`, `:446`; `selected-context.tsx:82`, `:92`; `new-task-bar.tsx:92-105`; `task-sheet.tsx:141-157`, `:582-590`; `use-confirmed-task-update.tsx:81-89`; `confirm-dialog.tsx:53` | W1, W4, W9              |
| C6 membership probe / token framing         | silent probe documented (ACK-6); refusal audit explicitly declined by the maintainer (D2); no membership in an unkeyed hash; JSON canonical array; client-side-only prompt stated                                                                | _Privacy_, _The precondition token_                                | `teams.ts:21-52`, `tasks.ts:246-259`, `projects.ts:330-334`                                                                                                                                    | R7                      |
| C7 CLI input                                | empty/unknown/EOF/abort → Cancel; `--yes` rejected by `allowFlags`; separate `IO.choose`; create message without `--teams`                                                                                                                       | _CLI flow_                                                         | `context.ts:132-140`, `:201-205`, `:229-233`; `commands/tasks.ts:205-236`                                                                                                                      | C1-C7                   |
| C8 audit claims                             | ids-only audit stated; Yes/No indistinguishable (ACK-7); `make-editable` without `teams` writes an audit and sets `teamOverride`                                                                                                                 | _updateTask_, ACK-7                                                | `teams.ts:263-269`                                                                                                                                                                             | U4, U5                  |
| C9 ordering / replay                        | precedence restated; gate before the cascade; `assigneeChanged` from input; decision fields destructured; create replay duplicates documented (ACK-8)                                                                                            | _Precedence_, _updateTask_, ACK-8                                  | `tasks.ts:536-541`, `:587-614`, `:619`                                                                                                                                                         | U16, S11                |

## Open engineering issues for coordinator verification

1. The retry extension to non-topology `createTask`/`updateTask` changes today's `500` on deadlock into a retry. Verify it is acceptable.
2. L3 and L4 make evaluated task saves briefly serialize with sign-in, profile, team-membership, team-rename and project writes that touch the same rows. No timeout is added.
3. The residual deadlock cycles (`deleteProject`; admin `updateUser` against foreign-key inserts) are handled by detection plus retry, not prevented.
4. The savepoint probe performs temporary writes inside the transaction. The implementer must confirm that no trigger or deferred constraint on `tasks` / `item_teams` fires in a way that survives a rollback to savepoint (none was found statically).
5. The R13 and R14 test seams must not ship as production flags.

The coordinator accepts these five items as bounded engineering choices for implementation, not as runtime-proven safety: reuse bounded deadlock retries with per-attempt input isolation; keep the declared locking/latency trade-off and documented residual cycles; prove savepoint rollback and locking in isolated tests; keep test seams test-only. If those proofs fail or a new security/compatibility choice is needed, stop and return to specification rather than silently weakening the contract.

## Verification and limits

- Worker phase: read the task records/notes, review, rejected `e8b1aa4` and cited sources/tests at `f303200` (static only); delivered `7bd875a` with formatting/diff checks, no runtime tests.
- Coordinator phase: read the full repaired spec and handover; independently inspected current item/project ACL predicates, task create/update, item-team validation/replacement, team/user membership mutation and lifecycle locks, project grant mutation/deletion, topology retry, team foreign keys and the web confirmation hook. Re-ran formatting/diff checks before the follow-up documentation commit.
- Coordinator corrections: incorporate confirmed D1/D2/move/privacy notes, qualify creator access by active/project-read prerequisites, require immutable original input across retries, and correct the overbroad update replay claim (unchanged-state Yes is not a single-use token).
- The read-only defaults also deny write-dependent note/link changes and subtask operations; this consequence was surfaced in the coordinator's pre-implementation communication. Defensive disabled-Yes rendering and existing audit granularity remain limitations, not promises of new authority or new audit fields.
- Not performed: runtime, database, build, concurrency/race or deadlock execution. Those remain implementation acceptance gates. No source, schema, version or production change in this documentation phase.
