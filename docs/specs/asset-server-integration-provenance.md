# Asset server integration: provenance and superseding decisions

Private integration record for branch `integrate/asset-server-current-chain` (non-publishable, not merged). It does not change `docs/specs/asset-ownership-engineering-contract.md` or `docs/specs/agent-asset-browser-management.md`, which are exact copies of the accepted versions at `5f5db96fa9650e198d9155a7892028b2f56dac19`. Read them together with this file and `docs/specs/asset-migration-order.md`.

## Source provenance

| Part                                                   | Source commit                                                           |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| Base                                                   | `main` `2cfd80404e5acefc1debed655017416b6e0c9665`                       |
| Blocked status candidate (migration 0040, CLI 0.16.0)  | `2a06492172b50fca3d8e805d58b3bd622ee9c2a4`                              |
| Regenerated additive asset foundation (migration 0041) | `f9b1688b4b4d317a8f39006cedc9610abb2ed431`                              |
| Server and shared asset behavior                       | `50147f5e`, `7ee3e02e`, `ec535518`, `8df8cec8` (cherry-picked in order) |
| Canonical asset documents                              | `5f5db96fa9650e198d9155a7892028b2f56dac19`                              |

The historical foundation `e24a66f` (migration `0040_jazzy_luke_cage`, journal `when` 1794746510651) is not part of this branch.

## Decisions that supersede the accepted contract text

Later maintainer decisions override any older wording, including the exceptions below; the server already implements them.

1. **No same-moving-set exception (F4).** Section 5.8 (task move) and the project lifecycle of section 5.9 refuse every asset linked to more than one task, even when all its tasks move or are deleted together (`409 ASSET_ASSOCIATION_CONFLICT`, preview and confirmation, no writes). No task is chosen, unlinked, cloned or deleted.
2. **Dual association blocks the whole project (F5).** An asset linked to the project and to one of its tasks blocks the entire project deletion preview and confirmation, for delete and reassign alike, whatever the selection. No automatic cleanup.
3. **Name-only rename of an agreeing null-owner legacy asset.** Rename changes the name only; it never adopts an owner. A rename whose associations disagree refuses with `409` before any write.

## Numbering

The M4 and "0040/0041" numbers of the accepted contract are historical. Read `docs/specs/asset-migration-order.md`: foundation is `0041`, future enforcement is `0042`.

## Not covered

No CLI asset commands (the held P5 candidate is not imported), no A5 legacy disposition, no A6 production execution, no all-origin cutover, no enforcement migration and no release.
