# Private-team owner labels — review contract

## Identity and readiness

- Parent: **private team name** (`694f120b-f0cb-4e5e-a390-3d8c1220effc`).
- Specification: **Agent specification: private team name** (`ca24a999-45e3-426f-9a58-65275d00ac5a`).
- Basis: local `main`, `4a349ea518bc424e67fac31b820a57980ba5c3ef`.
- Readiness: ready for coordinator review; approve minimal owner-name projection for already authorized project team rows and the missing-name fallback. Historical push activation queue is superseded by the newer activation notes; do not resurrect old branches. Keep both tasks `doing`.
- Worker: `prismage-app:prism-specs`; Pi, `openai-codex/gpt-6.1-sol`, effort `high`; Pi session `01a1d63b-bfe8-77c7-9cda-792258eecca0`; supervisor task `prism-specs-20261113-1848`.

## Objective and inspected current behavior

Display “<owner name> team (private)” consistently anywhere a private team is listed or selectable. Keep the stored `PRIVATE_TEAM_NAME='__private__'`, owner/membership rules, team IDs, grants and directory visibility unchanged. Names are presentation, never an ACL identity.

1. `shared/src/teams.ts`: `Team={id,name}` only; `AdminTeam` additionally carries full nullable `owner:PublicUser`, members and creation time; `ProjectTeam` adds only `level`. Stored private name is reserved and cannot be assigned as a normal team name.
2. `server/src/services/teams.ts:listTeams`: ordinary `/api/teams` and `?mine=true` return normal teams plus caller's own private team, **even for admins**; cap 200. Only ID/name is selected. `listAdminTeams` is a separate inventory with owner recovered from the private team's sole member; mutations forbid private team rename/delete/member changes.
3. `services/projects.ts:teamRowsFor/teamRows/listProjectTeams`: authorized project read exposes that project's team rows, including an already attached foreign private team that ordinary directory intentionally hides. Same batched projection populates administrative project inventory; cap 200 **per project**, not one global cap. These DTOs currently cannot identify that owner's display name.
4. `web/src/features/teams/use-teams.ts:useTeamName` accepts only name string; every sentinel becomes generic translated “Private team.” `withCurrentTeams` merges foreign already-attached project teams into the picker without widening `/teams`. Admin Teams page separately renders owner metadata, which does not fix combined labels across controls.
5. Actual `useTeamName` consumers found: `features/teams/teams-page.tsx`, `features/teams/team-access-control.tsx`, `features/projects/admin-projects-page.tsx`. `TeamOption` currently narrows metadata to `{id,name,level?}`. `features/projects/project-teams.tsx` and create/access editors reuse this control; changing only the admin list is insufficient. `server/src/teams.test.ts` asserts ID/name-only directory shape and foreign-private exclusion, and owner/private mutation rules; `permissions.test.ts` covers batched administrative project inventory and per-project cap.

## Proposed minimal shared/API contract

No new endpoint or migration. Add a nullable **display name only**, not full owner directory, to team projections:

```text
Team        = { id, name, ownerName: string | null }
ProjectTeam = Team & { level }
AdminTeam   = Team & { createdAt, owner: PublicUser | null, members: PublicUser[] }
```

Proposed shared field: `ownerName: z.string().nullable().optional().default(null)` for tolerant new-client parsing of an old server, while current server emits the field explicitly. A null/omitted owner name is not proof of a normal team; sentinel remains the private discriminator. Keep all existing `owner`/`members` fields on AdminTeam; do not add them to ordinary/project team DTOs.

Projection rules:

| Context | Owner source | Authorization boundary |
| --- | --- | --- |
| Ordinary `/teams`, including `mine` | Caller name for the caller's own private team; null for normal teams | Keep current normal-or-owned-private predicate and membership filter exactly. No foreign private rows, regardless of admin flag. |
| `/admin/teams` | Existing authorized owner projection's `name`, or null if missing | Existing admin-only inventory, no new privilege or membership mutation. |
| `/projects/:id/teams` and project-team mutation responses | Left join/project owner name **only for teams already selected for that readable project** | Require current project read/write as today; do not fetch a broader user/team directory. |
| Admin project inventory / recovery editor response | Same `teamRowsFor` projection under current administrative inventory permission | Metadata only; does not grant item/project read or leak cover/item identifiers. |

- Scope the join by existing project-team IDs; no per-team HTTP/user directory requests. Preserve existing row ordering and the per-project 200-team cap. Do not use owner email/avatar/user ID as fallback fields in the new projection.
- Owner metadata is read-only, current at request time. A profile rename is reflected on refetch; no stored team rename/backfill. Missing/blank owner names produce null/fallback, not a 500 or an email guessed from a different DTO.
- Never reinterpret input `name` to include the owner: `__private__` stays stored/sent; normal team create/rename validation stays unchanged. This contract does not authorize users to discover someone else's private team via the ordinary directory.

## Centralized UI semantics

Evolve `useTeamName` to accept the team object (name and optional ownerName; it may adapt the already authorized AdminTeam.owner.name). Update every consumer, title/tooltip, row-action accessible name and level-select `aria-label`; update `TeamOption` to preserve owner-name metadata. Do not concatenate UI text in each component or inspect membership/email locally.

```text
normal name != PRIVATE_TEAM_NAME -> exact normal name
private + nonblank owner name    -> t('privateTeamOwned', { owner: trimmedOwnerName })
private + missing/blank name     -> t('privateTeam')
English privateTeamOwned        -> '{{owner}} team (private)'
```

**Proposed conservative fallback:** existing localized “Private team,” never email, UUID, raw sentinel, “undefined” or a name inferred from a user directory. Coordinator approves this fallback; a different “Unnamed owner” label is a presentation choice, not reason to widen the DTO.

- i18next interpolation must remain escaped/plain React text; test names with markup and long/Unicode names. English source key in `web/src/i18n/locales/en/teams.json`, matching locale entries only in locale files.
- `withCurrentTeams` must retain ownerName/level for foreign project teams already attached. Directory-first merge is safe if both sources carry equivalent metadata; do not drop foreign current rows or make them newly addable on another project.
- Admin page may retain existing separate owner/member metadata when useful; the name itself becomes owner-specific. Do not accidentally enable rename/delete/member controls when owner metadata is missing: existing server private-team owner rule is authoritative, and sentinel can preserve disabled presentation.
- Preserve private teams' write-only level, including any task-default access changes. No project/task ACL recalculation and no global/team membership cleanup in this task.

## Errors, compatibility and ownership

- Read/list routes keep existing session, scope, admin, `404 NOT_FOUND` and `403 FORBIDDEN` behavior. A missing owner name is not an error. No new write permission/input or notification side effect; no production data mutation.
- Source owners: `shared/src/teams.ts`; `server/src/services/teams.ts` list/admin projection; `server/src/services/projects.ts` batched team projection/type; `web/src/features/teams/{use-teams,team-access-control,teams-page}.tsx/.ts` and `features/projects/admin-projects-page.tsx`; tests/locales. Other call-site type fixes should be mechanical, not historical cleanup.
- Additive field changes strict runtime shared contracts. Old clients with strict Team schema may reject it; do not claim old-schema transparent compatibility. New shared parsing may accept an old server by defaulting missing ownerName to null. Keep CLI JSON's stored `name` unchanged; ownerName is a separate field.
- Existing CLI coverage: `teams list [--mine]`, `admin teams list`, `projects teams`, administrative project inventory already call the correct APIs. No new command or directory flag is needed. Add tests for ownerName in these responses, exact server visibility, sentinel preservation and unchanged name/membership mutations. Update `docs/cli/API-COVERAGE.md` and `.claude/skills/prismage-cli/SKILL.md` to explain display-only metadata and no broader owner lookup.
- Distributed shared/CLI/docs changes require version bump in `cli/package.json`, lockfile `packages.cli.version`, `shared/src/cli.ts` together; basis `0.6.0`, choose next available integration version. Keep version-scoped CLI-update notice and regression using immediately previous released version. Build through `npm run build -w web` with CLI prebuild, verify tarball/version and generated distributed docs. This planning-only spec does not change the CLI version.

## Required tests and acceptance

| Scenario | Expected |
| --- | --- |
| Normal team with any ownerName-like/null input | Normal stored/display name unchanged; server emits null for normal team. |
| Own private team, ordinary list and `mine` | Correct owner-specific label; existing visibility/membership filter unchanged. |
| Other user's private team, ordinary list including admin caller | Row absent; no owner metadata, fallback directory fetch, or widened access. |
| Readable project already has colleague's private team | Scoped DTO supplies only approved ownerName; picker/list show combined label; foreign team not added to ordinary directory. |
| Admin team list and admin project inventory | Existing authorized owner/member metadata retained; scoped project ownerName correct; no item/cover access gained. |
| Missing/null/blank owner name, old response without field | Safe localized generic fallback; no raw sentinel/email/undefined; no crash. |
| Markup/Unicode/long owner name; English/Italian | Escaped translated combined text, tooltips and access-control aria-labels consistent. |
| Current foreign team merged with directory, profile rename/refetch | Metadata not dropped; current grant preserved; new name reflects on refetch, stored sentinel untouched. |
| Private rename/delete/member mutation and read-level selection | Existing prohibitions unchanged; no API permission granted by label or missing owner DTO. |

Extend `server/src/teams.test.ts` (replace exact old ID/name-only assertion deliberately; retain privacy exclusions), `server/src/permissions.test.ts` batching/cap tests, `web/src/features/teams/teams-page.test.tsx`, `team-access-control.test.tsx`, relevant project picker tests, CLI team/project tests. Fixtures need updated DTO metadata or explicit old-server fallback tests.

## Integration and actual checks

1. Coordinator approves display-name-only disclosure on existing scoped project rows and fallback.
2. Implement shared/server projection plus contract/privacy tests; then central UI formatter and all consumers.
3. Coordinate `services/projects.ts` and shared CLI release edits with other workers; no historical branch merge or production cleanup.
4. Coordinator checks privacy matrix, CLI distribution and UI before merge.

Document checks: all six specs passed Prettier; staged planning artifacts passed `git diff --cached --check`. Task-record validation confirmed all twelve records are `doing` with `agent` and all returned note counts match their recorded totals.

Actual checks: all applicable AGENTS and both CLI skills read; parent/spec details and all returned notes read (including old queue note and newer activation); actual projections, consumers/access controls, relevant team test excerpts and administrative batching test names inspected. **No runtime, DB, build or UI tests run.** Future DB tests use a verified isolated local `prismage_test*`, never shared-production Neon. No migration, deployment, permissions, production service/port access or notification test is authorized.
