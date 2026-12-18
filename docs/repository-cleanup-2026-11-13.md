# Repository reconciliation — 2026-11-13

Baseline: `main` at `2630e2d`. Scope: review completed branches, recover useful
missing documentation, restore the primary development checkout to `main`, and
remove obsolete branches/worktrees without losing local files or production state.

## Classification

Git ancestry alone left 28 branch tips outside `main`. Sixteen branches contain
only patch-equivalent commits already present in main history:

- `asset-paste-image`, `asset-paste-text`, `feat/asset-md-preview`, `feat/cli-guide`.
- `feat/cli-notifications`, `feat/dashboard-mine`, `feat/notif-dropdown`, `feat/prismage-cli-skill`.
- `feat/project-scoped-tags`, `feat/task-assets-tabs`, `feat/task-due-today`, `feat/task-grid-duration-parent`.
- `feat/tasks-filters`, `fix/asset-preview-object-fit`, `fix/cli-guide-return`, `spec/task-grid-effort`.

The other twelve were inspected by change intent, current source, tests and history:

| Branch | Resolution |
| --- | --- |
| `feat/batch-thumbbg-restore` | Superseded: main `6048661` deliberately removed the cover fill after earlier fill variants. Keep the current padded, transparent thumbnail and its tests. |
| `feat/cli-agent-login` | Superseded by unified `login --with-token`: main already prompts without echo on TTY, reads stdin otherwise, validates identity and never serializes credentials. Do not restore the old separate command. |
| `feat/cli-skill-task-notes` | Already implemented with subsequent changes: task-note rules, guide copy, skill/guide regression and distribution checks exist in main. |
| `feat/dashboard-c537` | Machine-specific hostname instructions moved outside version control to the parent AGENTS file. Keep origin-independent versioned docs and existing credential-origin protection. |
| `feat/property-copy-btn` | Current copy component and property grid exactly match; main also preserves the blank-new-property regression. |
| `feat/task-oneclient` | Superseded by explicit clients removal (`453e3ea`). Do not resurrect clients, their old migration, routes, fields or CLI flags. |
| `fix/property-new-reset` | Contains an earlier inline copy-value implementation. Main has the reusable copy component plus the original form-reset regression; keep both current behaviors. |
| `release/task-archived-s1-grid` | Historical report/screenshots and a database-backed browser seed/UI snapshot. Preserve as review evidence, not a current test or runtime patch. Main has later archive guards and S1 regression coverage. |
| `spec/project-tab-filters` | Recover a reconciled current-contract document, including ID search, hide-task-item filters and CLI parity added after the old proposal. |
| `spec/task-archived` | Recover current archive semantics and guards, not its old CLI release number or then-pending UI plan. |
| `spec/task-dependency` | Specification file already byte-identical to main. |
| `spec/task-status-select-s1` | Recover the approved final S1 behavior and current multi-status/CLI contracts, not historical worker assignments or pending implementation gates. |

## Dirty push worktree

`feat/push-w3-delivery` points to an ancestor of main, but retains staged changes.
All eleven staged source/report files are byte-identical to main. The twelfth file,
`package-lock.json`, differs only by the old CLI version (`0.5.0` versus main's
`0.6.0`). Preserve the staged patch and the worktree snapshot privately; do not
apply a lockfile downgrade or duplicate already-integrated push code.

Other old checkouts with an untracked `.pi/pi-rnd-theme.json` have tool-local
state, not missing feature changes. Preserve those files in the private archive.

## Integration policy

The only recovered tree changes are the three reconciled specifications and this
report. No runtime, API, CLI, dependency, database or migration change is required.
Reviewed historical branch heads are recorded as reconciled merge parents without
restoring their obsolete trees. This retains commit provenance in main history and
allows ordinary safe branch deletion rather than pretending the old code is new.

## Backup and cleanup policy

- Private backup directory: `backups/reconcile-20261113-9MT48A/` outside the repository,
  mode 0700. Bundles/archives/patches containing local state are private.
- `all-local-branches.bundle` preserves every pre-cleanup local branch head; the
  staged push patch is saved separately.
- Before removing any worktree, archive its tracked/local files, excluding only
  regenerated dependency/build directories and the worktree administration pointer.
  Verify archive contents and local-file coverage before removal.
- Reinstall and validate independent dependencies in the primary checkout before
  removing historical dependency providers. Never delete a dependency symlink target
  while it is still required by the primary checkout or running instance.
- Keep `/home/bandgaze/projects/prismage/prismage-app` as the primary `main` checkout.
  Keep the live `prismage-terotero` worktree detached and use only its established
  build/restart/health update procedure.
- Do not remove external workspaces, unrelated projects, credentials or production
  database data. Backup directories are retained, not garbage-collected.

## Verification

Verification results and final counts are recorded in the cleanup task notes after
execution. Documentation describes only inspected behavior; this report does not
claim an unexecuted test, archive verification, deployment or deletion succeeded.
