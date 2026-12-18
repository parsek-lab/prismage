# Asset ownership engineering contract

Companion to `docs/specs/agent-asset-browser-management.md` **revision 7**. That file keeps the approved product decisions (numbered there as decisions 1–15); this file is the single binding engineering contract that closes the revision 6 readiness gate. Where the two differ on mechanics, this file wins.

- Parent: **modifiche ui assets** (`4cc72f84-2b99-4db0-bfdf-622face4c44f`). Specification: **Agent specification: modifiche ui assets** (`773ebf3a-c01b-443b-a4e4-c511cc24d540`).
- Source baseline: committed `main` `acb55d7acc49984b28007139fea61367d13e0ddc` (descendant of `4cfc44e`, CLI `0.15.0`). The asset, task, project, authz and shared asset files cited below are unchanged between `4cfc44e` and `acb55d7` (only the changelog commit differs). The rollout-sequencing correction re-read them against `main` `f14616e5b5f2e026440a127efa94ad19a7e183e8`: `acb55d7..f14616e` changes only `web/src/features/tasks/task-sheet.tsx` and its test, no `server`, `shared`, `cli` or `drizzle` file.
- Markers: **[SOURCE]** statically read fact at the baseline; **[CONTRACT]** binding proposed mechanics for implementers; **[TEST]** proof still to be written by the implementation (not missing design).
- Nothing in this file authorizes a migration, a production query, data disposition, a merge to `main` or a deployment. Section 11 lists the approvals.

## 1. Source facts the contract relies on

| #   | [SOURCE] fact                                                                                                                                                                                                                                                                                            | Location                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| S1  | `assets` has no owner column. `project_assets` has exactly one of `project_id`/`task_id`, unique `(project_id, asset_id)` and `(task_id, asset_id)`; FKs cascade from project, task and asset.                                                                                                           | `server/src/db/schema/assets.ts`                                                                                |
| S2  | Item access: `R(u,P) ∧ (u = createdBy ∨ (¬teamOverride ∧ inherited) ∨ (teamOverride ∧ itemTeams grant))`. For a task-owned link `inherited` is the **task's own** item access (task creator, task override teams or project grant); for a project link it is the project grant at the requested level.   | `server/src/authz/items.ts:27-51`                                                                               |
| S3  | Every asset-link authorization (lists, detail, search, properties, covers, `canItem`, `writableItemIds`) goes through `itemFilter`/`itemAccessFilter` with the `projectAssets` table as columns.                                                                                                         | grep of `'asset_link'` in `server/src`                                                                          |
| S4  | Tasks have no task-level inheritance from parent tasks (`tasks` has `parentId`, not `taskId`), so a task's access never depends on another task.                                                                                                                                                         | `server/src/db/schema/tasks.ts:33`                                                                              |
| S5  | Service identities cannot own teams, so they have no private team: a user-specific grant cannot always be expressed through `item_teams`.                                                                                                                                                                | `drizzle/0039_service_identities.sql:59-60`                                                                     |
| S6  | `assembleAssets`, `assembleLinks` and `assetDetail` are the only builders of `assetSchema`, `projectAssetSchema` and `assetDetailSchema` (tasks reuse `assembleLinks`).                                                                                                                                  | `server/src/services/assets.ts:44-118,237-248`; `services/tasks.ts:675`                                         |
| S7  | Shared response schemas are `z.strictObject`; the web parses `projectAssetSchema`/`projectAssetsSchema`, the CLI parses `assetDetailSchema` in `assets download`. Additive fields break current clients.                                                                                                 | `shared/src/assets.ts`; `web/src/features/assets/*`; `cli/src/commands/assets.ts:213`                           |
| S8  | `apiErrorSchema.error.code` is `z.enum(API_ERROR_CODES)`: a current client turns an unknown code into `INTERNAL_ERROR` (still non-success; CLI exit from status).                                                                                                                                        | `shared/src/auth.ts:145-182`; `cli/src/context.ts:189-199`                                                      |
| S9  | A request opt-in precedent exists: header `X-Prismage-Identity-Kind: 1`, scoped by `AsyncLocalStorage` middleware, sent by web and CLI; DTO builders read it.                                                                                                                                            | `shared/src/auth.ts:10`; `server/src/lib/identity-marker.ts`; `cli/src/context.ts:166`; `web/src/lib/api.ts:24` |
| S10 | The CLI only warns `VERSION_MISMATCH`; it does not refuse to run against another server release.                                                                                                                                                                                                         | `cli/src/run.ts:236-246`                                                                                        |
| S11 | Audit `meta` is a strict object (`ids`, `fields`, `tokenId`, `scope`, `expiresAt`): revision 6's `meta { detached: true }` would be rejected.                                                                                                                                                            | `server/src/lib/audit.ts:13-19`                                                                                 |
| S12 | `topologyTransaction` takes advisory lock `(20261111, 1)` as its first statement and retries `40P01`/`40001` three times (then `409 CONFLICT`); callbacks must be database-only. `moveTask`, `deleteTask`, `deleteProject` and status/parent `updateTask` already use it.                                | `server/src/services/task-topology.ts:107-122`; `tasks.ts:463-465,725,826`; `projects.ts:435`                   |
| S13 | `moveTask` moves the root plus every descendant (any project) not already in the destination, requires write on each moving task and source project (`SUBTASKS_FORBIDDEN`), clears task/note/link overrides and their `item_teams`.                                                                      | `server/src/services/tasks.ts:725-823`                                                                          |
| S14 | `deleteTask` deletes only the task; direct subtasks are detached by `parent_id ON DELETE SET NULL`; archived task → `409 TASK_ARCHIVED`; task-owned links go through `deleteTaskOwnedLinks`, which deletes assets no other link uses and returns blobs for post-commit deletion.                         | `tasks.ts:825-848`; `task-owned-assets.ts:12-60`                                                                |
| S15 | `deleteProject` requires project read plus `isAdmin` (`requireProjectAdmin`), clears all item teams of the project, deletes task-owned links/assets, then the project; tasks cascade, child projects get `parent_id = NULL`, project links cascade.                                                      | `projects.ts:434-456`; `authz/projects.ts:108-115`; `schema/core.ts:27-31`                                      |
| S16 | Ordinary unlink of a project link deletes it and keeps the asset; unlink of a task link deletes the link and possibly the asset/blob.                                                                                                                                                                    | `assets.ts:400-435`                                                                                             |
| S17 | `moveProjectAsset` converts any link (task links included) into a project link of the destination, clears override/item teams and the source cover.                                                                                                                                                      | `assets.ts:360-397`                                                                                             |
| S18 | Pending uploads: `registerPendingUpload` validates project/task and inserts a pending asset with no link; `completeUpload` re-validates the request project/task and inserts the link. The blob pathname is `assets/<asset-uuid>/<sanitizeFilename(name)>`.                                              | `assets.ts:484-579`                                                                                             |
| S19 | `createProjectAsset { kind: 'existing' }` links any readable asset into any writable project (web “link existing”, CLI `assets link`). New task links are only ever created together with a new asset (upload completion or `kind: 'link'`).                                                             | `assets.ts:270-303`; `web/src/features/assets/asset-dialogs.tsx:124`; `cli/src/commands/assets.ts:92`           |
| S20 | Proxy downloads (≤ 4 MiB) set `Content-Disposition` from `asset.name`; larger files redirect to a signed URL of `blobPathname`.                                                                                                                                                                          | `server/src/routes/assets.ts:141-165`                                                                           |
| S21 | Read-scope tokens may call only `GET`/`HEAD` (plus CLI logout).                                                                                                                                                                                                                                          | `server/src/authz/tokens.ts`                                                                                    |
| S22 | `updateProject` cover changes lock the link after the project (`requireCover … for update of project_assets`); `setTeams` deletes `item_teams` with the project row locked.                                                                                                                              | `projects.ts:371-396,459-476`                                                                                   |
| S23 | Existing migrations already ship hand-written PL/pgSQL triggers.                                                                                                                                                                                                                                         | `drizzle/0028_private_teams.sql`, `drizzle/0039_service_identities.sql`                                         |
| S24 | `deleteProject` removes only **task-owned** links and the assets no other link uses (`deleteTaskOwnedLinks` deletes only `unused` candidates of task links), then deletes the project: project links cascade away and the asset rows of those project links survive with zero associations.              | `projects.ts:434-456`; `task-owned-assets.ts:12-60`; `schema/assets.ts:50`                                      |
| S25 | `conflict()` maps only SQLSTATE `23505` to `409 CONFLICT`; `topologyTransaction` retries only `40P01`/`40001`. `deleteProject` and `deleteTask` are not wrapped in `conflict()`, and `unlinkAsset`, `registerPendingUpload` and `completeUpload` use neither wrapper: any other database error is a 500. | `lib/validation.ts:37-46`; `task-topology.ts:34-49`; `assets.ts:400-579`; `projects.ts:435`; `tasks.ts:825`     |
| S26 | No current writer touches an asset row's ownership: `moveTask`/`moveOneTask` update tasks and link overrides only, `moveProjectAsset` and `unlinkAsset` change or delete links only, `createProjectAsset { existing }` adds a link to any writable project.                                              | `tasks.ts:725-810`; `assets.ts:270-435`                                                                         |
| S27 | Asset/link writers are confined to `services/assets.ts`, `services/task-owned-assets.ts`, `services/tasks.ts` and `services/projects.ts` (plus test helpers); no server code deletes `users` rows.                                                                                                       | grep of `projectAssets`, `assets` writes and `delete(users)` in `server/src`, `scripts`, `api`                  |

## 2. Data model

### 2.1 Schema changes [CONTRACT]

**M1 migration (additive, nullable; no behaviour change while no code writes the columns):**

```sql
ALTER TABLE "assets" ADD COLUMN "project_id" uuid;
ALTER TABLE "assets" ADD CONSTRAINT "assets_project_id_projects_id_fk"
  FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT;
CREATE INDEX "assets_project_idx" ON "assets" ("project_id");
ALTER TABLE "project_assets" ADD COLUMN "inherited_creator_id" uuid;
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_inherited_creator_id_users_id_fk"
  FOREIGN KEY ("inherited_creator_id") REFERENCES "users"("id") ON DELETE RESTRICT;
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_inherited_creator_project_only"
  CHECK ("inherited_creator_id" IS NULL OR "task_id" IS NULL);
```

Constraint names follow the Drizzle `<table>_<column>_<ref table>_<ref column>_fk` convention of the existing migrations, so 2.4 can match the owner FK by name.

Drizzle: `assets.projectId` (`uuid('project_id').references(() => projects.id, { onDelete: 'restrict' })`, index `assets_project_idx`); `projectAssets.inheritedCreatorId` (`uuid('inherited_creator_id').references(() => users.id, { onDelete: 'restrict' })`) plus the check.

**M4 migration (enforcement, only after the M3 gate):**

```sql
ALTER TABLE "assets" ADD CONSTRAINT "assets_owner_required"
  CHECK ("project_id" IS NOT NULL) NOT VALID;
ALTER TABLE "assets" VALIDATE CONSTRAINT "assets_owner_required";
CREATE UNIQUE INDEX "project_assets_one_task_per_asset"
  ON "project_assets" ("asset_id") WHERE "task_id" IS NOT NULL;
-- plus the functions and constraint triggers of 2.3
```

`assets.project_id` is nullable only as an M1 compatibility state, not as a permanent one. M2 records an owner for every new pending and ready row at registration (5.5). Rows created before M2 can lack an owner and have no provable provenance: the request project, uploader, filename or pathname are not evidence of ownership. Such rows stay unresolved until an approved disposition (M3, A5). M4 therefore requires a proven owner for **every** row, pending included, and installs the check above: no null-owner fallback survives enforcement (revision 6 M4 gate). `ON DELETE RESTRICT` makes every project deletion handle its assets explicitly (5.9); no cascade can silently delete assets or blobs.

The owner FK is inert only while every `assets.project_id` is null. From the first recorded owner it changes the outcome of the current `deleteProject` (S24: project-linked assets survive the project, so the delete statement raises SQLSTATE `23503`, an unmapped 500 per S25), and current writers that move or add links without touching the owner (S26) create owner/association mismatches. Owner recording (M2) and the replacement of those writers (M5) are therefore one release unit (section 9, R2); M1 alone is the only state in which current writers run against the new columns.

### 2.2 Invariants

| ID  | Invariant                                                                                                                                   | Enforced by (from M4)                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| I1  | Every association's effective project (`coalesce(link.project_id, task.project_id)`) equals `assets.project_id`.                            | Deferred constraint triggers (2.3) on links, assets and tasks; code pre-checks. |
| I2  | At most one task association per asset.                                                                                                     | Partial unique index `project_assets_one_task_per_asset`.                       |
| I3  | At most one project association per (project, asset) — with I1, at most one project link per asset.                                         | Existing unique index.                                                          |
| I4  | Every asset has an owner, pending and ready alike.                                                                                          | `assets_owner_required` check (M4 only).                                        |
| I5  | A ready asset that loses an association keeps at least one (it stays listed in its owning project), unless the asset row itself is deleted. | Deferred delete trigger (2.3); no API removes the last association.             |

Between the R2 cutover and M4 (section 9) there is no database backstop: I1–I5 hold for the rows R2 writes only through its pre-checks under the section 8 serialization, and legacy rows may still violate them until M3. No document review proves this; the R2 tests on the 0040 schema (section 10) are the required evidence.

Dual association (a project link **and** a task link of the same asset, same project) satisfies I1–I5. New writes never create it (5.4); legacy instances are allowed, listed in preflight, and make detach/lifecycle operations on that asset fail closed (`ASSET_ASSOCIATION_CONFLICT`) until a separately approved disposition.

### 2.3 Integrity triggers (M4) [CONTRACT]

```sql
CREATE FUNCTION "asset_owner_check"(target uuid) RETURNS void AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "project_assets" pa
    JOIN "assets" a ON a."id" = pa."asset_id"
    LEFT JOIN "tasks" t ON t."id" = pa."task_id"
    WHERE pa."asset_id" = target
      AND coalesce(pa."project_id", t."project_id") IS DISTINCT FROM a."project_id"
  ) THEN
    RAISE EXCEPTION 'asset owner mismatch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'asset_owner_consistency';
  END IF;
END $$ LANGUAGE plpgsql;

CREATE FUNCTION "project_assets_integrity"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM "assets" WHERE "id" = OLD."asset_id" AND "status" = 'ready')
       AND NOT EXISTS (SELECT 1 FROM "project_assets" WHERE "asset_id" = OLD."asset_id") THEN
      RAISE EXCEPTION 'asset association required'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'asset_association_required';
    END IF;
  ELSE
    PERFORM "asset_owner_check"(NEW."asset_id");
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE FUNCTION "assets_owner_integrity"() RETURNS trigger AS $$
BEGIN
  IF NEW."project_id" IS DISTINCT FROM OLD."project_id" THEN
    PERFORM "asset_owner_check"(NEW."id");
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE FUNCTION "tasks_asset_owner_integrity"() RETURNS trigger AS $$
BEGIN
  IF NEW."project_id" IS DISTINCT FROM OLD."project_id" THEN
    PERFORM "asset_owner_check"(pa."asset_id") FROM "project_assets" pa WHERE pa."task_id" = NEW."id";
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "project_assets_integrity" AFTER INSERT OR UPDATE OR DELETE ON "project_assets"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "project_assets_integrity"();
CREATE CONSTRAINT TRIGGER "assets_owner_integrity" AFTER UPDATE ON "assets"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "assets_owner_integrity"();
CREATE CONSTRAINT TRIGGER "tasks_asset_owner_integrity" AFTER UPDATE ON "tasks"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "tasks_asset_owner_integrity"();
```

- Deferred because confirmed task moves and project-deletion transfers change task, asset and link rows in one transaction with temporary mismatches; the final state is checked at `COMMIT`.
- Triggers are a backstop, not the race protection: serialization comes from section 8. A violation is a bug or an unserialized writer, never an expected outcome.
- A link deleted by the asset's own deletion (FK cascade) passes I5 because the asset row is gone at commit.
- [TEST] each trigger rejects the mismatch it covers (link insert/update, asset owner update, task project update including a descendant, last-association delete) and accepts the deferred final-consistent sequences of 5.8/5.9; violations surface at commit.

### 2.4 Database error mapping [CONTRACT]

Extend `conflict()` in `server/src/lib/validation.ts`: besides `23505`, map `23514` whose `constraint_name` is `asset_owner_consistency`, `asset_association_required` or `assets_owner_required`, and `23503` whose `constraint_name` is `assets_project_id_projects_id_fk` (a project delete still referenced by an owned asset), to `409 CONFLICT`. Other `23503` constraints keep today's behaviour. Every asset-ownership writer of section 8, including `deleteProject` and `deleteTask` (not wrapped today, S25), wraps its `topologyTransaction` call in `conflict()` (errors from a deferred check are thrown by the transaction commit and are not retryable). The mapping ships in R2 with the writers that can raise it; the user-facing project-deletion refusals are the explicit pre-checks of 5.9, so a mapped `23503` means an unserialized writer or a bug, never an expected path. Specific error codes come only from explicit pre-checks inside the transaction; a backstop hit stays generic. [TEST] the driver exposes `constraint_name` on deferred violations and on the owner FK violation (postgres.js `PostgresError.constraint_name`; not verified at runtime here); an owned fixture asset inserted by direct SQL outside section 8 makes the project delete raise `23503`, mapped to `409 CONFLICT` with no committed writes and no blob deletion.

## 3. Effective access and permission-preserving transformations

### 3.1 Notation [SOURCE]

For a user `u`, action `a ∈ {read, write}`, owning project `P`: `R` = project read grant, `PG_a` = project grant at level `a`, `G_X,a` = `item_teams` grant of item `X` at level `a` (team membership evaluated live).

- Task `T`: `E_T = R ∧ (u = T.createdBy ∨ (¬T.ov ∧ PG_a) ∨ (T.ov ∧ G_T,a))`.
- Task-owned link `L`: `E_L = R ∧ (u = L.createdBy ∨ (¬L.ov ∧ E_T) ∨ (L.ov ∧ G_L,a))`.
- Project link `L`: `E_L = R ∧ (u = L.createdBy ∨ (¬L.ov ∧ PG_a) ∨ (L.ov ∧ G_L,a))`.

Converting a task link into a project link by only nulling `task_id` loses `u = T.createdBy` and, when `T.ov`, replaces `G_T` by `PG` (possible widening or narrowing). Copying team rows alone cannot express a creator exception for service identities (S5).

### 3.2 Authorization change [CONTRACT]

Add optional `inheritedCreatorId` to `ItemColumns` (`server/src/authz/items.ts`) and pass it only for `projectAssets` (via `ITEM_TABLES` and every `itemFilter(…, 'asset_link', projectAssets)` caller, which already pass the table object). `itemAccessFilter` becomes:

```text
R ∧ (u = createdBy ∨ u = inheritedCreatorId ∨ (¬ov ∧ inherited) ∨ (ov ∧ overrideGrant))
```

`inheritedCreatorId` is null except on detached links (check `project_assets_inherited_creator_project_only`). Because S3 routes every link check through this filter, no other query changes. `inheritedCreatorId` is not exposed in DTOs (like `createdBy`, it is a creator-class exception, not an editable grant) and is never cleared by tag/team edits.

### 3.3 Detach transformation (Remove from task, task deletion “Leave”) [CONTRACT]

Executed in place on the same link row (identity, `tags`, `createdBy`, `createdAt` and the asset are unchanged); `task_id := NULL`, `project_id := T.project_id` (= owner):

| Source state    | Writes                                                                                                                                           | Resulting access                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `L.ov`          | none besides the owner columns; `inherited_creator_id` stays null; existing `item_teams` rows (same resource id) stay.                           | `R ∧ (L.c ∨ G_L)` — identical.                              |
| `¬L.ov ∧ ¬T.ov` | `inherited_creator_id := T.createdBy`.                                                                                                           | `R ∧ (L.c ∨ T.c ∨ PG_a)` — identical (same project).        |
| `¬L.ov ∧ T.ov`  | `team_override := true`; copy every `item_teams(task, T.id)` row as `(asset_link, L.id, team_id, level)`; `inherited_creator_id := T.createdBy`. | `R ∧ (L.c ∨ T.c ∨ G_T)` — identical; memberships stay live. |

Policy: detach preserves the **exact effective access at the moment of detach and its live dependencies on project grants, team memberships and user status**. Later changes to the former task's own override no longer affect the asset, because it is no longer associated with that task (the task may be deleted). Copied rows are valid project teams (`replaceItemTeams` validated them for `T` in the same project), so they are inserted directly, not re-validated, and later `setTeams` pruning applies to them like any item. [TEST] for each row of the table, a matrix of users (link creator, task creator including a service identity, override-team member read/write, project reader/writer, outsider, disabled user) gets identical `canItem` read/write results before and after detach, and after a later change to the former task's teams.

### 3.4 “Inherit destination permissions” transformation [CONTRACT]

Used by confirmed task moves (links stay task-owned), project-deletion transfers and ordinary asset moves: `team_override := false`, delete the link's `item_teams`, `inherited_creator_id := NULL`. The universal `createdBy` exception remains (S2; source behaviour of `moveTask`/`moveProjectAsset`). For task moves the task itself is also reset by existing `moveOneTask`, so a task-owned link inherits `E_T` of the destination.

## 4. Asset-wide predicates [CONTRACT]

New file `server/src/authz/asset-ownership.ts` (re-exported from `authz/index.ts`). All predicates read hidden rows server-side and return only booleans.

- **Read** (unchanged): `readableAssetsFilter` — uploader or any readable link, ready, active actor.
- **Asset-wide write** `W(u, A)`: `active(u) ∧ A.status = 'ready' ∧ ∃ link(A) ∧ ∀ link L of A: itemAccessFilter(u, 'asset_link', L, 'write')`. SQL over an alias of `project_assets` (`alias(projectAssets, 'l')`), `exists … and not exists (… and not <write filter>)`. Rationale: the display name is shared by every association, so write must hold on all of them, hidden ones included; uploader/admin status and project write alone grant nothing. A zero-association legacy ready asset is not renamable.
- **Archived association** `ARCH(A)`: `∃ link L of A with L.task_id → tasks.status = 'archived'`.
- **Task-linked** `TL(A)`: `∃ link L of A with L.task_id IS NOT NULL`.
- **Other association** `OTHER(A, L)`: `∃ link of A with id ≠ L.id`.
- Batch helpers for lists: `renamableAssetIds(actor, assetIds, db)`, `taskLinkedAssetIds(assetIds, db)`, `otherAssociationAssetIds(linkIds, db)`.

Capabilities (opt-in DTO fields, section 7):

| Field                    | Definition                                                                                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `asset.canRename`        | `W(u, A) ∧ ¬ARCH(A)`                                                                                                                                           |
| `projectAsset.canDetach` | `L.task_id ≠ null ∧ read(L) ∧ write(T) ∧ T not archived` (identical to the current `canRemove` formula for task links). It does not predict hidden collisions. |
| `projectAsset.canMove`   | `L.task_id = null ∧ write(L) ∧ write(project of L) ∧ ¬TL(A) ∧ ¬OTHER(A, L)`. Destination rights are checked at execution.                                      |

Legacy fields: `canUnlink` keeps its source meaning (link write; it gates tag editing). `canRemove` becomes `false` for project links from M5, i.e. R2 (unlink retired) and keeps its formula for task links (now meaning detach). Old cached web bundles therefore stop showing “Remove from project” without any change on their side.

## 5. Operations

Common rules: mutations need write scope (S21) or cookie/CSRF; no admin content bypass; request validation (`400 VALIDATION_ERROR`) precedes every lookup, as today. Error precedence lists are ordered: the first failing check wins. Hidden ids, titles, counts and ACL never appear in errors.

Before M4, these operations run on rows with a null owner as well (they ship in R2, before M3; section 9). Wherever this section says “owner”, a null-owner asset follows the transitional owner rule of section 9 (the M2 rule): agreeing associations → treated as owned by that project and written in the same transaction; disagreeing associations → fail closed before any write; no association → in no inventory and untouched.

### 5.1 Rename — `PATCH /api/assets/:id` [CONTRACT]

- Body `assetRenameSchema = z.strictObject({ name: assetNameSchema })` (trimmed 1..255; duplicates allowed). Response `200` asset detail (V1/V2 per section 7).
- Precedence: `400` → `404 NOT_FOUND` (not readable or not ready) → `403 FORBIDDEN` (`¬W`) → `409 TASK_ARCHIVED` (`ARCH`, generic as in `deleteAsset`) → `200`.
- Mechanics (`renameAsset` in `services/assets.ts`, `topologyTransaction` + `conflict`): lock asset row `FOR UPDATE`, re-evaluate read/`W`/`ARCH` after the lock, `UPDATE assets SET name`, audit `asset.update`, `resourceType 'asset'`, `meta { fields: ['name'] }`. Nothing else changes (pathname, bytes, type, size, owner, links).
- CLI `assets rename <asset-id> --name <name>`.

### 5.2 Detach (Remove from task) — existing `DELETE /api/project-assets/:id` [CONTRACT]

No new endpoint: the existing link-removal route changes semantics from M5 (released in R2, section 9).

- Task link → detach, `204`. Project link → `409 ASSET_UNLINK_RETIRED` (also for legacy clients, mapped per 7.3), no writes.
- Precedence (task link): `404` (link not readable) → `403` (no task write) → `409 TASK_ARCHIVED` → `409 ASSET_ASSOCIATION_CONFLICT` (asset has any other association: legacy dual or multi-task) → `204`. Project link: `404` → `409 ASSET_UNLINK_RETIRED`.
- Mechanics (`detachAssetLink` replaces `unlinkAsset`; `topologyTransaction` + `conflict`): lock project row of `T`, task `T` (`FOR SHARE` via `lockTaskStatus`), asset, link, in that order; re-check; apply 3.3; clear nothing else; audit `asset.unlink`, `resourceType 'asset_link'`, `resourceId` link, `meta { ids: [taskId, projectId] }` (distinguishable from historical `meta {}`; S11). No blob operation. Repeating the request after success finds a project link → `409 ASSET_UNLINK_RETIRED` (never reported as success by clients).
- CLI `assets detach <link-id>` (non-destructive, no `--yes`); `assets unlink` stays as a deprecated alias issuing the same request and accepting `--yes` as a no-op.

### 5.3 Ordinary asset move — existing `POST /api/project-assets/:id/move` [CONTRACT]

- Body unchanged `{ projectId }`; response `200` project asset.
- Precedence: `404` (link) → `403` (link write) → `requireMove` (`404`/`403` per project, `400 INVALID_REFERENCE` same project) → `409 ASSET_TASK_LINKED` (clicked link is a task link, or `TL(A)` including hidden links) → `409 ASSET_ASSOCIATION_CONFLICT` (`OTHER(A, L)`) → `409 ASSET_PROJECT_CONFLICT` (owner ≠ source) → `200`.
- Mechanics (`topologyTransaction` + `conflict`): lock source and destination projects (id order), asset, link; re-check; `UPDATE assets SET project_id = dest`; link `project_id = dest` plus 3.4; clear source cover (source behaviour); audit `asset.move` with `meta { ids: [source, dest] }` (source behaviour). No lifecycle flag can bypass the task-link rule.

### 5.4 Association creation — existing `POST /api/projects/:id/assets` [CONTRACT]

- `kind: 'link'` (new link asset, optional `taskId`): new asset gets `project_id = :id`; unchanged otherwise.
- `kind: 'existing'`: allowed only when `A.project_id = :id` **and** `A` has no association; otherwise `409 ASSET_PROJECT_CONFLICT` (other or unknown owner) or `409 ASSET_ASSOCIATION_CONFLICT` (already associated). Precedence: `404`/`403` project → `404` asset read → owner → association. This retires cross-project linking (implied by single ownership); the endpoint and CLI `assets link` remain for re-associating a zero-association asset of the same project.

### 5.5 Uploads and covers [CONTRACT]

- `registerPendingUpload`: insert with `project_id = input.projectId`; the idempotent re-read also compares `project_id` (mismatch → `409 CONFLICT`, as for the other fields).
- `completeUpload`: the owner recorded at registration is authoritative and is never re-derived. If `row.project_id` is null (row created before M2, no provable owner) completion **fails closed** with `409 CONFLICT`, locks nothing else and writes nothing: the validated request project is never adopted as ownership evidence, and the row waits for an approved disposition (M3, A5). If an owner is recorded and differs from the request project, or from the task's current project when `taskId` is given → `409 ASSET_PROJECT_CONFLICT`. An owned pending upload whose task moved or was deleted meanwhile fails closed (`409` or the existing `validateTask` error); its private blob stays an orphan as today (existing “no cleanup job” shortcut). A legacy ownerless row stores no original task or project association, so no task move or deletion can be claimed to make it uncompletable; only the held completion refusal above applies.
- `useLinkAsCover`: the new file asset gets `project_id = projectId`.

### 5.6 Global asset delete — existing `DELETE /api/assets/:id` [CONTRACT]

Authority unchanged (asset read + uploader/admin, archived protection, blob after commit). Moves into `topologyTransaction` + `conflict` with lock order of section 8.

### 5.7 Task deletion with assets [CONTRACT]

- Preview `GET /api/tasks/:id/deletion-preview` → `200 { fingerprint, assets: LifecycleAsset[] }`; read scope allowed; same authority checks as the confirmation.
- Confirmation: existing `DELETE /api/tasks/:id` with an **optional** JSON body `taskDeleteSchema = z.strictObject({ assets: z.enum(['delete', 'leave']), fingerprint: lifecycleFingerprintSchema })`. No body = legacy request.
- Inventory: links with `task_id = :id` only (S14: subtasks survive, their assets untouched). Pending uploads are not listed and are neither completed nor deleted here: an owned pending row targeting the task fails closed at completion (5.5), while a legacy ownerless row has no provable task association, so this operation cannot adjudicate it (A5).
- Precedence: `400` → `404` → `403` (task write) → `409 TASK_ARCHIVED` → `403 FORBIDDEN` (some inventory asset not readable by the actor) → `409 ASSET_ASSOCIATION_CONFLICT` (an inventory asset has another association) → `409 ASSETS_CONFIRMATION_REQUIRED` (inventory non-empty and no body) → `409 LIFECYCLE_STALE` (fingerprint differs) → `204`. A body on an empty inventory is accepted only with the empty-inventory fingerprint.
- `leave`: apply 5.2 mechanics to every inventory link, acquired in the section 8 order (projects → tasks → assets → links), then the existing task deletion. `delete`: delete every inventory asset (links, `item_teams`, asset rows), then the task; blobs after commit. Authority for `delete` is the source authority of task deletion (task write), unchanged; the readability and no-other-association rules make the destructive set explicit.
- Audit: per asset as in 5.2 (`leave`) or `asset.delete` (`delete`), then existing task audit.

### 5.8 Task move with assets [CONTRACT]

- Preview `GET /api/tasks/:id/move-preview?projectId=<id>` (`taskMovePreviewQuerySchema = z.strictObject({ projectId: idSchema })`) → `200 { fingerprint, assets: LifecycleAsset[] }`.
- Confirmation: existing `POST /api/tasks/:id/move` with `taskMoveSchema = moveItemSchema.extend({ fingerprint: lifecycleFingerprintSchema.optional() })`.
- Inventory scope: exactly the `moving` set of S13 (root plus descendants in any project not already in the destination) and every link whose `task_id` is in it. Descendants already in the destination and their assets are untouched (source behaviour).
- Precedence: `400` → existing `moveTask` checks (`404`, `403`, `409 TASK_ARCHIVED`, `requireMove`, `403 SUBTASKS_FORBIDDEN`) → `403 FORBIDDEN` (inventory asset unreadable) → `409 ASSET_ASSOCIATION_CONFLICT` (inventory asset has an association outside the moving set) → `409 ASSETS_CONFIRMATION_REQUIRED` (non-empty inventory, no fingerprint) → `409 LIFECYCLE_STALE` → `200` task.
- Mechanics: inside the existing transaction, lock in the section 8 order — projects (source and destination, id order) → moving tasks (id order) → inventory assets (id order) → their links (id order) — then re-read the inventory, run the existing `moveOneTask` per moving task (it already applies 3.4 to links) and `UPDATE assets SET project_id = dest WHERE id IN inventory`. Enumerating the moving set and its links is a read that decides which ids to lock, not a lock: every id set used by a decision is re-read after the row locks, so an association created in between cannot escape the inventory. Task links are retained. Audit `asset.move` per asset, `resourceType 'asset'`, `meta { ids: [sourceProject, dest] }`.
- An empty inventory needs no fingerprint: current clients keep working for asset-free tasks.

### 5.9 Project deletion with assets [CONTRACT]

- Preview `GET /api/projects/:id/deletion-preview` → `200 { fingerprint, freeAssets: LifecycleAsset[], taskLinkedAssets: LifecycleAsset[] }`.
- Confirmation: existing `DELETE /api/projects/:id` with an optional body:

```ts
projectDeleteSchema = z.discriminatedUnion('assets', [
  z.strictObject({ assets: z.literal('delete'), fingerprint: lifecycleFingerprintSchema }),
  z.strictObject({
    assets: z.literal('reassign'),
    fingerprint: lifecycleFingerprintSchema,
    projectId: idSchema,
    transferAssetIds: z.array(idSchema).max(10_000), // unique, enforced with a refine
  }),
]);
```

- Inventory: ready assets with `project_id = :id` (post-M4 equal to links of the project and of its tasks). Before M4 it also contains every null-owner ready asset whose associations all have `:id` as effective project (transitional owner rule, section 9); any asset associated with `:id` or its tasks that is not in the inventory (a null-owner asset also associated with another project, or an owner/association mismatch) refuses the whole operation at the `ASSET_ASSOCIATION_CONFLICT` position below, whatever the choice, so no link is left to the cascade and no asset is orphaned. Group: task-linked if the asset has a task link, else free. Child projects keep their own assets (S15). Pending assets owned by the project are **not** in the inventory, so a ready-only confirmation can never authorize touching them. **A4 approved:** if the project owns any pending/incomplete upload, refuse the whole deletion with existing `409 CONFLICT`, before any mutation. Do not delete or complete pending rows or their blobs; the uploads must be resolved first. Check under the section 8 serialization in both preview and confirmation, even for a body-less legacy call and even when the ready inventory is empty. A pending upload registered after preview also blocks confirmation. The guard covers pending rows whose owner was recorded at registration (R2 onwards); a legacy null-owner pending row is not attributable to any project (5.5), is not referenced by the FK, does not block, and is neither deleted nor completed (M3, A5). The owner FK is a backstop, not the user-facing guard. Approval: maintainer note `3cdaf593-cdb1-4fc5-a1bc-ceb60e37011d`.
- Precedence: `400` → `404` (project not visible) → `403` (not admin, source rule) → `409 CONFLICT` (any pending upload owned by the project, approved A4; no hidden metadata in the error) → reassign only: destination `requireProject(dest, 'write')` (`404`/`403`), `400 INVALID_REFERENCE` if `dest = :id` → `403 FORBIDDEN` (inventory asset unreadable) → `409 ASSET_ASSOCIATION_CONFLICT` (a transferred asset has two associations) → `409 ASSETS_CONFIRMATION_REQUIRED` (non-empty inventory, no body) → `409 LIFECYCLE_STALE` (fingerprint differs or `transferAssetIds ⊄ inventory`) → `204`.
- Mechanics (existing `topologyTransaction`): lock source and destination projects (id order), tasks of the source (id order), inventory assets, their links. Transfer each selected asset: `assets.project_id = dest`; its link becomes `project_id = dest, task_id = NULL` plus 3.4 (task links detach then transfer in one update). Delete only unselected **inventory** assets (links, `item_teams`, rows); pending rows are never deleted by this operation; their presence aborts the whole operation under approved A4 before any transfer or deletion. Then the existing `deleteProjectItemTeams`, project delete and audit. Blobs of deleted ready assets are removed after commit only. Audit `asset.move` per transferred asset, `asset.delete` per deleted ready asset.
- `assets: 'delete'` = reassign with no transfer and no destination.
- The web default selection (free checked, task-linked unchecked) is a client concern; the server only trusts the explicit `transferAssetIds`.

### 5.10 Downloads [CONTRACT]

- `shared/src/assets.ts`: `storedFilename(blobPathname: string): string` returns the segment after the last `/` and throws when it is empty.
- Proxy (≤ 4 MiB): `contentDisposition(storedFilename(asset.blobPathname), asset.contentType)`. Invalid metadata keeps the existing `throw new Error(...)` path (500), never a display-name fallback. Signed redirects (> 4 MiB) are unchanged: they already serve the stored pathname. [TEST] identical filename below and above 4 MiB after a rename, Unicode and sanitized names.
- Web details dialog shows **Filename** = `storedFilename(asset.blobPathname)` for `kind: 'file'` only; no new DTO field.

### 5.11 Owning-project listing [CONTRACT]

No query change. [SOURCE] `listProjectAssets` already lists project links plus links of the project's tasks under item ACL. With project unlink retired (5.2), lifecycle flows handling every asset (5.7–5.9) and I5, every ready owned asset keeps an association in its owner and stays listed, filtered by the asset ACL. Legacy zero-association ready rows stay unlisted until disposition (M3).

## 6. Inventories and staleness binding [CONTRACT]

- `LifecycleAsset = z.strictObject({ id: idSchema, name: z.string(), kind: z.enum(ASSET_KINDS) })`, sorted by `name`, then `id`. Full names, no truncation, no paging: previews are uncapped (unlike the 200-row list).
- `lifecycleFingerprintSchema = z.string().regex(/^v1:[0-9a-f]{64}$/)`.
- `fingerprint = 'v1:' + sha256(JSON.stringify(parts))` computed in `server/src/services/asset-lifecycle.ts`; arrays sorted by their first element:
  - task deletion: `['task-delete', taskId, [[linkId, assetId], …]]`;
  - task move: `['task-move', taskId, destinationId, [movingTaskId, …], [[linkId, assetId, taskId], …]]`;
  - project deletion: `['project-delete', projectId, [[assetId, [[linkId, taskId | null], …]], …]]`.
- Pending rows are excluded from the task-deletion and task-move parts (no provable association, 5.7) and from the project-deletion inventory. A4 blocks project deletion whenever pending uploads exist, independently of the ready-inventory fingerprint; no pending row is silently discarded. [TEST] pending-after-preview: registering a pending upload after preview makes confirmation fail with `409 CONFLICT`; project, all ready assets, pending row and blob remain unchanged. Test empty/non-empty ready inventories, legacy no-body calls and both deletion choices.
- The confirmation recomputes the parts under the locks of section 8 and compares; any added, removed or re-associated asset, changed moving subtree or different destination yields `409 LIFECYCLE_STALE` with no writes. Display names are excluded (a rename does not change the outcome). The fingerprint is not a secret or authorization token: the server always recomputes authority.
- Hidden objects are never omitted: an unreadable inventory asset blocks the operation with generic `403 FORBIDDEN` in both preview and confirmation (approved A3; maintainer note `e686b95e-9781-4f02-aa47-fabca09a048b`), before any mutation and without disclosing hidden names, IDs, counts or details.

## 7. Compatibility contract

### 7.1 Opt-in header [CONTRACT]

- `shared/src/assets.ts`: `ASSET_CONTRACT_HEADER = 'X-Prismage-Asset-Contract'`, value `'1'`.
- `server/src/lib/asset-contract.ts`: middleware and `wantsAssetContract()` copied from the S9 pattern; registered next to `identityMarker` in `server/src/app.ts`.
- New web (`web/src/lib/api.ts`) and new CLI (`cli/src/context.ts`) always send it. Cached old web bundles and installed old CLIs do not.

### 7.2 DTOs [CONTRACT]

- Shared: `assetV2Schema = assetSchema.extend({ canRename: z.boolean().optional() })`; `projectAssetV2Schema = projectAssetSchema.extend({ asset: assetV2Schema, canDetach: z.boolean().optional(), canMove: z.boolean().optional() })`; matching `assetsV2Schema`, `assetDetailV2Schema`, `projectAssetsV2Schema`. New fields are optional so a new client against an older server treats absence as `false`.
- Server builders (S6) always compute the fields, emit them only when `wantsAssetContract()`, and parse with the V1 strict schema otherwise (the extra keys are omitted before parsing). Old clients receive byte-compatible shapes.
- New clients parse V2 everywhere they parse V1 today; lifecycle preview schemas are new and only used by new clients.

### 7.3 Error codes [CONTRACT]

Add to `API_ERROR_CODES`: `ASSET_TASK_LINKED`, `ASSET_PROJECT_CONFLICT`, `ASSET_ASSOCIATION_CONFLICT`, `ASSET_UNLINK_RETIRED`, `ASSETS_CONFIRMATION_REQUIRED`, `LIFECYCLE_STALE` (all `409`). In `errorResponse` (`server/src/lib/errors.ts`), when `!wantsAssetContract()` and the code is one of these, send `CONFLICT` with the same status (S8: old clients would otherwise show `INTERNAL_ERROR`). [TEST] the opt-in store is still active inside the error handler for a thrown `ApiError`.

### 7.4 Legacy requests (no header, or old payloads) [CONTRACT]

| Request                                                    | From R2                                                                                                                                                                            |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DELETE /api/project-assets/:id` on a task link            | Non-destructive detach (5.2) — strictly less destructive than the old behaviour.                                                                                                   |
| `DELETE /api/project-assets/:id` on a project link         | `409 CONFLICT`, no writes.                                                                                                                                                         |
| `POST /api/project-assets/:id/move` on task-linked         | `409 CONFLICT`, no writes.                                                                                                                                                         |
| `POST /api/projects/:id/assets { existing }` cross-project | `409 CONFLICT`, no writes.                                                                                                                                                         |
| `DELETE /api/tasks/:id` without body                       | Unchanged when the inventory is empty; else `409 CONFLICT`, no writes.                                                                                                             |
| `POST /api/tasks/:id/move { projectId }`                   | Unchanged when the inventory is empty; else `409 CONFLICT`, no writes.                                                                                                             |
| `DELETE /api/projects/:id` without body                    | Unchanged when no ready asset is owned; else `409 CONFLICT`, no writes. A project owning pending assets gets `409 CONFLICT`, no writes, under approved A4 (5.9) whatever the body. |

No legacy call can select a destructive branch or an unconfirmed transfer. Optional DELETE bodies use a new helper `optionalBody(c, schema)` in `server/src/lib/validation.ts` (empty body → `undefined`, otherwise strict parse).

### 7.5 CLI parity [CONTRACT]

| Command                                                                                                | Request flow                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assets rename <asset-id> --name <name>`                                                               | `PATCH /assets/:id`.                                                                                                                                                                                                                                                                                                                               |
| `assets detach <link-id>` (`assets unlink` deprecated alias)                                           | `DELETE /project-assets/:id`.                                                                                                                                                                                                                                                                                                                      |
| `assets move <link-id> --project <id>`                                                                 | Unchanged request; new error messages.                                                                                                                                                                                                                                                                                                             |
| `tasks delete <task-id> [--assets delete\|leave] [--yes]`                                              | Preview; empty → existing confirmation and DELETE. Non-empty without `--assets` → usage error listing every asset name. With `--assets`: print inventory and effect, confirm (unless `--yes`), DELETE with body.                                                                                                                                   |
| `tasks move <task-id> --project <id> [--yes]`                                                          | Preview; non-empty → print “Move task and assets to <project>? Assets will inherit its permissions.” plus every full name, confirm (unless `--yes`; non-TTY without `--yes` fails as `Client.confirm` does), send fingerprint.                                                                                                                     |
| `projects delete <id> [--assets delete\|reassign --project <dest> [--transfer <asset-id>...]] [--yes]` | Preview; non-empty without `--assets` → usage error with both groups. `reassign` defaults mirror the web (all free transfer, task-linked delete); `--transfer` replaces the selection explicitly. Print destination, both groups, transfer/delete counts and the warning that unselected task-linked assets are deleted; confirm (unless `--yes`). |

Plus: `messages` entries for the six codes; `--json` output unchanged in shape for existing commands (lifecycle JSON returns the confirmation response, previews are internal); help, completion, guide (`cli/guide/`), `docs/cli/`, `skills/prismage-cli/` updated; `api-coverage`/`api-alignment` tests list the new routes; version bump per `AGENTS.md` in the same change that alters distributed CLI bytes: `cli/package.json`, `package-lock.json` (`packages.cli.version`) and `shared/src/cli.ts` `CLI_VERSION` identical, with an appropriate semantic increment chosen at integration time (no fixed number is set here and no stale release number is reused), help/completion/guide/`docs/cli/`/`skills/prismage-cli/` updated, and the web update notice re-armed on a version-scoped dismissal key with a regression test against the immediately previous released version.

## 8. Concurrency protocol [CONTRACT]

**Participation.** Every writer of `assets.project_id`, of `project_assets` rows (insert, delete, `project_id`/`task_id` changes), of task existence/`project_id`, and every operation that evaluates `W`, `ARCH`, `TL` or `OTHER` for a decision runs inside `topologyTransaction` (wrapped in `conflict()`), with the advisory lock as first statement:

| Writer                                                                                      | Today             | Contract                                                                          |
| ------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------- |
| `registerPendingUpload`, `completeUpload`, `createProjectAsset`, `useLinkAsCover` (DB part) | plain transaction | topology                                                                          |
| `moveProjectAsset`, detach (`unlinkAsset`), `deleteAsset`, `renameAsset` (new)              | plain transaction | topology                                                                          |
| `moveTask`, `deleteTask`, `deleteProject`, status/parent `updateTask`                       | topology          | topology; `deleteTask`/`deleteProject` newly wrapped in `conflict()` (S25, 2.4)   |
| `updateProject` when `coverLinkId` is present                                               | plain transaction | topology (S22)                                                                    |
| `updateProjectAsset` (tags/teams only), `setTeams`, team/membership writers, `createTask`   | plain             | unchanged: they change no ownership/association and keep the relative order below |

**Lock order** inside a participating transaction, each class in ascending id: advisory lock → `projects` → `tasks` → `assets` → `project_assets` → `item_teams` writes → `projects` cover update. This is the single acquisition protocol for every operation of section 5, including `moveOneTask`, which runs inside the caller's transaction and whose implicit row locks fall on `tasks`/`project_assets` rows already inside their class, so they cannot invert the order. Locking the project rows first matches `setTeams`/`deleteProjectItemTeams` (project row, then `item_teams`), so a cover clear after `item_teams` writes cannot invert against a non-participating project writer. Non-participating `updateProjectAsset` keeps task (`FOR SHARE`) → link, consistent with this order.

**Enumeration is not locking.** Reading the moving set, a project's assets or an asset's links to decide which rows to lock is an ordinary read; only the row locks above make a decision stable, so every enumeration behind a decision is re-read after those locks. The task-move, deletion and project-deletion operations of section 5 each acquire the same `projects` → `tasks` → `assets` → `project_assets` order whether or not they also enumerate links.

**Coverage.** The rows above are every asset/link writer of S27 and every caller of `deleteTaskOwnedLinks`. All of them are replaced or re-wrapped in the same release unit (R2, section 9); none keeps its current ownership-blind code once an owner is recorded.

**Re-reads.** All authority, inventory, archive and association checks are evaluated after the locks they depend on. Membership/ACL changes are not serialized by this lock (same read-committed semantics as every existing item write).

**Side effects.** Blob `put` stays before the transaction (`useLinkAsCover`, with its existing cleanup on failure); blob deletes after commit only; retries (≤ 3) cannot duplicate audit rows or storage effects because both are inside or after the single committed attempt.

**Throughput.** Uploads and asset writes are serialized globally for the duration of short transactions. Accepted for the current scale; no scalability claim.

**No proof yet.** This protocol is a proposal: no concurrency, deadlock or serialization test has been executed for it (section 12). The barrier tests below are the required proof for the implementation, not evidence of safety.

[TEST] with separate connections, the topology lock held from the test (`TOPOLOGY_LOCK_KEYS`) and barriers: completion vs task move/delete and project deletion, detach vs move/delete, ordinary move vs a concurrent task upload, rename vs archive, cover update vs move, preview-then-new-upload vs confirmation (`LIFECYCLE_STALE`), and assertions on committed rows, not mocks.

## 9. Rollout and production gates [CONTRACT]

Merging to `main` triggers the terotero update, whose database is production (local operations instructions). Therefore **merge = production rollout step**, and each step needs its own maintainer approval of the migration and of any data disposition.

**Development candidates versus release units.** Phases P1–P6 (section 10) are development and test boundaries: each is coded in an isolated worktree and tested on disposable databases only. They are **not** release units and none is mergeable on its own. The executable production release units are R1, R2 and R4 below (plus the optional tooling merge R3); each is one merge to `main`, i.e. one production step with its own A6 approval. Coding, testing or a successful review of a candidate never authorizes its release.

**Publication parity gate.** Merging to `main` rebuilds the CLI tarball through the normal `npm run build -w web` prebuild (`cli/build.mjs`, which aborts on a version mismatch) and re-serves the CLI download and update notice. Any release unit that changes something the distributed CLI bundles or parses — `shared/src` runtime contracts (`auth.ts` error enum, `assets.ts`, `cli.ts`), API shapes the CLI reads, command/flag/help/guide/docs/skill content — is publishable only together with the full §7.5 bundle in the same change: identical versions in `cli/package.json`, `package-lock.json` and `shared/src/cli.ts`, a version-scoped notice with the previous-version regression, updated help/completion/guide/docs/skill, and a rebuilt tarball verified by comparing a baseline build against the candidate build (byte identity is never assumed). No release unit may publish changed CLI bytes under an existing version, and none may expose a new API capability without the matching CLI or an explicitly approved exception. A release unit claimed to change no CLI content must show it by that same baseline-versus-candidate comparison; a difference makes it carry the bundle.

**Why owner recording and lifecycle replacement are one release.** [SOURCE S15, S24–S27] Every current asset/link writer is ownership-blind. As soon as one `assets.project_id` is recorded:

| Current (pre-R2) writer                                                  | Owners recorded, before M4                                                                                                           | After M4                                                                                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `deleteProject`                                                          | Any surviving owned project-linked asset or owned pending row → `23503` on the project delete, unmapped 500; transaction rolls back. | Same 500 if an owned asset survives task-owned cleanup; task-only unused assets can instead be deleted by the legacy path. |
| `unlinkAsset` on a project link                                          | Deletes the link; an owned ready asset can be left with zero associations (unlisted, then blocks its project's deletion by the FK).  | Last association → deferred `23514` at commit, unmapped 500.                                                               |
| `unlinkAsset` on a task link, `deleteTask`                               | Today's destructive semantics without the approved choice: link and unused asset deleted, blob deleted after commit.                 | Same; consistent with I1–I5 (the asset row goes too, or another link stays).                                               |
| `moveTask`, `moveProjectAsset`                                           | Links follow the task or destination, the owner stays at the source: owner/association mismatch (cross-project state).               | Owner-consistency trigger → `23514` at commit, 500.                                                                        |
| `createProjectAsset { existing }`                                        | Cross-project link of an owned asset: mismatch.                                                                                      | Trigger → 500.                                                                                                             |
| `createProjectAsset { link }`, `registerPendingUpload`, `useLinkAsCover` | New null-owner rows: the M3 backlog grows again.                                                                                     | `assets_owner_required` → `23514` on insert, 500.                                                                          |
| `completeUpload`                                                         | Links into the request project, ignoring the recorded owner (mismatch if they differ).                                               | Trigger → 500 on a mismatch.                                                                                               |

No pre-R2 writer can therefore keep its legacy semantics next to recorded owners: it either fails with an unmapped 500 (non-destructive: the transaction rolls back, blobs are deleted only after commit), creates states M3 and M4 must exclude, or performs retired destructive operations without the approved choice. This replaces the earlier claim that M2 keeps legacy unlink, delete and move semantics unchanged, which the source does not support. M2 (owner recording) and M5 (behaviour) are released together as **R2**, and no pre-R2 writer may serve writes on the database once any R2 writer has served one.

**Transitional owner rule (R2 before M4).** R2 runs on the 0040 schema with legacy null-owner rows and without the M4 backstop. Every R2 operation applies the M2 rule to a null-owner asset, using the same agreement criterion as the M3 backfill (not an A5 class, 11): if all of its current associations have one effective project, it is treated as owned by that project, and the operation's write sets `assets.project_id` (to that project, or to the destination of a confirmed transfer or move) in the same transaction; previews apply the same rule without writing. If its associations disagree, the operation fails closed with `409 ASSET_ASSOCIATION_CONFLICT` (legacy `CONFLICT`) before any write; a request project is never evidence. A null-owner asset with no association is in no inventory, is not referenced by the FK and is untouched until M3/A5. A null-owner pending row cannot be completed (5.5) and is not owned for the A4 guard (5.9). With this rule no R2 operation silently runs a legacy branch: project unlink is refused (5.2), task deletion/move and project deletion require their confirmations (5.7–5.9, 7.4), ordinary move and association creation check the owner (5.3, 5.4).

**Transient effects that R2 does accept** (all follow from approved rules, none deletes data): uploads registered before the R2 cutover fail at completion with `409 CONFLICT` and leave a private orphan blob, as the existing no-cleanup shortcut does (5.5); lifecycle and move operations touching a legacy asset with disagreeing associations are refused until its A5 disposition (decision 4: ambiguous ownership is flagged, never resolved silently); body-less legacy calls get the §7.4 refusals.

| Gate / release    | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Exit criterion                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0                | This contract reviewed by the coordinator; approvals A1–A4 recorded before any implementation phase starts (section 11).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Coordinator verification note.                                                                                                                                                                                                                                                                                                                                                                                               |
| M1 = **R1**       | Migration `0040` (2.1) and its Drizzle schema only. No code reads or writes the new columns.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Approved run (A6). The existing server test suite passes unchanged on 0040 (current writers unaffected while every owner is null; no server code deletes users, S27); baseline-versus-candidate CLI comparison shows no change.                                                                                                                                                                                              |
| M2 + M5 = **R2**  | One merge: owner-aware writers (5.4, 5.5, owner updates of 5.3 and 5.8), section 8 participation and 2.4 mapping, the transitional owner rule, and the behaviour of 3.2–3.4, 4, 5.1–5.3, 5.7–5.11 and 7, with CLI (P5) and web (P6). New pre-checks prevent new cross-project or multi-task states.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | R1 applied; the R2 tests of section 10 pass on the 0040 schema with legacy fixtures; publication parity gate verified on the published artifacts (server, CLI tarball and web together). **Cutover:** no pre-R2 writer serves writes on the shared database (Vercel production, terotero and any other origin) once the first R2 writer runs; how the older origins are stopped is part of the A6 approval, not chosen here. |
| M3                | After the R2 cutover, read-only classification on an approved copy or window (aggregates only): cross-project, multi-task, dual association, zero-link ready, zero-link pending (age buckets), owner already set, owner set but disagreeing with its associations (possible only after an overlap or rollback). Backfill `UPDATE assets SET project_id = <the single effective project>` only for null-owner assets whose links agree. Every other class needs an explicit, separately approved disposition (candidate provenance for zero-link ready rows: the `asset.link` audit `meta.ids[0]` of their last link — approval required, not assumed). Zero-link pending rows have no provable original project or task and cannot be resolved from request context. | Zero rows without owner (pending included), zero cross-project, zero multi-task, zero owner/association mismatches; every remaining class has an approved disposition (A5); execution approved (A6).                                                                                                                                                                                                                         |
| M4 = **R4**       | Migration `0041` (2.1 enforcement, 2.3 triggers).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | R2 running on every origin, M3 exit met; approved run (A6); validation succeeds on the real rows, i.e. every pending and ready row has a proven owner and no null-owner fallback remains; baseline-versus-candidate CLI comparison shows no change.                                                                                                                                                                          |
| **R3** (optional) | P2 tooling (scripts and their tests) merged alone or inside R2; nothing executes on merge.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | No CLI or API change, shown by the baseline-versus-candidate comparison; running it on production data stays an M3/A6 step.                                                                                                                                                                                                                                                                                                  |

Production order: R1 → R2 (cutover) → M3 → R4. M5 no longer follows M4: its behaviour is part of R2, and `from M5` elsewhere in this contract means from R2.

**Rollback.**

- R1 only: revert code; the null columns and inert constraints stay harmless.
- After the R2 cutover, before M4: reverting to pre-R2 code is not harmless and is a production step with its own A6 approval. It brings back every row of the table above: project deletion of owned projects fails with 500 (no writes), task deletion and task-link unlink regain their legacy destructive semantics without the approved choice, project unlink, moves and new links create zero-association rows, null-owner rows and owner/association mismatches. Owners recorded before the rollback are then unverified: re-entering R2 requires repeating the M3 classification, which reports mismatches as an A5 class and never corrects them automatically.
- After M4: never run pre-R2 writers (some fail with a 500; others retain the unsafe destructive paths in the table above); constraint removal needs its own approval and backup verification.

Implementation phases may be coded and tested on disposable databases only after approvals A1–A4 are recorded and the coordinator has verified this contract (section 11); merging and executing remain separately gated (A5, A6).

## 10. Implementation phases (after coordinator verification and approvals A1–A4)

Each phase: isolated worktree, disposable loopback test databases only (`server/src/test/db.ts` harness). Phases are development candidates: none merges alone; each is merged only inside its section 9 release unit (P1's migration and schema → R1; the rest of P1 with P4, P5 and P6 → R2; P2 → R3 or R2; P3 → R4).

| Phase | Scope                                                                                                                                                                         | Files (main)                                                                                                                                                                                                                                                                                                                                | Acceptance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1    | M1 schema + M2 writers + participation + `conflict()` mapping + `ASSET_PROJECT_CONFLICT`/`ASSET_ASSOCIATION_CONFLICT` pre-checks (with legacy `CONFLICT` mapping of 7.1/7.3). | `drizzle/0040_*.sql`, `server/src/db/schema/assets.ts`, `services/assets.ts`, `services/tasks.ts`, `services/projects.ts`, `lib/validation.ts`, `lib/errors.ts`, `lib/asset-contract.ts`, `shared/src/auth.ts`, `shared/src/assets.ts`, `server/src/app.ts`                                                                                 | Migration test (`server/src/db/asset-owner-migration.test.ts`); every writer sets/validates owner; no new cross-project/multi-task state reachable; concurrency tests of section 8 for writers touched; existing asset, move, archive, cover tests pass or are updated with stated reasons; on 0040 with null owners the existing suite passes before the writer changes (R1 proof); `deleteProject`/`deleteTask` wrapped in `conflict()` and the 2.4 owner-FK test.                                                                                                                                                                                                                                                                                                                           |
| P2    | M3 tooling: classification and backfill SQL as a script tested only against disposable schemas; no production execution.                                                      | `scripts/asset-ownership-preflight.ts` (read-only aggregates), `server/src/db/asset-owner-backfill.test.ts`                                                                                                                                                                                                                                 | Each class counted correctly on fixtures; backfill sets only agreeing owners; nothing deleted or relinked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| P3    | M4 enforcement migration and triggers.                                                                                                                                        | `drizzle/0041_*.sql`, schema files                                                                                                                                                                                                                                                                                                          | Trigger tests of 2.3; validation fails on unresolved fixtures; I1–I5 hold under the lifecycle sequences.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| P4    | Server behaviour: 3.2–3.4, predicates, rename, detach, move rule, lifecycle previews/confirmations, fingerprint, DTO V2, download filename, optional DELETE bodies.           | `authz/items.ts`, `authz/asset-ownership.ts`, `services/assets.ts`, `services/asset-lifecycle.ts`, `services/tasks.ts`, `services/projects.ts`, `routes/assets.ts`, `routes/tasks.ts`, `routes/projects.ts`, `shared/src/assets.ts`, `shared/src/tasks.ts`, `shared/src/projects.ts`                                                        | Access matrices of 3.3; precedence tables of section 5 (one test per row, including hidden links/assets and read-scope rejection); V1 payloads byte-compatible without the header; legacy table 7.4; stale/cancel/no-choice cases leave every row unchanged; blobs deleted after commit only. On the 0040 schema without triggers, one fixture per legacy class (agreeing null owner, cross-project, multi-task, dual, zero-link ready, zero-link pending, owner mismatch) for every operation of section 5: the transitional owner rule of section 9 applies, project deletion never reaches the owner FK, project unlink is refused and leaves no zero-association row, detach/moves/transfers write the owner, every refusal leaves rows and blobs unchanged; the same suite again on 0041. |
| P5    | CLI 7.5, header, messages, help/completion/guide/docs/skill, version bump and notice.                                                                                         | `cli/src/commands/assets.ts`, `tasks.ts`, `projects.ts`, `cli/src/context.ts`, `cli/src/run.ts`, `cli/src/completion.ts`, `cli/guide/`, `docs/cli/`, `skills/prismage-cli/`, `cli/package.json`, `package-lock.json`, `shared/src/cli.ts`, web notice                                                                                       | CLI tests for each command and error; non-TTY confirmation; `--json`; previous-version notice regression; `npm run build -w web` tarball check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| P6    | Web per revision 7 presentation and lifecycle dialogs.                                                                                                                        | `web/src/lib/api.ts`, `features/assets/asset-browser.tsx`, `details-dialog.tsx`, `asset-dialogs.tsx`, `use-assets.ts`, `upload-utils.ts`, `edit-tags-dialog.tsx`, `features/tasks/use-tasks.ts`, `tasks-tab.tsx`, `task-sheet.tsx`, `features/projects/project-admin-actions.tsx`, `move-dialog.tsx`, `web/src/i18n/locales/{en,it}/*.json` | Component tests for lens/rows/dialog/capabilities, three lifecycle dialogs (defaults, group toggles, counts, full scrollable names, cancel = no request), error display; locale parity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Development order: P1 → P4 → P5/P6 (P5 and P6 may run in parallel after P4's shared schemas are fixed); P2 and P3 may be developed in parallel. P4–P6 must not assume M4: R2 runs before M3 and M4, so its tests run on the 0040 schema with legacy fixtures and again on 0041 (P3). Production order is section 9: R1 → R2 → M3 → R4.

**Publishability.** P1's writers, P4, P5 and P6 form R2 and none is publishable alone, for two independent reasons: P1 edits `shared/src/auth.ts`, `shared/src/assets.ts` and `server/src/lib/errors.ts`, which the distributed CLI parses or bundles, and P4 changes shared and API contracts the CLI reads (parity gate); and P1's owner recording is unsafe next to the current lifecycle, unlink and move code even with a CLI bundle (section 9 table), so it ships only with P4's replacements. R2 carries the full §7.5 parity bundle. R1 (0040 only), R3 (P2) and R4 (P3) change no CLI bytes and no API shape and carry no bundle, provided the baseline-versus-candidate comparison confirms it. Nothing here assumes byte equality between the baseline and candidate tarballs.

## 11. Approvals and open items

**A1–A4 have separate explicit maintainer approvals. The coordinator accepts this corrected contract for isolated implementation candidates**, beginning with the additive M1 schema/migration and its tests. The coordinator read both complete documents and the correction report, rechecked the source baseline and independently ran formatting/diff checks; the legacy-writer table and rollback wording above were narrowed to avoid claiming every old path fails. This is static specification acceptance, not runtime, integrity or concurrency proof. A5 and A6 continue to gate legacy-data disposition, migration execution and production rollout. Documentation corrections may continue:

- **A1 — Schema and constraints (APPROVED, architectural):** `assets.project_id` (FK RESTRICT), `project_assets.inherited_creator_id`, the M4 check, partial unique index and constraint triggers; global serialization of asset writers under the topology lock. Maintainer approved mandatory single-project ownership, exact permission preservation on detach and database-enforced integrity, accepting reduced write parallelism (note `e69c365e-e07d-4280-8bb6-884a5cb7b458`). Architecture approval does not authorize A2, legacy disposition (A5), production migration or rollout (A6).
- **A2 — Compatibility scheme (APPROVED, breaking for automation):** opt-in header `X-Prismage-Asset-Contract`, legacy `CONFLICT` mapping, retirement of project unlink and cross-project `existing` linking, CLI `tasks move`/`tasks delete`/`projects delete` requiring confirmation or `--assets` when assets exist, `assets unlink` deprecated in favour of non-destructive `assets detach`. Recorded in maintainer note `9284af63-b169-4a27-a68f-5f52da979651` after clarification that compatibility preserves API response field shapes/types for CLI, web and external scripts, not retired mutation behavior. This does not authorize legacy disposition or production execution.
- **A3 — Hidden-object rule (APPROVED):** refuse the entire task deletion, task move or project deletion if its affected inventory contains any asset the actor cannot read; generic `403` in both preview and confirmation, before any mutation, without hidden names, IDs, counts or details. Recorded in maintainer note `e686b95e-9781-4f02-aa47-fabca09a048b`. This approves the hidden-inventory policy only, not A2, legacy disposition (A5), implementation or production execution (A6); A1 has its own separate approval above.
- **A4 — Pending uploads (APPROVED):** block deletion of a project owning pending/incomplete uploads until they are resolved; never automatically delete their rows or blobs. Recorded in maintainer note `3cdaf593-cdb1-4fc5-a1bc-ceb60e37011d` on 2026-11-15. Section 5.9 specifies the atomic guard and existing `409 CONFLICT` response. This approval does not select a cleanup/expiry policy or authorize resolving legacy ownerless uploads (A5), compatibility changes (A2) or production execution (A6). A1 and A3 have their own separate design/policy approvals above; neither authorizes running a production migration.
- **A5 — Legacy data dispositions (production, separate):** M3 classes other than agreeing owners (cross-project, multi-task, dual association, zero-link ready, unresolved pending) and any provenance source. No deletion, relinking or winner selection without a per-class approval.
- **A6 — Production execution:** every migration run and every merge that updates terotero, i.e. each release unit R1–R4 of section 9, including how older origins stop writing at the R2 cutover and any rollback after it.

Rollout sequencing (section 9) adds no product, security or architecture choice: it regroups M2 with M5 into R2, applies the existing M2 owner rule and decision 4 to legacy rows before M4, and makes the owner-FK refusal explicit. It needs no further approval beyond A1–A4 for development and A5/A6 for data and production.

Engineering interpretation recorded for coordinator review (not a new product decision): detach preserves the effective access at detach time with its live dependencies, then evolves independently of the former task (3.3).

## 12. Verification of this document

Static source reading only, listed in section 1 with paths. Not performed: database queries, migrations, runtime, build or concurrency tests, CLI calls other than reading Prismage task notes with profile `agent`, production or service access. The rollout-sequencing correction (documentation only) re-read `deleteProject`, `deleteTaskOwnedLinks`, `conflict()`, `topologyTransaction`, every asset/link writer of `services/assets.ts`, `moveTask`/`moveOneTask`/`deleteTask` and the asset schema at `f14616e`, and replaced the unchanged-legacy M2 claim with the R1/R2/R4 release units of section 9; it executed no SQL, migration or test. Correction cycle 1 (documentation only) applied the coordinator review's five findings and adds no runtime evidence: no concurrency, deadlock or barrier test has been executed for section 8, no migration has been run, and no CLI build, tarball comparison or notice check was performed.
