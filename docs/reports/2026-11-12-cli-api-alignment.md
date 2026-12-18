# CLI / API alignment handover

Task: **Allineare cli con api** (`52a4d695-b276-473d-b42d-2212511e9cef`), project **Prismage** (`3f786acf-9399-47cf-a79b-32cf03b6f87c`). Task details and notes read through Prismage JSON before implementation; the coordinator assignment contained no deferral. Task remains `doing`, not done.

## Isolation and provenance

- Base: local `main` at `f31769f`.
- Branch: `feat/cli-api-alignment`.
- Worktree: `/home/bandgaze/projects/prismage/prismage-app/.worktrees/cli-api-alignment`.
- Worker: `prismage-app:prism-cli-api`; harness Pi (`PI_CODING_AGENT=true`); provider `openai-codex`; model `openai-codex/gpt-6.1-sol` (`PI_MODEL=gpt-6.1-sol`); effort `high` (`PI_REASONING_LEVEL=high`).
- Agent session ID: `01a1d165-f432-74ed-96f6-905d05c7c10f`; session reference: `/home/bandgaze/.pi/agent/sessions/--home-bandgaze-projects-prismage-prismage-app--/2026-11-12T20-14-42-228Z_01a1d165-f432-74ed-96f6-905d05c7c10f.jsonl`.
- Supervisor task ID supplied in coordinator assignment: `prism-cli-api-20261112`. This is **not** the agent session ID.

No main/other-worktree source edits, merge, push, deployment, production database access/migrations, terotero operations, service restarts or use of ports 3001/5173. No task-editor UI or other workers' push-plan changes. Only requested task bookkeeping uses the installed authenticated Prismage CLI; functional smoke tests use mocks and an ephemeral loopback HTTP server with fake credentials.

## Coverage and implementation

[API-COVERAGE.md](../cli/API-COVERAGE.md) maps all **94 registered HTTP method/path pairs**, with a route-inventory regression test. **81** map to CLI actions/internal flows; **13** remain explicit browser/cookie-only authentication/token-management exceptions.

| API area | CLI result |
| --- | --- |
| Projects/teams/properties | Missing project task predicates, mine/team filter, scoped suggestions, list search/children/facets, clear-tags and empty ACL overrides |
| Tasks/notes | Full list filters, facets/parent/assignee options, dedicated task notes/assets/subscribers, rank, note filters/facets and nullable description clearing |
| Assets/notifications/health | Asset filters/facets, external image cover promotion, clear tags, explicit notification read/read-all and public health |
| Accounts | Separate server-filtered directories, admin invitation/update and own profile update; existing admin-only users list preserved |
| Browser flows | Cookie-only token management, device consent and browser session login/logout deliberately unchanged |

`tasks list --project ... --due-soon` previously ignored the due filter; it now uses the existing global endpoint with `projectId` and `dueSoon`. Child-project-only switches with due-soon are explicitly rejected, not ignored. Shared schemas validate and normalize every new request/filter; raw response JSON retains additive fields. No new API endpoint or broad rewrite.

Repository `AGENTS.md` now requires ongoing CLI/API alignment, focused tests and versioned/distributed help/skill/docs, or an explicit browser-only exception. Help, completions, installation guide and versioned skill are updated. The build distributes the new coverage document alongside the exact versioned guide/skill. CLI package/lockfile/shared version remain aligned at **0.4.1**: these are additive changes, not an incompatible release or publication.

## Security decisions

- No cookie borrowing, token-management command, scope fallback or endpoint invention. Existing ACL, HTTP error mappings, redirect restrictions and destructive confirmations are retained.
- `users list` stays on `/api/admin/users`; new directories use their own existing server-filtered routes.
- Admin invitations default to non-admin. Every admin user update requires terminal confirmation or `--yes`, with a warning about session/token revocation and complete team replacement.
- Password setting accepts only a boolean `--set-password` trigger and reads hidden terminal input/piped stdin. Non-secret validation and confirmation precede secret input; shared validation rejects invalid passwords without echo. No credential-bearing output or request-body diagnostics.
- Empty item team overrides are explicit (`--clear-teams`) and distinct from inheritance (`--inherit-teams`); documentation warns they do not bypass creator/project access rules or guarantee privacy. Notification read actions are never invoked by unread checks. Cover promotion delegates image fetch/storage checks to the existing API and rejects task-owned links there.

## Independently executed verification

- `npm ci --ignore-scripts --no-audit --no-fund` in this isolated worktree.
- `npm run typecheck`: all four workspaces passed; CLI typecheck also rerun after final user-handler cleanup.
- `npx vitest run --project cli`: **261 passed**, including **112 new tests** and all 149 pre-existing CLI tests unchanged.
- `npx vitest run web/src/features/cli/skill.test.ts`: **5 passed**.
- `npx vitest run web/src/features/cli/cli.test.tsx web/src/components/cli-update-banner.test.tsx`: **19 passed**.
- `npm run lint`, touched-source Prettier checks and `git diff --check`: passed.
- `npm run build -w cli`: passed; `npm run build -w web` also passed through the normal CLI prebuild. Vite emitted the existing non-blocking large-chunk warning.
- `node scripts/test-cli-distribution.mjs`: passed using real HTTP tarball installation into a temporary prefix, old task/tag/asset compatibility checks, new task filters/notes/rank, directories, notifications/profile actions, exact published skill/guide/coverage equality, and safe HTTP/schema error diagnostics.

All tests above were run by this worker, not merely reported by another worker. No full database-backed server suite, production ACL smoke test or real Blob operation was run: server/auth contracts were not changed. Existing API list caps/CSV filter vocabulary remain limitations. Task notes/assets/subscribers endpoints retain their own 200-row caps; browser-only exceptions remain intentional. Coordinator review, any future versioned release, merge and deployment are outside this branch's authorization.
