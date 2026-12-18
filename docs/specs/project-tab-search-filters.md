# Project tab search and filters

Status: implemented; reconciled against `main` at `2630e2d` during repository cleanup.
This replaces the unmerged planning snapshot `236acb2`. It documents the current
contracts, including later ID search, task-item filters and CLI parity; it is not
an instruction to reimplement the historical proposal.

## List contracts

All routes below are prefixed with `/api/projects/:id/`.

| Tab | Route | Filters |
| --- | --- | --- |
| Properties | `properties` | `q`, `key`, `tag`, `includeChildren` |
| Assets | `assets` | `q`, `tag`, `kind`, `includeChildren`, `hideTaskItems` |
| Notes | `notes` | `q`, `author`, `includeChildren`, `hideTaskItems` |

- `q` is a trimmed, nonempty string of at most 100 characters. Empty clients omit it.
- Search is a case-insensitive literal substring; SQL escapes `%`, `_` and backslash.
- Properties search key, value and property ID; assets search name and asset ID;
  notes search body and note ID. Asset IDs are distinct from project-asset link IDs.
- `kind` is `file` or `link`; `author` is a user UUID. Tags are normalized by the
  shared tag schema. Predicates combine with AND.
- Authorization and filters run in the SQL query before the existing 200-row cap.
- Child scope is explicit. `hideTaskItems=true` excludes task-owned notes/assets;
  it does not hide tags. The same scope applies to their facet queries.

## Filter options

The sibling `properties/filter-options` and `assets/filter-options` routes return
`{ tags: string[] }`; `notes/filter-options` returns `{ authors: PublicUser[] }`.
Options honor project/item authorization and scope, but ignore the active text,
kind, author and tag filters. They are not inferred from the capped list.

Properties facets accept `includeChildren`; asset/note facets also accept
`hideTaskItems`. Unknown query parameters are rejected by strict shared schemas.
Hidden items must never contribute a search result or vocabulary entry.

## Web and CLI

| Tab | URL keys |
| --- | --- |
| Properties | `prop_q`, `prop_tag` |
| Assets | `asset_q`, `asset_tag`, `asset_kind`, `asset_hideTasks` |
| Notes | `note_q`, `note_author`, `note_hideTasks` |

Filter updates preserve unrelated navigation, other tabs' state and an open task.
Reset affects the current tab only. See the tab components for canonical persisted
keys and request normalization; client state is never an authorization boundary.

The CLI supports project-scoped list filters and the corresponding `filter-options`
commands. Its current help, `docs/cli/API-COVERAGE.md` and shared schemas supersede
the old planning snapshot's proposed CLI exception. This cleanup changes no API or CLI.

## Implementation and regression ownership

- Contracts: `shared/src/properties.ts`, `shared/src/assets.ts`, `shared/src/notes.ts`.
- SQL and facets: matching services/routes under `server/src`.
- UI: `web/src/features/properties`, `assets` and `notes`.
- Server regressions: `server/src/routes/project-tab-filters.test.ts` and
  `server/src/routes/hide-task-items.test.ts`.
- Web regressions: the property, asset and note suites; CLI regressions:
  `cli/src/commands/api-alignment.test.ts` and `cli/src/api-coverage.test.ts`.
