# Asset migration order addendum

Versioned coordination addendum to the accepted asset contract at `5f5db96` (`docs/specs/agent-asset-browser-management.md` revision 7 and `docs/specs/asset-ownership-engineering-contract.md`, neither copied here). It supersedes **only the historical migration numbering** of those documents.

## Renumbering

| Contract reference                           | Historical | Now    |
| -------------------------------------------- | ---------- | ------ |
| M1 / R1 additive ownership foundation        | `0040`     | `0041` |
| M4 / R4 enforcement (check, index, triggers) | `0041`     | `0042` |

Migration `0040` is the task `blocked` status (`ALTER TYPE "task_status" ADD VALUE 'blocked' BEFORE 'done'`), which ships first. Wherever the accepted documents say `0040` for the ownership foundation read `0041`, and `0041` for enforcement read `0042`.

## What is unchanged

Every schema, invariant, error, rollout and approval rule of the accepted documents, including section 2.1 DDL and the A1–A6 gates. The accepted historical foundation (`e24a66f0dc88cdbd228fd82b1ef149f689c46c4a`) and its journal entry (`when` 1794746510651) are preserved but must not be merged next to the blocked chain.

## Rules

- `0041` must be **generated** by `npm run db:generate` on top of the blocked `0040`, never renamed or copied from the historical file. Its journal `when` is later than the blocked `0040` (`1794767427392`) and its snapshot has the five `task_status` values. The drizzle migrator skips any entry whose `when` is not newer than the last applied one, so a stale timestamp would silently skip the migration.
- The migration tests locate `0040` and `0041` by tag, not as the repository tail, and keep the journal strictly increasing.
- The future enforcement migration is `0042`. This addendum contains no enforcement SQL.

## Not authorized

This is coordination only. It grants no release, production migration, backfill, legacy disposition (A5), enforcement or production execution (A6), and it does not make the foundation publishable on its own. Blocked and the foundation are integrated separately, with the CLI version alignment verified at that time.
