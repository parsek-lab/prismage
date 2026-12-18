# Task dependency — subtasks with "Belongs to" / "Depends on" (v2)

Prismage tasks: Task dependency `4a48d63d-245d-47e4-98a4-8c1bb3c7c9ea` (parent), Task dependency:
specification `7e08b905-6c52-4b10-87be-f23c23e2450b`, implementation
`4878f884-b15f-4a8f-9392-7d5a076009ea`. Base `main` at `f7d2d71`.

v2 replaces v1 entirely. The maintainer's answers below override every v1 default; there is no
one-level or same-project rule left.

---

## 1. Requirements

| # | Requirement | Source |
| --- | --- | --- |
| R1 | A task has an optional **Belongs to** field (its parent). | Maintainer |
| R2 | A parent task's UI has a **Depends on** section listing the tasks that belong to it. | Maintainer |
| R3 | Parents may be in **any project** (cross-project). | Maintainer (Q1) |
| R4 | Moving a task to another project moves **all its descendants** with it, recursively. | Maintainer (Q2) |
| R5 | **Unlimited nesting**, no artificial depth cap; cycles are impossible. | Maintainer (Q3) |
| R6 | Linking needs **write on the child** and **read on the parent**. | Maintainer (Q4) |
| R7 | Completing a task with unfinished descendants **asks for confirmation** and then completes them recursively. | Maintainer (Q5) |
| R8 | **Add subtask** action in the task edit UI, only for a saved task; the subtask is a draft until its own Save. | Maintainer (Q6) |

### Vocabulary

| Concept | UI label (en) | API / DB |
| --- | --- | --- |
| A task's single parent | **Belongs to** | input `parentId`, output `parent`, column `tasks.parent_id` |
| Direct children of a task | **Depends on** | `GET /api/tasks/:id/subtasks` |
| Children, grandchildren, … | "subtasks" in copy | "descendants" in this spec |

"Depends on" is the inverse of "belongs to", not a blocking/scheduling graph.

### Checked against the code

- `tasks` has no task-to-task relation today, so no existing data or contract conflicts.
- `projects.parent_id` is the precedent for a nullable self FK `on delete set null`, a
  `*_not_own_parent` check, a parent index, and a `parent {…} | null` DTO that is `null` when not
  readable. The project hierarchy's one-level rule does **not** carry over (R5).
- Error responses are `{ error: { code, message?, taskIds?, issues? } }` with `code` in
  `API_ERROR_CODES` (`shared/src/auth.ts`); the web maps codes to `common:errors.<CODE>`, and the CLI
  maps them to its own fixed messages and never echoes server text (`cli/src/context.ts`).
- `taskSchema` is a `z.strictObject` and the CLI parses it in `tasks attach` and
  `notes create --task`, so any new DTO key needs a CLI release (§9).
- Status writes exist in three web places, all through `useUpdateTask` → `PATCH /api/tasks/:id`:
  the task sheet (`task-sheet.tsx`), the inline status select of list rows (`tasks-tab.tsx`
  `TaskRow`) and the dashboard (`dashboard/selected-context.tsx`). There is one CLI place:
  `tasks update --status`. There is no other status writer (`createTask` creates leaves).
- Only `tasks.ts` (`updateTask`, `moveTask`, `deleteTask`) and `projects.ts` (`deleteProject`, which
  cascades) write `tasks.project_id` or delete tasks. Only these and `createTask` will write
  `tasks.parent_id`.
- `server/src/lib/validation.ts` `conflict()` shows how to read a PostgreSQL SQLSTATE through
  Drizzle: `error.cause ?? error`, then `.code`.

---

## 2. Decisions

| # | Decision |
| --- | --- |
| D1 | `tasks.parent_id uuid null references tasks(id) on delete set null`, check `parent_id <> id`, index on `parent_id`. |
| D2 | **Visibility:** `parent` is `{ id, title, projectName }` only when the caller can read the parent, otherwise `null`. The subtasks list contains only readable direct children, from any project. No counts, ids or titles of unreadable tasks appear in any DTO or error. |
| D3 | **Link:** write on the child (`requireItem(..., 'write')`) and read on the parent (`requireItem(..., 'read')`, 404 when missing or unreadable). **Unlink** (`parentId: null`): write on the child only. Re-sending the current `parentId` is a no-op and is not re-validated. |
| D4 | **Cycles:** linking C under P is refused with `400 INVALID_PARENT` when P = C or C is an ancestor of P. The ancestor walk is a recursive CTE over **all** tasks, including unreadable ones, and runs under the topology lock (§6). |
| D5 | **Parent options:** `GET /api/tasks/parent-options[?taskId=]` returns **every** readable task (all projects, no cap), excluding `taskId` and all its descendants (hidden ones too). |
| D6 | **Hidden parent preserved:** clients send `parentId` only when the user changed it; a PATCH without `parentId` never touches it. |
| D7 | **Delete** a task: tasks are never cascade-deleted through `parent_id`; only **direct** children are detached (`parent_id` → null). Grandchildren stay under their own parents. The same holds for tasks outside a deleted project whose parent is deleted with the project. |
| D8 | **Move** (R4): root plus all descendants move atomically to the target project, with their notes and task-owned assets. Every `parent_id` in the subtree is **unchanged**, and so is the **root's own parent**: cross-project parents are allowed, so detaching is never needed. No other branch is touched. Descendants already in the target project are left as they are. |
| D9 | **Move permissions** are checked before any write: the existing root rules (write on the root task, write on its project and on the target, different projects), plus write on **every** moving descendant and on each descendant's current project. Any failure → the whole request fails with no writes. A descendant failure is a generic `403 SUBTASKS_FORBIDDEN`. |
| D10 | **Completion** (R7): a status change of task X to `done` while X has descendants not `done` requires `completeSubtasks: true` in the same PATCH. Without it → `409 SUBTASKS_OPEN` and **zero writes**: the whole PATCH, other fields included, is rejected. With it, every non-done descendant must be writable, otherwise `403 SUBTASKS_FORBIDDEN` with zero writes; then all of them and X become `done` in one transaction. The server enforces it; the UI only reacts to the error. |
| D11 | **No other status coupling:** reopening a parent or a descendant, linking an open task under a done parent, and creating an open subtask under a done parent are all allowed and change nothing else. "Done parent ⇒ done descendants" is **not** an invariant. |
| D12 | **Add subtask** (R8): available only in the edit view of a saved, readable task when the caller can write the parent's project. Unsaved edits of the parent are saved first, through the normal confirmed save. If that save fails or is declined, no draft opens. The draft is prefilled with `parentId` and the parent's project and is created only by its own Save. |
| D13 | **Ordering:** subtasks `created_at asc, id asc`; parent options `projects.name asc, tasks.title asc, tasks.id asc`. |
| D14 | No new audit actions or notifications for link/unlink. A subtree move writes the existing `task.move` audit entry once per moved task. Recursive completion sends the existing status-change notification once per completed task. |
| D15 | CLI release **0.2.0** (§9). |

### Accepted existence signals (no titles, ids or counts)

These are the minimum needed for integrity. Each one tells a caller who already holds write or read on
the task in question that *some* related task exists:

- `400 INVALID_PARENT` when the cycle runs through an unreadable task.
- A readable task missing from the parent options because it is below the edited task through an
  unreadable task.
- `409 SUBTASKS_OPEN` and then `403 SUBTASKS_FORBIDDEN` when the only unfinished descendants are
  unreadable or read-only. Consequence: such a task cannot be completed until someone with access
  finishes or unlinks those descendants.
- `403 SUBTASKS_FORBIDDEN` on move for the same reason.
- The web UI shows "None" for an unreadable parent and cannot clear it. The user can still replace
  it, and the CLI/API can clear it with `parentId: null` (write on the child is enough).

---

## 3. Remaining questions

**Blocking:** none. Implementation can start once the coordinator accepts this document.

**Consequences of the maintainer's answers.** They are implemented as stated; the coordinator should
confirm they are acknowledged:

1. Under R4, descendants that live in **other** projects are moved to the target project too.
2. Under R7, with "decline = zero writes", a task with unfinished descendants can be completed only
   together with them; there is no "complete only this task" option.

**Proposed defaults (non-blocking):**

3. Add subtask creates the draft in the parent's project, with the caller as assignee (like
   `NewTaskBar`). The project can be changed later with Move.
4. After the subtask is saved, the sheet returns to the parent, whose Depends on list shows the new
   subtask.

---

## 4. Data model and migration (proposal only; do not run)

`server/src/db/schema/tasks.ts` (import `type AnyPgColumn`):

```ts
// A deleted parent frees only its direct subtasks; nesting rules live in the tasks service.
parentId: uuid('parent_id').references((): AnyPgColumn => tasks.id, { onDelete: 'set null' }),
...
check('tasks_not_own_parent', sql`${t.parentId} <> ${t.id}`),
index('tasks_parent_idx').on(t.parentId),
```

`drizzle/0034_<generated>.sql` from `npm run db:generate`, equivalent to:

```sql
ALTER TABLE "tasks" ADD COLUMN "parent_id" uuid;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_id_tasks_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;
CREATE INDEX "tasks_parent_idx" ON "tasks" USING btree ("parent_id");
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_not_own_parent" CHECK ("tasks"."parent_id" <> "tasks"."id");
```

- Purely additive: existing tasks become roots (`parent_id` null); no backfill.
- The nullable column without a default is a metadata-only change; the FK and the check validate
  instantly on all-null data; `CREATE INDEX` briefly blocks writes on `tasks`.
- Old application code ignores the column, so the migration is safe ahead of the deploy.
- Rolling back: drop the constraint, index and column. That loses links, not tasks.
- Keep the generated `drizzle/meta` snapshot and journal.
- **Deployment:** the terotero instance uses the production database. The coordinator must ask the
  maintainer before running the migration there. Implementers never run it outside local test
  databases.

---

## 5. Contracts

### 5.1 `shared/src/tasks.ts`

```ts
/** A readable task referenced by another one; never built for unreadable tasks. */
export const taskRefSchema = z.strictObject({ id: idSchema, title: z.string(), projectName: z.string() });
export type TaskRef = z.infer<typeof taskRefSchema>;

taskSchema: add after `tags`
  // Null when there is no parent or the requesting user cannot read it.
  parent: taskRefSchema.nullable(),

createTaskSchema: add  parentId: idSchema.nullable().optional(),

updateTaskSchema: add  parentId: idSchema.nullable().optional(),
                       // Required to complete a task whose descendants are not all done.
                       completeSubtasks: z.literal(true).optional(),
  keep the non-empty refine; add
  .refine((v) => v.completeSubtasks === undefined || v.status === 'done', { path: ['completeSubtasks'] })

export const taskParentOptionsQuerySchema = z.strictObject({ taskId: idSchema.optional() });
export const taskParentOptionsSchema = z.strictObject({ items: z.array(taskRefSchema) });
```

`GET /api/tasks/:id/subtasks` returns the existing `tasksSchema`.

### 5.2 Error codes (`shared/src/auth.ts` `API_ERROR_CODES`)

Add `SUBTASKS_OPEN` and `SUBTASKS_FORBIDDEN`. Bodies are exactly `{ "error": { "code": "<CODE>" } }`:
no `message`, `taskIds` or `issues`.

| HTTP | Code | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | schema failures, incl. `completeSubtasks` without `status: 'done'` |
| 400 | `INVALID_PARENT` | parent = self, or would create a cycle |
| 400 | `INVALID_REFERENCE` | move root already in the target project (existing) |
| 403 | `FORBIDDEN` | no write on the child / the move root / a root or target project (existing) |
| 403 | `SUBTASKS_FORBIDDEN` | a descendant (or its project) blocks a move or a recursive completion |
| 404 | `NOT_FOUND` | task, parent, `taskId` or target project missing **or unreadable** (indistinguishable) |
| 409 | `SUBTASKS_OPEN` | completing a task with unfinished descendants without `completeSubtasks: true` |
| 409 | `CONFLICT` | topology transaction still failing after its retries (§6.5) |
| 409 | `ASSIGNEE_CANNOT_READ` | existing; also when a moved descendant's assignee cannot read the target |

### 5.3 Endpoints

| Method | Path | Body / query | Response | Change |
| --- | --- | --- | --- | --- |
| POST | `/api/projects/:id/tasks` | + `parentId` | `Task` 201 | extended |
| PATCH | `/api/tasks/:id` | + `parentId`, `completeSubtasks` | `Task` | extended |
| POST | `/api/tasks/:id/move` | unchanged `{ projectId }` | root `Task` | now moves the subtree |
| DELETE | `/api/tasks/:id` | — | 204 | detaches direct children |
| GET | `/api/tasks/:id/subtasks` | — | `Tasks` | new |
| GET | `/api/tasks/parent-options` | `?taskId=` optional | `{ items: TaskRef[] }` | new; register before `/api/tasks/:id`, like `/api/tasks/filter-options` |

Both GET endpoints work with read tokens. Existing request shapes keep working, and every new field
is optional.

---

## 6. Transaction and locking protocol

### 6.1 Topology lock

`server/src/services/task-topology.ts` (new) owns one global, transaction-scoped advisory lock **G**:

```ts
// Two-int key space: never collides with `pg_advisory_xact_lock(hashtext(...))` (single bigint) used for ranks.
const TOPOLOGY_LOCK = [20261111, 1] as const;
export const TOPOLOGY_LOCK_KEYS = TOPOLOGY_LOCK; // tests use it to hold G
async function lockTopology(tx: Tx): Promise<void>; // select pg_advisory_xact_lock(k1, k2)
```

A **topology transaction** is any transaction that creates a task with a parent, writes
`tasks.parent_id`, writes `tasks.project_id`, deletes tasks, or sets a status to `done`. Exactly these
service functions are topology transactions:

| Function | When |
| --- | --- |
| `createTask` | `input.parentId` is a non-null id |
| `updateTask` | `input.parentId !== undefined` or `input.status === 'done'` |
| `moveTask` | always |
| `deleteTask` | always |
| `deleteProject` (`projects.ts`) | always |

Rules:

1. **G is the first statement** of every topology transaction, before any row lock or read used for a
   decision. A topology transaction therefore waits for G while holding no other lock.
2. Topology transactions take no other advisory lock; non-topology transactions never take G.
3. While a transaction holds G, the topology (`parent_id`, `project_id`, task existence) is frozen:
   every writer of it holds G. Recursive reads after G have no phantoms.
4. Row locks after G, in this order: task rows in ascending id; then notes (ascending id); then asset
   links/assets as existing helpers already do (assets in id order before links).
5. Task rows that will be **updated** are locked `for('no key update')`. This is compatible with the
   `FOR KEY SHARE` locks that FK inserts take (`task_ranks`, `task_subscribers`, notes, asset links),
   so a multi-row topology transaction never waits on such a reader while holding other task rows.
   Only the row deleted by `deleteTask` is locked `for('update')`. The existing single-row locks in
   `updateTask`, `moveTask` and `changeTaskSubscription` switch to `no key update` too. They update
   no key column, so behaviour is unchanged and contention drops.
6. **Every check runs after the locks**, reading fresh rows: existence, ACL, cycles, descendants,
   statuses. Nothing decided before G is trusted.
7. Isolation stays PostgreSQL's default **READ COMMITTED**; see §6.3.

### 6.2 Why this removes the v1 deadlocks

v1 flaw: Move(P) held P and then updated child C, while Link(C→P) held C and waited for P; FK
`SET NULL` on delete had the same shape. Under this protocol:

- **Topology vs topology:** each one waits for G while holding nothing, and only one holds G at a
  time. They are fully serialized: no deadlock and no interleaving. Link(C→P), Move(P), Delete(P) and
  recursive completion all qualify.
- **Topology T vs non-topology N.** N never waits for G. For a deadlock N would have to hold a row
  that T wants while waiting for a row that T holds:
  - Single-task writers (`updateTask` without parent/done, `changeTaskSubscription`, `unlinkAsset`
    of a task-owned link, note writes) lock at most one task row. After it they lock only that task's
    own notes/links/assets, or nothing. T locks every task row before any note or link (rule 4), so
    T and N acquire the shared rows in the same order.
  - FK readers that take `KEY SHARE` on many task rows (`moveTaskRank` inserting ranks, subscriber
    and note inserts) do not conflict with T's `NO KEY UPDATE` locks (rule 5).
  - T's only `FOR UPDATE`/`DELETE` on tasks is `deleteTask`'s single row and `deleteProject`'s
    cascade.
- **Residual, pre-existing:** `deleteProject` deletes many task rows in cascade order, and
  `moveTaskRank` key-shares many task rows. These two can deadlock today, independently of this
  feature. PostgreSQL detects it (`40P01`); the topology side is retried (§6.5), and `moveTaskRank`
  keeps its current behaviour. This is out of scope here and is listed in §11.

### 6.3 READ COMMITTED hazards and how each is handled

| Hazard | Handling |
| --- | --- |
| Each statement sees a new snapshot; a check and a later write may observe different states. | Topology is frozen by G (rule 3); row fields are re-read after their row lock (rule 6). |
| `SELECT … FOR [NO KEY] UPDATE` waits for a row and then returns its **latest** version, but rows that only *start* matching the `WHERE` during the wait are not added (phantoms). | Descendant and child sets are always computed by a fresh recursive statement **after** G, never by "lock, then assume the set". The open descendants to complete are selected and locked in one statement after G, then re-filtered by `status <> 'done'` in the `UPDATE`. |
| A non-topology writer may change a descendant's status after the open set was read. | Rows are locked before the `UPDATE`; the result equals a serial order. Example: a descendant reopened after the lock stays reopened afterwards (D11). |
| Grants and overrides (`project_teams`, `item_teams`, team membership) are not frozen by G. | ACL is evaluated after the locks, inside the writing transaction. This is the same race window as every existing write in the app; this feature does not widen it. |
| REPEATABLE READ / SERIALIZABLE would take the snapshot at the G statement, i.e. before the wait. | They are not used. |

### 6.4 Recursive queries

In `task-topology.ts`; both use `UNION` (not `UNION ALL`), so they terminate even on corrupt cyclic
data. Correctness rests on G plus D4, not on the CTE. There is no JS recursion and no depth limit.

```ts
/** `id` and all its ancestors, unordered. */
export async function ancestorIds(tx: Tx, id: string): Promise<string[]>;
// with recursive a(id, parent_id) as (
//   select id, parent_id from tasks where id = $1
//   union select t.id, t.parent_id from tasks t join a on t.id = a.parent_id)
// select id from a

/** All descendants of `id`, excluding it. */
export async function descendantIds(db: Db | Tx, id: string): Promise<string[]>;
// with recursive d(id) as (
//   select id from tasks where parent_id = $1
//   union select t.id from tasks t join d on t.parent_id = d.id)
// select id from d
```

**Acyclicity argument.** Invariant: the parent graph is acyclic. It holds initially (all null) and is
preserved because every `parent_id` write holds G, and under G the ancestor walk of the new parent P
sees the frozen, committed graph:
- Linking C→P is allowed only if C ∉ ancestors(P) ∪ {P}, so the new edge closes no cycle.
- Create adds a new leaf, so no cycle is possible.
- Unlink, set-null on delete and moves remove or keep edges, so no cycle is created.

### 6.5 Bounded retries

```ts
/** Runs `fn` in a transaction that first takes G; retries the whole transaction on 40P01/40001. */
export async function topologyTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
export function isRetryableDbError(error: unknown): boolean; // (error.cause ?? error).code ∈ {'40P01','40001'}
```

- At most **3 attempts** in total, with a 10–50 ms jittered pause between them. After the third
  failure the function throws `ApiError(409, 'CONFLICT')`. Any other error propagates unchanged and is
  not retried.
- `fn` must have no side effects outside the database. Blob deletion stays after the transaction, as
  `deleteTask`/`deleteProject` already do. Notifications and audit entries are rows, so they roll back.
- Expected retries are 0. They exist only for the residual case in §6.2 and for unknown future
  writers.

---

## 7. Server changes

### 7.1 `server/src/authz/items.ts`

No change. `requireItem`, `canItem`, `itemFilter` and `writableItemIds` cover every need.

### 7.2 `server/src/services/tasks.ts`

- `TaskInput` gains `parentId?: string | null`; `updateTask` input gains `completeSubtasks?: true`.
- `assemble()`: one batched query for parents, then `parent: found ?? null`:

  ```sql
  select t.id, t.title, p.name as "projectName" from tasks t join projects p on p.id = t.project_id
  where t.id in (<parent ids>) and itemFilter(actor, 'task', t)
  ```

- **`createTask`**. With a non-null `parentId`, use `topologyTransaction`; otherwise keep the existing
  transaction. Inside:
  1. `requireProject(actor, projectId, 'write')`
  2. `requireItem(actor, 'task', parentId, 'read', tx)` → 404
  3. existing assignee check, then insert with `parentId`, then the existing tail.
- **`updateTask`**. Use `topologyTransaction` when `input.parentId !== undefined ||
  input.status === 'done'`, otherwise the existing transaction. Then:
  1. Lock the row `for('no key update')`, then `requireItem(actor, 'task', id, 'write')`.
  2. **Link check**, when `input.parentId` is a non-null id ≠ `current.parentId`:
     - `requireItem(actor, 'task', input.parentId, 'read', tx)` → 404;
     - if `(await ancestorIds(tx, input.parentId)).includes(id)` → 400 `INVALID_PARENT`.

     `input.parentId === current.parentId` → drop the key (no-op). `null` → no check.
  3. **Completion check**, when `input.status === 'done' && current.status !== 'done'`:
     - `open = select * from tasks where id in (descendantIds(id)) and status <> 'done' order by id for no key update`;
     - if `open.length`:
       - without `completeSubtasks` → 409 `SUBTASKS_OPEN`;
       - if `(await writableItemIds(actor, 'task', open.map((r) => r.id), tx)).size < open.length` → 403 `SUBTASKS_FORBIDDEN`.
  4. Existing assignee-active check. **All checks above run before any write.**
  5. Writes:
     - if `open` is non-empty: `update tasks set status = 'done', updated_at = now() where id in (open) and status <> 'done' returning *`;
     - for each returned row, `notifyTaskStatusChanged(tx, actor, row, previous.status)`;
     - then the existing update of the task (strip `completeSubtasks` before `.set`), the existing tail.
- **`moveTask(actor, id, projectId)`** — always `topologyTransaction`:
  1. Lock the root `for('no key update')`; `requireItem(actor, 'task', id, 'write')`; `NOT_FOUND` if missing.
  2. `requireMove(actor, root.projectId, projectId, tx)` (existing: write on both projects, different).
  3. `ids = [id, ...await descendantIds(tx, id)]`;
     `rows = select * from tasks where id in ids order by id for no key update`;
     `moving = rows.filter((r) => r.projectId !== projectId)` (always contains the root).
  4. If `(await writableItemIds(actor, 'task', movingIds, tx)).size < moving.length`, or
     `canProject(actor, p, 'write')` is false for any distinct `p` among `moving` project ids
     → 403 `SUBTASKS_FORBIDDEN`. All checks happen before any write.
  5. Writes, in id order over `moving`, through the extracted helper
     `moveOneTask(tx, actor, row, projectId)` (the current body of `moveTask` from the notes lock to
     the audit entry, unchanged):
     - lock owned notes;
     - clear item teams of task, notes and links; reset `team_override`; set `project_id`;
     - assignee read check → 409 `ASSIGNEE_CANNOT_READ`, which rolls back everything, so zero
       persisted writes;
     - drop subscribers who can no longer read; retarget notifications;
     - audit `task.move`.

     **`parent_id` is not written for any row** (D8).
  6. Return `one(await assemble(actor, [rootAfterMove], tx))`.
- **`deleteTask`** — `topologyTransaction`; the existing body with the row lock kept as
  `for('update')`. The FK detaches the direct children. Blob deletion stays after the transaction.
- **`listTaskSubtasks(actor, id)`** (new):
  - `requireItem(actor, 'task', id, 'read')`;
  - `select * from tasks where parent_id = id and itemFilter(actor, 'task', tasks) order by created_at asc, id asc`,
    with the comment `// shortcut: no limit; add pagination if a task nears 200 direct subtasks`;
  - return `{ items: await assemble(actor, rows, db) }`.
- **`listTaskParentOptions(actor, { taskId })`** (new; no G, read-only; every write re-checks):
  - if `taskId`: `requireItem(actor, 'task', taskId, 'read')`; `excluded = [taskId, ...descendantIds(db, taskId)]`;
  - `select t.id, t.title, p.name from tasks t join projects p … where itemFilter(actor, 'task', t)
    and t.id not in excluded order by p.name, t.title, t.id`, with no limit and the comment
    `// shortcut: uncapped by decision; add search/pagination if readable tasks reach the thousands`;
  - parse with `taskParentOptionsSchema`.

### 7.3 `server/src/services/projects.ts`

`deleteProject` runs in `topologyTransaction`: G first, then the existing project-row lock and body.
Blob deletion stays after the transaction. Tasks in other projects whose parent is deleted are detached
by the FK (D7).

### 7.4 `server/src/routes/tasks.ts`

```ts
app.get('/api/tasks/parent-options', async (c) =>
  c.json(await listTaskParentOptions(c.get('user'), query(c, taskParentOptionsQuerySchema))));   // next to filter-options
app.get('/api/tasks/:id/subtasks', async (c) =>
  c.json(await listTaskSubtasks(c.get('user'), routeId(c))));                                        // next to /subscribers
```

The create, update, move and delete routes are unchanged; their bodies come from the shared schemas.

---

## 8. Web

### 8.1 Hooks (`web/src/features/tasks/use-tasks.ts`)

- `useTaskSubtasks(id)`: key `['tasks', 'subtasks', id]`, parse `tasksSchema`.
- `useTaskParentOptions(taskId?: string)`: key `['tasks', 'parent-options', taskId ?? null]`, GET
  `/tasks/parent-options[?taskId=]`, parse `taskParentOptionsSchema`.
- Both keys start with `'tasks'`, so the existing invalidations refresh them.
- `useConfirmedTaskUpdate(projectId)` (new). It wraps `useUpdateTask` and is the **only** way the web
  writes a task status:

  ```ts
  function useConfirmedTaskUpdate(projectId: string): {
    mutate: (input: UpdateTaskInput & { id: string }, options?: { onSuccess?: (task: Task) => void }) => void;
    isPending: boolean;
    error: unknown;          // never the SUBTASKS_OPEN error
    dialog: ReactNode;       // render once next to the control
  };
  ```

  - On `SUBTASKS_OPEN` it calls `update.reset()`, keeps `{ input, options }` in state, and opens a
    `ConfirmDialog` with:
    - title **Complete subtasks too?**;
    - description **This task has subtasks that are not done. Completing it also marks every one of
      them as done. If you cancel, nothing is saved.** (generic: no count, no titles);
    - action **Complete all**.
  - Confirm → `update.mutate({ ...input, completeSubtasks: true }, options)`. A later error, e.g.
    `SUBTASKS_FORBIDDEN`, appears in the dialog's `error`.
  - Cancel → clear the state and send **no request**. The controlled status selects fall back to the
    server value by themselves.
- Replace `useUpdateTask` with `useConfirmedTaskUpdate` in `TaskRow` (`tasks-tab.tsx`), in
  `dashboard/selected-context.tsx` (status and assignee use the same instance), and in `TaskForm`.
  Render `dialog` in each.

### 8.2 `web/src/features/tasks/task-parent.tsx` (new)

- `TaskParentPicker({ taskId, current, value, onChange, disabled })`. A combobox like the one in
  `features/assets/asset-dialogs.tsx` (`Popover` + `Command`, client-side filter on title and project
  name):
  - items: **None**, then options rendered as `title — projectName`; all options, uncapped;
  - trigger label: the selected option; `current` when `value === current?.id` and the option is
    missing; otherwise **None**;
  - loading and error states through `ApiErrorMessage`.
- `TaskSubtasks({ task, onOpenTask })`. `Section` **Depends on**:
  - one row per readable direct child in server order: status label, title, and project name when it
    differs from `task.projectName`;
  - the title is a link-style `Button` calling `onOpenTask(id)` when that prop is given;
  - empty state **No subtasks**; `LoadingState` and `ApiErrorMessage`;
  - no add/remove controls in the list.

### 8.3 `task-sheet.tsx`

**TaskForm**

- New props: `initialParent?: TaskRef | null`, `onCancel?: () => void`, `onAddSubtask?: () => void`.
- State: `initialParentId = task ? task.parent?.id ?? null : initialParent?.id ?? null`, plus
  `parentId` state.
- `dirty`: any field differs from its initial value (title, description, status, assignee, due date,
  tags, `parentId`), or `teams.input !== undefined`.
- Payloads:
  - create: `...(parentId && { parentId })`;
  - update: `...(parentId !== initialParentId && { parentId })` (D6).
- One `save(onSuccess)` path sends through `useConfirmedTaskUpdate` (update) or `useCreateTask`
  (create). Submit uses `save(close)`; create keeps `onCreated`.
- Field **Belongs to**, after Due date:
  - with `canWrite`: `TaskParentPicker` with `taskId = task?.id` and `current = task?.parent ?? initialParent`;
  - read-only: the parent title as a button calling `onOpenTask`, or **None**.
- Footer:
  - **Cancel** calls `onCancel` when it is given, otherwise it stays `SheetClose`;
  - in edit mode with `onAddSubtask`: an outline `type="button"` **Add subtask** on the left,
    disabled while pending or when `dirty && !title.trim()`;
  - clicking it: `dirty ? save(() => onAddSubtask()) : onAddSubtask()`. On error or a declined
    confirmation `onAddSubtask` is never called.

**AuthorizedTaskForm**

- Renders `<TaskSubtasks task onOpenTask />` before `TaskSubscribers`.
- Passes `onAddSubtask` only when `projectCanWrite`.

**TaskSheet**

- New prop `onOpenTask?: (id: string) => void`; `tasks-tab.tsx` passes its existing `openTask`.
- Internal state `subtaskDraft: { parent: TaskRef; projectId: string } | null`, reset when `id`
  changes.
- While it is set, the sheet renders **only** the draft form, never both, because both forms use
  `id="task-form"`. The draft is:

  ```tsx
  <TaskForm key={`draft-${parent.id}`} projectId={projectId} initialParent={parent}
    initialAssigneeId={me.data?.id ?? null} onCancel={() => setSubtaskDraft(null)}
    onCreated={() => setSubtaskDraft(null)} close={close} />
  ```

  The sheet title is **New subtask**.
- `NewTaskBar`'s draft sheet is unchanged apart from the picker, which is available in every create
  form.

### 8.4 i18n

`tasks.json`:

| Key | Text |
| --- | --- |
| `fields.parent` | Belongs to |
| `parentNone` | None |
| `parentSearch` | Search tasks |
| `parentNoMatches` | No matching tasks |
| `dependsOn` | Depends on |
| `dependsOnEmpty` | No subtasks |
| `addSubtask` | Add subtask |
| `newSubtask` | New subtask |
| `completeSubtasksTitle` | Complete subtasks too? |
| `completeSubtasks` | the description in §8.1 |
| `completeSubtasksAction` | Complete all |
| `confirmDelete` | append " Its direct subtasks are kept and no longer belong to a task." |

`common.json`:

| Key | Text |
| --- | --- |
| `errors.INVALID_PARENT` | This parent cannot be used. Nothing can belong to itself or to one of its own subtasks or child projects, and projects allow only one level. |
| `errors.SUBTASKS_OPEN` | This task has subtasks that are not done. |
| `errors.SUBTASKS_FORBIDDEN` | You cannot change every subtask of this task, so nothing was changed. |
| `moveTaskWarning` | Its notes, assets and all of its subtasks move with it. |

---

## 9. CLI 0.2.0

- `cli/src/context.ts`:
  - options: `parent: { type: 'string' }`, `'complete-subtasks': { type: 'boolean' }`;
  - `messages`:
    - `INVALID_PARENT: 'This parent cannot be used: it is the task itself or one of its subtasks.'`;
    - `SUBTASKS_OPEN: 'This task has subtasks that are not done. Re-run with --complete-subtasks to complete them too.'`;
    - `SUBTASKS_FORBIDDEN: 'You cannot change every subtask of this task; nothing was changed.'`.
- `cli/src/commands/tasks.ts`:
  - `fields(v)` adds
    `...(v.parent !== undefined ? { parentId: v.parent === 'none' ? null : checked(idSchema, v.parent) } : {})`;
  - `create` allows `parent`;
  - `update` allows `parent` and `complete-subtasks`; it adds `completeSubtasks: true` when the flag
    is set, and the shared schema refuses it without `--status done` (usage error, no request);
  - new `subtasks <task-id>` → GET `/tasks/:id/subtasks`;
  - delete confirmation appends " Its direct subtasks are kept.";
  - `move` gets no new prompt; the help says that subtasks move along.
- `cli/src/run.ts` help:
  - `--parent <task-id>|none` on create and update;
  - `--complete-subtasks` on update;
  - a `tasks subtasks <task-id>` line;
  - move: `(moves its subtasks too)`.
- Release **0.2.0** in sync: `shared/src/cli.ts` `CLI_VERSION`, `cli/package.json`, and the `cli`
  workspace entry in `package-lock.json`. Never bypass the web `prebuild` hook.
- What 0.1.1 does against the new server:
  - `tasks attach` and `notes create --task` fail with `INVALID_RESPONSE`, because the strict DTO has
    the new key `parent`;
  - the new error codes fail the strict `apiErrorSchema`, so 0.1.1 prints `INTERNAL_ERROR: Request failed.`;
  - every other command prints raw JSON and keeps working;
  - the existing version-mismatch warning points users to reinstall.

  0.2.0 against an old server is not supported (same build).
- `scripts/test-cli-distribution.mjs`: add `parent: null` to its task fixture.
- `docs/cli/INSTALL.md`:
  - examples for `--parent`, `--parent none`, `--complete-subtasks` and `tasks subtasks`;
  - one paragraph with the rules: any project, read on the parent and write on the task to link,
    move takes subtasks along, delete detaches direct subtasks, completion needs confirmation.

---

## 10. Tests

Concurrency tests are **deterministic**. Do not race requests with `Promise.all`; use these helpers.

`server/src/test/locks.ts` (new):

- `holdTopologyLock()`: opens a dedicated `postgres(DATABASE_URL_TEST, { max: 1 })` connection, runs
  `begin; select pg_advisory_xact_lock(k1, k2)` and returns `release()` (commit + end).
- `holdRowLock(taskId, strength: 'update' | 'key share')`: same idea, for a task row.
- `waitForWaiters(n, kind: 'topology' | 'row')`: polls `pg_locks` (`granted = false`, matching
  advisory keys or `relation = 'tasks'::regclass`) until at least `n` waiters exist, failing after 5 s.
- Pattern: hold the lock → start request 1 → `waitForWaiters(1)` → start request 2 →
  `waitForWaiters(2)` → release → await both. PostgreSQL grants queued waiters in order, so request 1
  runs first.

Invariant asserted after every mutating test (helper `expectAcyclic()`): no task is its own ancestor
(a recursive CTE over `(start, current, path)` with `UNION ALL`, stopping when `current = any(path)`,
returns no row where `current = start`). Every error body is asserted to equal
exactly `{ error: { code } }`.

### 10.1 Server — `server/src/routes/task-parents.test.ts` (new)

Actors: writer, a reader of project B, outsider; tasks across projects A and B; hidden tasks via a
team override that excludes the actor.

**Read and visibility**

| ID | Case | Expected |
| --- | --- | --- |
| V1 | `GET /tasks/:id` with a readable cross-project parent | `parent {id,title,projectName}` |
| V2 | Parent unreadable | `parent: null`; body contains no parent id |
| V3 | List endpoints | every item has `parent` |
| V4 | `GET /tasks/:id/subtasks` | readable direct children only, all projects, order `created_at, id` (equal `created_at` set in DB) |
| V5 | Subtasks: grandchildren, hidden child | not listed |
| V6 | Subtasks of an unreadable task | 404 |
| V7 | Parent options without `taskId` | all readable tasks of all projects, ordered `project name, title, id`; no unreadable |
| V8 | Parent options with `taskId` | excludes the task, all its descendants incl. ones below a hidden task |
| V9 | Parent options with 250 readable tasks | 250 returned |
| V10 | Parent options with an unreadable `taskId` | 404 |

**Link, create and unlink**

| ID | Case | Expected |
| --- | --- | --- |
| L1 | Create with a readable parent in another project (write on target project) | 201, `parent` set |
| L2 | Create, parent missing / unreadable | 404 identical; no row inserted |
| L3 | Create, parent read-only to the caller | 201 (read suffices) |
| L4 | Update child (write) → parent read-only | 200 |
| L5 | Update child read-only / unreadable | 403 / 404 |
| L6 | `parentId` = self | 400 `INVALID_PARENT` |
| L7 | Link A under its descendant, depth 5 | 400 `INVALID_PARENT` |
| L8 | Same cycle via an unreadable intermediate | 400 `INVALID_PARENT` |
| L9 | Depth 50 chain built by links | all 200 (no cap) |
| L10 | `parentId: null` with a hidden parent | 200, cleared |
| L11 | Re-send the current parent after it became unreadable | 200, unchanged |
| L12 | PATCH other fields while the parent is hidden | `parent_id` unchanged in DB |

**Completion**

| ID | Case | Expected |
| --- | --- | --- |
| S1 | Done on a task whose descendants are all done / that has none | 200, no flag needed |
| S2 | Done with open descendants (depth ≥ 2), no flag | 409 `SUBTASKS_OPEN`; DB unchanged, including the other fields sent in the same PATCH |
| S3 | Same with `completeSubtasks: true` | 200; X and every open descendant `done`; already-done ones keep `updated_at` |
| S4 | Flag, one open descendant read-only / hidden | 403 `SUBTASKS_FORBIDDEN`; zero writes |
| S5 | Flag, a done descendant unreadable | 200 (not touched) |
| S6 | `completeSubtasks` with status `doing` or without status | 400 `VALIDATION_ERROR` |
| S7 | Reopen a child of a done parent; create an open subtask under a done parent | 200/201, the parent stays `done` |
| S8 | Notifications | one status notification per completed task |

**Move**

| ID | Case | Expected |
| --- | --- | --- |
| M1 | Move a root whose descendants span A and C to B | all in B; every `parent_id` unchanged; notes and assets follow; overrides reset; one audit entry per moved task |
| M2 | Root has a parent in A | the root keeps it (cross-project) |
| M3 | A descendant already in B | untouched (`updated_at`, overrides) |
| M4 | A descendant read-only / hidden / its project read-only | 403 `SUBTASKS_FORBIDDEN`; nothing moved, no notes/assets/teams/subscribers changed |
| M5 | A descendant's assignee cannot read B | 409 `ASSIGNEE_CANNOT_READ`; nothing moved |
| M6 | Root in B already / target unreadable | 400 `INVALID_REFERENCE` / 404 |
| M7 | Sibling branches and the root's parent | unchanged |

**Delete**

| ID | Case | Expected |
| --- | --- | --- |
| D1 | Delete a parent with readable, hidden and cross-project children, plus grandchildren | 204; children kept with `parent_id` null; grandchildren still under the children |
| D2 | Delete a project containing a parent whose children live in other projects, and a parent+child inside it | 204; outside children detached; no FK error |

**Concurrency (deterministic)**

| ID | Case | Expected |
| --- | --- | --- |
| K1 | Hold G; queue Link(C→P), then Move(P → B); release | link 200; the move then moves P **and C**; no deadlock |
| K2 | Hold G; queue Move(P), then Link(C→P); release | both 200; C under P, P in B |
| K3 | Hold G; queue Delete(P), then Link(C→P) | 204, then 404 |
| K4 | Hold G; queue Link(C→P), then Delete(P) | 200, then 204; C `parent_id` null |
| K5 | Hold G; queue A→B, then B→A | 200, then 400 `INVALID_PARENT` |
| K6 | Hold G; queue A→B, then C→A, then B→C | 200, 200, 400 |
| K7 | Hold G; queue Complete(X, flag), then Link(open Y under a child of X) | 200, then 200; Y stays open (D11) |
| K8 | Reverse of K7 | Y completed too |
| K9 | Hold G; queue Delete project(A), then Link(C in B → P in A) | 204, then 404 |
| K10 | `holdRowLock(C, 'update')` (stands for a single-row writer); start Move(P, C's parent); `waitForWaiters(1,'row')`; queue Link(X→P); release the row | move 200, then link 200; no `40P01` |
| K11 | `holdRowLock(C, 'key share')` (stands for rank/subscriber inserts); Move(P) | completes while the lock is still held (proves rule 5) |
| K12 | Every request in K1–K11 | no 500 |

**Retry** — `server/src/services/task-topology.test.ts` (unit; no HTTP)

| ID | Case | Expected |
| --- | --- | --- |
| Y1 | `fn` throws `{ cause: { code: '40P01' } }` twice, then returns | resolves; 3 calls |
| Y2 | Always `40001` | `ApiError` 409 `CONFLICT` after 3 calls |
| Y3 | Other error | rethrown after 1 call |
| Y4 | G is taken before `fn` runs | holder blocks `fn` (with `holdTopologyLock`) |

### 10.2 Server — migration test `server/src/db/task-parent-migration.test.ts`

With `withMigrationSchema`, as in `task-assets-same-project-migration.test.ts`:

1. Apply through `0033`.
2. Insert a user, a project and a task.
3. Apply `0034`.
4. Assert:
   - `parent_id` is null;
   - setting `parent_id = id` violates `tasks_not_own_parent`;
   - deleting a parent nulls only its direct child (a grandchild keeps its parent);
   - `tasks_parent_idx` exists.

### 10.3 Existing server tests

- Add `parent: null` to the DTO expectations in `server/src/routes/tasks.test.ts` and
  `server/src/teams.test.ts`.
- Existing move tests (`moves.test.ts`, `tasks.test.ts`) must pass unchanged for tasks without
  subtasks.
- Version assertions use `CLI_VERSION`.

### 10.4 Web

**Fixtures:** add `parent: null` in `use-tasks.test.tsx`, `new-task-bar.test.tsx`,
`tasks-page.test.tsx`, `task-sheet.test.tsx`, `dashboard/selected-context-size.test.tsx` and
`e2e/batch-task-layout.spec.ts`.

`task-sheet.test.tsx`:

| ID | Case | Expected |
| --- | --- | --- |
| W1 | Edit, untouched picker, Save | PATCH without a `parentId` key |
| W2 | Hidden parent (`parent: null`), Save | no `parentId` key |
| W3 | Choose an option / None | `parentId: id` / `null` |
| W4 | Picker | fetches `?taskId=<id>`; shows `title — project`; filters; renders 250 options |
| W5 | Read-only task | no picker; parent button or "None" |
| W6 | Depends on | server order, status, project name for cross-project, `onOpenTask(id)` on click, empty state |
| W7 | Add subtask, clean form | no request; the draft shows "New subtask" with the parent preselected; nothing is sent until Save; Save POSTs `parentId` to the parent's project; the sheet returns to the parent |
| W8 | Add subtask, dirty form | PATCH first, then the draft; on PATCH error no draft and the error is shown |
| W9 | Add subtask, dirty form changing status to done, `SUBTASKS_OPEN` | dialog; cancel → no draft, no further request; confirm → PATCH with `completeSubtasks`, then the draft |
| W10 | Draft Cancel | returns to the parent, no request |
| W11 | Add subtask without project write | button absent |
| W12 | Save with status done → `SUBTASKS_OPEN` | dialog with generic text; cancel → one request total, form keeps its values; confirm → second request with `completeSubtasks: true` |
| W13 | Confirm → `SUBTASKS_FORBIDDEN` | error shown in the dialog |

Other web tests:

| ID | Where | Expected |
| --- | --- | --- |
| W14 | `tasks-page.test.tsx`: inline status select → done with `SUBTASKS_OPEN` | same dialog; cancel leaves the select on the server value |
| W15 | Dashboard selected-context status | same protocol |
| W16 | `tasks-page.test.tsx`: subtask click | `?task=<child>`, other params kept |

### 10.5 CLI — `cli/src/commands/task-features.test.ts` and `cli.test.ts`

- `create --parent <id>` → `parentId` in the body.
- `update --parent none` → `null`.
- An invalid `--parent` → usage error, no request.
- `update --status done --complete-subtasks` → `completeSubtasks: true`.
- `--complete-subtasks` without `--status done` → usage error, no request.
- A `409 SUBTASKS_OPEN` response → exit code for 409 and the fixed message.
- `tasks subtasks <id>` → GET.
- DTOs with `parent` parse in `tasks attach` and in `notes create --task`.
- Unknown flags are rejected on other actions.

### 10.6 Full checks per slice

- `npm run typecheck`, `npm run lint`, `npm run format:check`, `git diff --check`.
- `npm test`, with the server against an isolated local `prismage_test_*` database through
  `DATABASE_URL_TEST`; never the real `DATABASE_URL`.
- S1 and S4 also: `npm run test:cli:distribution`.
- E2E is not required.

---

## 11. Implementation slices

Branch `feat/task-dependency` from `main`, slices in order. After each slice the coordinator reviews
the diff and runs the full checks; every slice keeps all suites green. Concurrency-heavy server work
is S1–S2, mechanical UI/CLI work is S3–S4.

**S1 — Schema, contracts, topology module, link/read/delete**

- Owns:
  - `server/src/db/schema/tasks.ts`, `drizzle/0034_*` and `drizzle/meta/*`;
  - `shared/src/tasks.ts`, `shared/src/auth.ts` (two codes), `shared/src/cli.ts`, `cli/package.json`,
    `package-lock.json` (CLI version only);
  - `server/src/services/task-topology.ts` (+ test), `server/src/test/locks.ts`;
  - `server/src/services/tasks.ts`: `assemble`, `createTask`, `updateTask` parent path, `deleteTask`,
    `listTaskSubtasks`, `listTaskParentOptions`, lock strength;
  - `server/src/services/projects.ts` (`deleteProject` wrapper), `server/src/routes/tasks.ts`;
  - `web/src/i18n/locales/en/common.json` (three error texts), `cli/src/context.ts` (messages only);
  - the `parent: null` fixtures from §10.3/§10.4, `scripts/test-cli-distribution.mjs`.
- Tests: V1–V10, L1–L12, D1–D2, K3–K6, K9, K12, Y1–Y4, §10.2.

**S2 — Subtree move and recursive completion (server)**

- Owns: `server/src/services/tasks.ts` (`moveTask` + `moveOneTask`, `updateTask` completion path).
- Tests: S1–S8, M1–M7, K1–K2, K7–K8, K10–K11.

**S3 — Web**

- Owns: `web/src/features/tasks/{use-tasks.ts,task-parent.tsx,task-sheet.tsx,tasks-tab.tsx}`,
  `web/src/features/dashboard/selected-context.tsx`, `tasks.json` and `common.json`
  (`moveTaskWarning`), and the web tests.
- Tests: W1–W16.

**S4 — CLI commands and docs**

- Owns: `cli/src/{context.ts,run.ts}`, `cli/src/commands/tasks.ts`, CLI tests, `docs/cli/INSTALL.md`.
- Tests: §10.5, plus the distribution test reporting `0.2.0`.

### Acceptance

- Every row of §10 passes; existing suites pass with only fixture additions.
- The migration SQL matches §4, and no migration has been run outside test databases.
- No user-facing string is hardcoded; only shadcn components are used.
- Error bodies for the new paths carry only `code`.

### Out of scope

- Parent badges or filters in lists.
- A "complete only this task" option.
- A CLI parent-options command.
- A confirmation prompt on `tasks move`.
- Project-delete copy about cross-project subtasks.
- Changing `moveTaskRank`, or the pre-existing `deleteProject` ↔ `moveTaskRank` deadlock (§6.2).
- A general blocking-dependency graph.
- The queued task bc30e576-0787-4ff1-9ba4-f055d6167ab9 (project notes/assets UI), which the
  coordinator owns.

### Escalate instead of deciding

Stop and report to the coordinator for:

- any deviation from D1–D15 or §6;
- a needed change to `itemAccessFilter`;
- any `40P01` or 500 in K1–K12;
- a migration that differs from §4;
- a status writer not listed in §1.
