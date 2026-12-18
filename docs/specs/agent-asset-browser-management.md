# Asset browser management — single-project ownership contract

## Identity, authority and readiness

Revision 7 replaces revision 6 (`dcf6061e9e67b6c0834ee5a1328ead00cf00aed6`, imported unchanged as the first commit of this branch). It keeps every product decision of revision 6 and closes the engineering readiness gate with one concrete contract: **`docs/specs/asset-ownership-engineering-contract.md`** (the companion). The companion is binding for mechanics; this file is binding for product behaviour and presentation.

- Parent: **modifiche ui assets** (`4cc72f84-2b99-4db0-bfdf-622face4c44f`).
- Specification: **Agent specification: modifiche ui assets** (`773ebf3a-c01b-443b-a4e4-c511cc24d540`).
- Branch/worktree: `docs/asset-contract-final`, `.worktrees/asset-contract-final`, created from committed `main` `acb55d7acc49984b28007139fea61367d13e0ddc` (changelog commit on top of `4cfc44e`, CLI `0.15.0`). Revision 6 history stays on `docs/agent-assets-spec-review`.
- Historical inspections: `f08f71f`, `d5af992` (CLI `0.9.0`), `f303200` (CLI `0.11.0`), `4cfc44e` (CLI `0.15.0`). Revision 7 re-read the cited source at `acb55d7`; `4cfc44e..acb55d7` changes no source file.
- Binding visual reference: **ss-demo-lens.png** (`3c6bb3c6-b2de-4853-892f-7c30d63ae6a2`), re-inspected locally for revision 7: table rows, square thumbnail left of the underlined name, magnifier-with-plus lens in the thumbnail's lower-right corner; file-icon rows without preview have no lens. This supersedes the card-grid interpretation of note `ae0e1786-993c-4e57-9a19-81024efde357`; no card layout or view switcher is requested.
- Technical correction source: coordinator review `f95ca669-e757-496d-9d0a-39fee6cfc702`.
- Status: **product decisions recorded; engineering contract proposed and complete for coordinator verification; approvals A1–A4 recorded; rollout sequencing corrected into release units (companion §9) and accepted by the coordinator for isolated implementation candidates; production execution remains unapproved**. Both tasks remain `doing`.

### Implementation-readiness gate

The three revision 6 gates map to the companion as follows:

1. **Permission representation** → companion §3 (exact effective-access algebra, `inherited_creator_id`, detach and inherit transformations) and §2.2 (dual-association collision is refused, never merged).
2. **Authorization and API/CLI compatibility** → §4 (asset-wide predicates and capabilities), §5 (every operation with request/response, precedence and errors), §6 (inventories and fingerprints), §7 (opt-in header `X-Prismage-Asset-Contract`, V2 DTOs, legacy error mapping and refusal table, CLI parity).
3. **Integrity and rollout** → §2 (DDL, invariants, constraint triggers, error mapping), §8 (writer participation and lock order), §9 (M0–M5 gates grouped into production release units R1 → R2 → M3 → R4, each with its own consent), §10 (development phases P1–P6 with files and acceptance; phases are not release units).

Readiness verdict: **A1–A4 are approved; the rollout sequence is corrected (owner recording and lifecycle replacement ship together as R2) and the coordinator accepts this contract for isolated implementation candidates** (companion §9, §11). Architecture, compatibility, hidden-inventory protection and pending-upload protection have separate recorded approvals. The parent's conditional implementation delegation still requires a complete verified specification; approvals do not themselves prove its mechanics. Legacy disposition (A5), migrations and production execution (A6) remain separately gated. Implementation is assigned separately in bounded candidates, beginning with M1's additive schema and migration tests; this document executes nothing.

## Confirmed product decisions

1. One asset belongs to exactly one project; multiple associations are not multiple owners.
2. The task Assets details dialog exposes **Remove from task**. Removal detaches; it never deletes the asset row or stored bytes.
3. An asset cannot ordinarily move while **any** task association exists, including associations the caller cannot read. This is an asset-wide restriction, not a property of the clicked link. Two lifecycle exceptions are approved: selected assets detach and transfer during project deletion; task-linked assets transfer together with a confirmed task move, retaining task associations. Neither is a bypass on ordinary asset move.
4. A detached asset retains its project. Ambiguous legacy ownership is flagged, never silently resolved.
5. Keep the **current table rows with thumbnails**, per **ss-demo-lens.png** (`3c6bb3c6-b2de-4853-892f-7c30d63ae6a2`): thumbnail left, name in the same row, lower-right lens when preview is available. No card-grid redesign or view switcher.
6. Anyone with **effective write permission on the asset** may rename it. Uploader/admin status is not required and project write alone is insufficient when the asset ACL denies write. Authorization is server-side (note `5f3960bc-f47d-4bf0-87b8-eb441e676d3b`).
7. Remove from task leaves the asset available in its owning project with the **same tags and permissions**. Retaining an inherited flag is not enough if changing its parent would widen effective access (note `42f7b130-d8f8-4541-a06a-ff0ecb277552`).
8. An asset may be associated with **at most one task**. Legacy multi-task associations require an explicit transition decision; do not silently remove links (note `770bf268-f799-429f-bc56-c7f7daecb9c3`).
9. Deleting a task with associated assets pauses for **Delete associated assets / Leave them in the project / Cancel**. Leaving them preserves tags and permissions; Cancel changes nothing (note `c285d2c2-26a9-44c2-a553-38b49e3fde47`).
10. Deleting a project with assets pauses for **Delete the assets too / Reassign assets to another project (selector) / Cancel** (note `b52303b9-ab3c-40d6-aea6-35e5627f7840`). The reassignment selection has two groups: free assets, all initially checked; task-linked assets, all initially unchecked. Each group has its own Select all / Deselect all control (note `1fe45124-eebb-49fc-a7ad-796ad73179a2`). Checked assets transfer, unchecked assets are deleted with the source project. Checked task-linked assets are detached before transfer, an explicit exception to decision 3. The dialog must explain that leaving task-linked assets unchecked deletes them (note `a631e772-fa20-426c-8f9a-5c57925c9f81`).
11. Assets transferred by that project-deletion flow **inherit destination project permissions**, replacing source ACL overrides. This does not change same-project detach preservation (note `b6f325fe-052d-421f-bbd8-3bc0f569684a`).
12. Remove ordinary **Remove from project**. A stored ready asset must remain discoverable in its owning project's listing, subject to asset read permissions. Keep **Remove from task** (note `f9acb458-1fab-4441-af1c-6990e8d76fc0`).
13. Moving a task between projects also transfers its associated assets' ownership, only after explicit confirmation of the complete affected inventory. Retain task associations and inherit destination project permissions, replacing source overrides. List every affected asset by its **full name**, scrolling instead of truncating the inventory. Suggested copy: “Move task and assets to {{project}}? Assets will inherit its permissions.” Actions: **Move / Cancel**. Cancel/dismiss changes nothing (notes `456529a5-aa18-4b31-a6eb-cdeb8f315682`, `e83710bb-6abf-49de-bff7-d346bdb1cf10`).
14. Rename changes **only `assets.name`**, not the stored filename, Blob pathname, bytes or other metadata. Show immutable **Filename** separately in the details dialog, read-only, for files only. Every file download size retains that stored filename; do not use the mutable display name for small-file headers.
15. Any **archived task association** blocks rename until restored, including associations hidden from the caller. This check is asset-wide and must not disclose hidden task information.

These decisions specify future behaviour, including destructive choices; they do not authorize executing a deletion, transfer or migration now.

## Source evidence

Static inspection at `acb55d7`; the full list with paths is companion §1. Facts that change the revision 6 picture:

| Fact                                                                                                                                                                                      | Consequence                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| A task-owned link without override inherits the task's own access, including the **task creator** exception (`server/src/authz/items.ts:27-51`). Service identities have no private team. | Exact detach needs a creator-class column (`project_assets.inherited_creator_id`), not copied team rows alone.              |
| Every link authorization flows through `itemAccessFilter` with the `projectAssets` table.                                                                                                 | One filter change covers lists, detail, search, properties, covers and capabilities.                                        |
| New task links are only created together with new assets; cross-project linking exists only via `kind: 'existing'`.                                                                       | At-most-one-task is maintained by refusing `existing` cross-links plus a partial unique index; no attach flow to guard.     |
| Audit `meta` is strict (`ids`, `fields`, …).                                                                                                                                              | Revision 6's `meta { detached: true }` is invalid; detach audits `asset.unlink` with `meta { ids: [taskId, projectId] }`.   |
| Strict shared error enum: unknown codes become `INTERNAL_ERROR` in current clients. An opt-in header precedent exists (`X-Prismage-Identity-Kind`).                                       | New codes are sent only to opted-in clients; others get `409 CONFLICT`. DTO additions follow the same opt-in.               |
| `deleteTask` deletes only the task (subtasks detached); `moveTask` moves descendants in any project; `deleteProject` needs project read plus `isAdmin`; child projects survive.           | Inventory scopes in companion §5.7–5.9 follow these source scopes exactly.                                                  |
| Proxy downloads use `asset.name` for `Content-Disposition`; signed redirects use the pathname.                                                                                            | Only the proxy changes, to `storedFilename(blobPathname)`.                                                                  |
| Merging to `main` updates terotero, which uses the production database.                                                                                                                   | Every merge of a migration or behaviour phase is a production step needing its own approval.                                |
| `deleteProject` deletes only task-owned links/assets; project-linked asset rows survive the project. Current unlink, move and link writers never touch an owner.                          | With a RESTRICT owner FK, legacy writers cannot coexist with recorded owners: owner recording ships with their replacement. |

## Engineering contract summary

Binding details are in the companion; this summary is informative.

- **Ownership:** `assets.project_id` (FK RESTRICT, required for every pending and ready row from M4); every association's effective project equals it; at most one task link per asset; a ready asset never loses its last association except by deletion. Deferred constraint triggers backstop the invariants; the topology advisory lock serializes every asset-ownership writer.
- **Detach:** existing `DELETE /api/project-assets/:id` on a task link converts it in place, preserving identity, tags, creator and exact effective access (override teams copied from the task when needed, task creator kept in `inherited_creator_id`). Project links can no longer be unlinked (`409 ASSET_UNLINK_RETIRED`). Any other association of the same asset makes detach fail closed (`409 ASSET_ASSOCIATION_CONFLICT`).
- **Rename:** `PATCH /api/assets/:id { name }`, asset-wide write = write on every association of the asset, archived association → `409 TASK_ARCHIVED`.
- **Ordinary move:** project links only, no task association anywhere on the asset (`409 ASSET_TASK_LINKED`); destination inherits permissions as today.
- **Lifecycle:** read-only previews (`GET /api/tasks/:id/deletion-preview`, `GET /api/tasks/:id/move-preview?projectId=`, `GET /api/projects/:id/deletion-preview`) return full-name inventories and a fingerprint; the existing `DELETE /api/tasks/:id`, `POST /api/tasks/:id/move` and `DELETE /api/projects/:id` accept the choice and fingerprint. No choice with a non-empty inventory → `409 ASSETS_CONFIRMATION_REQUIRED`; changed inventory → `409 LIFECYCLE_STALE`; unreadable inventory asset → generic `403`. All checks precede all writes.
- **Compatibility:** clients opt in with `X-Prismage-Asset-Contract: 1` to receive `canRename`, `canDetach`, `canMove` and the new error codes; others keep exact current payloads and see `409 CONFLICT`. `canRemove` becomes false for project links, so cached old UIs hide “Remove from project”.
- **CLI:** `assets rename`, `assets detach` (`unlink` alias), lifecycle flags `--assets` on `tasks delete`/`projects delete`, confirmation on `tasks move` when assets move, version bump with notice. Every publishable release unit carries the version/notice/tarball/API parity bundle (companion §9); a phase that changes CLI-bundled content is not publishable alone.
- **Rollout:** development phases P1–P6 are not release units. Production order is R1 (migration 0040 only, inert while no owner is recorded) → R2 (owner-aware writers together with every behaviour, CLI and web change, one merge, after older writers stop) → M3 classification/backfill → R4 (0041 enforcement). Before M4, R2 treats a null-owner asset as owned only when its associations agree and otherwise refuses; it never runs legacy project-deletion, unlink or move semantics. Rollback after R2 is a separately approved production step (companion §9).

## Approved deletion-dialog behaviour

These are explicit lifecycle operations, not ordinary unlink, global-delete authority bypasses or automatic FK cascades. No task or project is removed before the user confirms the complete outcome. Server-side inventories and authorization are authoritative; never delete assets that were not part of the confirmed inventory. Mechanics: companion §5.7–5.9 and §6.

**Task deletion with associated assets**

- Pause deletion and offer **Delete associated assets**, **Leave them in the project**, or **Cancel**.
- Delete choice: delete the task and its own associated assets; remove stored bytes only after database commit. Never silently substitute preservation.
- Leave choice: detach into the same owning project, retaining tags and effective permissions exactly as for Remove from task. A legacy collision blocks the whole operation.
- Cancel or dismiss: no request, no mutation.
- Scope: the task's own assets; subtasks survive with their assets (source behaviour). An archived task must be restored first (source rule).

**Project deletion with assets**

- Pause deletion and offer **Delete the assets too**, **Reassign assets to another project** with a destination selector, or **Cancel**.
- Delete choice: delete the project's assets and the project; bytes only after commit.
- Reassign choice: two checkbox groups: **Free assets** (no task link), all checked initially; **Task-linked assets**, none checked initially. Checkboxes in both groups remain usable. Each group has its own **Select all / Deselect all** button affecting only that group.
- **Checked assets transfer; unchecked assets are deleted with the source project.** The dialog explains this destructive effect, shows both counts and the destination before confirmation.
- Checked task-linked assets are detached, then transferred; this exception exists only within confirmed project deletion.
- Every transferred asset gets the destination owner and **inherits destination project permissions**; source overrides are removed. Tags, link identity and creator are kept.
- Requires the existing project-deletion authority, write on a destination different from the deleted project, and read access to every asset in the inventory; otherwise the operation is refused generically.
- Cancel or dismiss changes nothing. Invalid destination, denied authority, stale inventory or concurrency conflicts abort without partial effects; an asset added after the preview makes the confirmation stale instead of being deleted.

**Task move with associated assets**

- Before any mutation, display the destination, the concise permission-inheritance warning and **every affected asset by full name** (task and moving subtasks). Long inventories scroll; never show a truncated subset.
- **Move / Cancel**; dismiss equals Cancel.
- Confirm atomically: task(s) and asset owners move together, task links stay, destination permissions are inherited.
- Ordinary standalone movement of task-linked assets remains prohibited.

## Web presentation

- Preserve **table rows with thumbnails** in project/task Assets tabs, per **ss-demo-lens.png** (`3c6bb3c6-b2de-4853-892f-7c30d63ae6a2`): thumbnail left and display name in the same row. Reuse current row/thumb sizing, spacing and responsive conventions; no card-grid redesign or view switcher.
- Previewable image/PDF/MP4/Markdown (current `previewKind`): decorative lens (`ZoomIn`-style magnifier) absolutely positioned in the **lower-right corner** inside the existing translated preview button (`relative` container), `aria-hidden`; keyboard focus and hit area unchanged. No lens for links or unsupported payloads.
- Remove the row actions column: download button, row-level use-as-cover and the `RowActions` overflow menu. The display name opens the details dialog. Keep tags/task attribution and size; add uploader `name ?? email` (a column in the project view, under the name in the task view), wrapping/truncating without overflow.
- Dialog: keeps accessible title, asset ID copy, uploader/date; removes the boilerplate description, Link ID and Link fields. Editable **Name** (`assets.name`; Save/Cancel; shown only when `asset.canRename`; draft kept on failure) separate from read-only **Filename** (`storedFilename(blobPathname)`, files only). Actions: `AssetDownloadButton` open/download; Edit tags (`canUnlink`); project-only use-as-cover (existing rule); **Move to project…** (existing `MoveDialog`, only when `canMove`; when the asset is task-linked, a generic explanation instead); **Remove from task** (task context, `canDetach`); Delete (`canDelete`, existing destructive confirmation). No **Remove from project**.
- Errors are shown with `ApiErrorMessage`; a collision or stale state is never treated as success. One pending mutation at a time; existing `useRefreshAssets` cache prefixes remain authoritative.
- Task deletion, task move and project deletion dialogs as described above, fed by the preview endpoints; Cancel sends no request.
- English source, matching `en`/`it` keys for every control, reason and error. No hardcoded user-facing strings.

## Decision status

- D1 rename authority — resolved; predicate: companion §4.
- D2 detach preservation — resolved; mechanics: companion §3.3, collisions §5.2.
- D3 one task per asset — resolved; enforcement §2, legacy disposition §9 M3 (approval A5).
- D4 project unlink retired / owning-project listing — resolved; §5.2, §5.11, invariant I5.
- D5 lifecycle outcomes — resolved; §5.7–5.9, §6.
- D6 name versus filename — resolved; §5.1, §5.10.
- D7 archived associations — resolved; §4, §5.1.
- Presentation — resolved; table rows with lower-right lens.

No functional question is open for the approved UI, rename/filename, archived-rename, one-owner/one-task and detach behaviours. **A4 approved:** block project deletion while the project owns pending/incomplete uploads; resolve those uploads first, with no automatic asset-row or blob deletion. Maintainer decision: note `3cdaf593-cdb1-4fc5-a1bc-ceb60e37011d` on 2026-11-15. **A3 approved:** refuse the entire task move, task deletion or project deletion when any affected inventory asset is unreadable to the caller; generic refusal before any mutation, in both preview and confirmation, without disclosing hidden names, IDs, counts or details. Maintainer decision: note `e686b95e-9781-4f02-aa47-fabca09a048b`. **A1 approved:** mandatory single-project ownership, exact effective-access preservation on detach, database constraints and serialized asset writers, accepting reduced write parallelism (note `e69c365e-e07d-4280-8bb6-884a5cb7b458`; companion §11). **A2 approved:** preserve API response shapes for existing CLI/web/script clients through the opt-in contract and legacy error mapping, while retiring invalid links/unlink operations and requiring explicit lifecycle choices/confirmations; `assets unlink` aliases non-destructive detach (note `9284af63-b169-4a27-a68f-5f52da979651`). A1–A4 do not approve legacy disposition, migrations or production execution. Engineering interpretation for coordinator review: detach preserves effective access at detach time, then evolves independently of the former task (companion §3.3).

## Test and release acceptance

Per-phase acceptance is companion §10; cross-cutting requirements:

| Area                | Required proof                                                                                                                                                                                                                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ownership/integrity | Migration tests for 0040/0041; every writer sets or validates the owner; triggers reject each mismatch and accept the deferred lifecycle sequences; no cross-project or multi-task state is reachable; R2 suite on 0040 with legacy fixtures (owner-FK never hit, mapped to `CONFLICT` if forced). |
| Detach              | Access matrices identical before/after for the three source states, including a service-identity task creator; tags/identity kept; no blob operation; collision gives no writes; retry is not success.                                                                                             |
| Move                | Task-linked (visible or hidden) refusal; owner/link/cover atomic; destination inheritance.                                                                                                                                                                                                         |
| Lifecycle           | Each precedence row of companion §5.7–5.9; cancel/no-choice/stale/unauthorized leave every row unchanged; confirmed outcomes exact; blobs only after commit; hidden asset → generic 403.                                                                                                           |
| Authorization       | Read scope rejected for mutations; no admin content bypass; rename needs write on every association; archived refusal without disclosure; download filename identical below/above 4 MiB after rename.                                                                                              |
| Concurrency         | The §8 protocol is unproven (no barrier test has been executed); the required proof is barrier tests on separate connections with committed-state assertions.                                                                                                                                      |
| Compatibility       | Without the header: byte-compatible V1 payloads and `CONFLICT` for new refusals (legacy table §7.4). With it: V2 fields and specific codes.                                                                                                                                                        |
| CLI                 | Commands and flags of §7.5, non-TTY confirmation, `--json`, help/completion/guide/docs/skill, identical versions in `cli/package.json`, lockfile and `shared/src/cli.ts`, previous-version notice regression.                                                                                      |
| UI                  | Rows per screenshot, lens only when supported, no row actions, dialog-only management, lifecycle dialogs with defaults and group toggles, locale parity.                                                                                                                                           |

Existing tests in `routes/assets`, `moves`, `task-archived`, `project-cover`, migration harness, CLI assets and web assets are updated with explicit reasons for retired behaviour; privacy/authorization tests are not deleted. Disposable loopback test databases only.

## E2EE interface dependency

Related plan: **Plan: in-app end-to-end encrypted assets** (`abca99c4-88b9-4f3f-9936-bb5bdab7c921`). No encryption design or code is part of this specification.

Owner/link metadata remains queryable for server ACL; ownership alone is not read access. Bytes remain opaque: rename/detach/move cannot require decrypting, re-encrypting, reuploading or changing Blob identity. Future key/envelope storage must be additive. Downloads remain authorization gates, not decryption authorities. Encrypted unknown types must disable unsafe inline preview/content sniffing. CLI remains byte-transparent until a separately reviewed encryption contract changes it. E2EE planning must consume the settled single-owner/lifecycle model, including explicitly confirmed task moves with destination permission inheritance. Newer maintainer decision `a92b1d02-1663-4a0b-bcd9-5ca0e55d66ee` on **consentire upload di asset e property criptati** (`66babd02-4c98-4945-847c-fd348f6ad2ed`) requires future encrypted-asset transfers to be blocked with an alert when destination recipients lack required keys, including task moves and project-deletion reassignment, with no partial mutation or automatic key sharing. Recipient/device scope and reliable key-readiness proof remain in the separate encryption design; no cryptographic implementation is added to these ordinary-asset candidates.

## Sanitized preflight — proposal, not executed

Defined in companion §9 M3 and phase P2: aggregate counts only (cross-project, multi-task, dual association, zero-link ready, zero-link pending by age, agreeing owners), on an approved copy or read-only window. A permission-limited probe cannot prove absence of hidden links. No production query is authorized here.

## Verification history and scope

Revisions 1–6: see `docs/agent-assets-spec-review` history (`3c67916`, `2b8cc2b`, `b9cf28d`, `ddf1f43`, `dcf6061`) and the task notes.

Revision 7 read revision 6 in full, the parent task and its 22 notes and the specification task and its 7 notes (counts matched `noteCount`) with profile `agent` and CLI `0.15.0`, applicable repository instructions and `/home/bandgaze/SOFTWARE_ENGINEER.md`, and statically inspected the source listed in companion §1. It re-inspected the supplied screenshot locally. Only documentation changes: this file and the companion. Correction cycle 1 applied the coordinator review's five findings (approval/readiness, legacy pending provenance, lock order, pending deletion, phased publication) as documentation-only edits; it adds no runtime evidence. The rollout-sequencing correction read all current notes with profile `agent` (parent 27, specification 9, task `592f0395-8090-4f6a-a67a-61e4f44944f8` 0; counts matched `noteCount`), re-read the relevant source at `main` `f14616e` (server/shared/CLI identical to `acb55d7`) and regrouped the rollout so that no stage runs legacy project-deletion, unlink or move code against recorded owners; also documentation only, with no runtime or SQL evidence. Not performed: database queries or migrations, runtime/build/concurrency tests, source/test/schema/CLI/version/config changes, worker delegation, merge/push/deploy, terotero or production access. Formatting and diff results are reported in the handover.
