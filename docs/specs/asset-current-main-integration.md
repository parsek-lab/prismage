# Asset integration onto current main: provenance addendum

Private R2 preparation, not a release. It records how the accepted asset server chain and CLI 0.18.0 were reconciled with `main` at `37be0f2` (CLI 0.17.0, read-only-assignee task access). The canonical asset documents (`agent-asset-browser-management.md`, `asset-ownership-engineering-contract.md`, `asset-migration-order.md`, `asset-server-integration-provenance.md`) are unchanged and remain binding.

## Sources

| Step                                     | Exact source                                                               | Method                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| R1 boundary                              | `f9b1688` (migration `0041` only)                                          | `git merge --no-ff` onto `37be0f2`, no conflict                                  |
| Server behaviour and canonical documents | `7ba9cd9`                                                                  | `git merge --no-ff`, four conflicts resolved below                               |
| CLI 0.18.0                               | `37989cb`, `24fb0fc`, `86fd901`, `dc59975`, `6ff2c38` (`8df8cec..6ff2c38`) | `git cherry-pick -x`; the old branch and its `e24a66f` foundation are not merged |

`drizzle/` is byte-identical to `f9b1688`. No migration was generated, renamed or edited.

## Resolutions

- **`server/src/lib/errors.ts`, `shared/src/tasks.ts`:** union of the imports. The six asset codes still map to `CONFLICT` for clients without `X-Prismage-Asset-Contract: 1`. `ASSIGNEE_READ_ONLY` and `ACCESS_CHANGED` pass unchanged with their `assigneeAccess` details.
- **`updateTask`:** keeps main's retrying transaction with a per-attempt request clone. On the topology path `conflict()` wraps it from outside, so deadlocks are still retried and constraint errors are mapped once. The plain path is unchanged.
- **Task asset removal:** a project writer who did not create the task gets `403`, as main's access defaults require. A task writer's removal detaches the asset in place: the asset, its file and the link identity are kept.
- **CLI:** keeps main's read-only-assignee messages and `choose` prompt alongside the six asset messages. The new lifecycle test fixtures implement `IO.choose`.
- **CLI documentation:** coverage and installation notes are semantic unions. Main's read-only-assignee and blocked lines are kept, the asset rows and lifecycle text are added, and the release history now runs 0.18.0, 0.17.0, 0.16.0 and so on.
- **Release metadata:** the CLI version triple is `0.18.0`. The update-notice regression dismisses `0.17.0`, and the agent skill is unchanged, so the notice shows no skill prompt.

## E1: lock order between task access and asset writers

Main's non-topology `updateTask` (assignee or team change) locks the task row and then the project row (L1, L2) without the topology lock. Asset writers lock the project and then the task. Both protocols are kept. The crossing is a PostgreSQL deadlock: one side is aborted, retried by its bounded retry, and the race ends as one serial order.

`server/src/routes/asset-task-access-race.test.ts` forces the crossing on a real database for three writers:

- detach;
- task deletion "leave";
- project deletion "delete".

For each one it:

- records both serial controls on fresh worlds;
- requires at least one retried deadlock;
- requires the responses, committed rows, audits and file deletions of the race to equal one control.

What the races actually observed:

- Every concurrent race has ended assign-first. The asset writer waits first, so its `deadlock_timeout` fires first and it is always the retried side.
- The delete-first order exists only as a serial control. In that control the update returns `404 NOT_FOUND`. A concurrent race would be accepted with that result only if it matched the control, but no race has produced it.

## Cross-feature coverage

`server/src/routes/asset-task-access.test.ts` covers tasks created through the API under main's creation defaults. The variants are:

- unassigned;
- self-assigned;
- assigned to another project writer;
- assigned to a project reader, kept read-only;
- created by a service identity.

On those tasks it checks:

- detach keeps the effective access, copying the task's explicit rows onto the link (contract 3.3, `¬L.ov ∧ T.ov`);
- the capabilities follow task write;
- a read-default team member cannot preview, delete or move the task, and nothing is written;
- the creator's confirmed move resets the task and its link to inherited (contract 3.4);
- the assignee question and the asset refusals keep their own codes.

## Known limits

- Web P6 is not part of this step. Until it lands, the web app has two expected gaps:
  - its strict V1 parsers stay valid only because it never sends the opt-in header;
  - asset-bearing task deletion or move, project deletion with assets and project unlink answer `409 CONFLICT`.

  This tree is therefore not releasable on its own.

- E1 does not test:
  - a concurrent delete-first outcome;
  - a teams-only update: only the assignee change is raced;
  - concurrent retry exhaustion, where the bounded retry gives up with `409 CONFLICT` and the attempt is rolled back.

  The locking and retry semantics are unchanged; these cases are simply not covered by tests.

- Blob storage is mocked and PostgreSQL is local. zsh, fish and PowerShell completion are content-checked only.
- Merging into `main` is the production step R1, then R2. It needs its own approval (A6) and Blocked `0040` applied in production first.
