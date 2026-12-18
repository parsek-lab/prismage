# 17 — Remove agent users; personal token login in the CLI

Binding: `00-architecture.md`, `16-teams.md`. Status: implemented; the maintainer answered the [open questions](#open-questions).

## Goal

A. Agent users disappear from the product: no `users.is_agent` flag, no admin agent routes, no agent UI, no agent branches in auth, users, teams, tasks, CLI or docs.
B. Migration `0021` deletes existing agent users and the data they own, keeping every non-agent user's data intact. It aborts instead of deleting anything that belongs to a person.
C. Every active user creates a personal token on the existing web Tokens page (`/settings/tokens`, `POST /api/tokens`, `createToken`; already open to every active user, no server change) and signs in to the CLI with it through a no-echo prompt.

Not in scope: new token features (scopes, lifetimes, admin-issued tokens for others), a replacement "bot" concept, deleting the `Robots` team (see Q5), changes to applied migrations `0000`–`0020`.

## Decisions

- D1: the users table keeps no trace of agents. Applied migrations `0018` (adds `is_agent`) and `0020` (seeds `Robots` from `is_agent`) stay unchanged; `server/src/db/teams-migration.test.ts` keeps inserting `is_agent` because it replays migrations up to `0019` only.
- D2: ownership rule for the migration. A row is agent data when its owner column (`created_by`, `uploaded_by`, `actor_id`, `user_id`) is an agent. Agent data is deleted. Person data pointing at an agent through a nullable column is nullified. Person data that the deletion would remove or rewrite through cascades blocks the migration (guard, see Migration step 1).
- D3: audit rows written by agents (`actor_id` = agent) are deleted with them. Audit rows written by people about agents (`user.invite`, `token.create`, `user.update` with `resource_id` = agent id) are kept: `resource_id` has no FK and the audit page does not join users.
- D4: notifications whose `actor_id` is an agent are deleted (they describe agent activity). Notifications whose `resource_id` points at a deleted item are left as they are, matching what `deleteTask`/`deleteNote` already do at runtime.
- D5: the migration does not touch Vercel Blob. Agent file assets leave orphan Blob objects; handling is Q4.
- D6: CLI sign-in with a token stays on the existing command: `prismage login --with-token`. With a terminal on stdin it prompts `Token: ` without echo; with piped stdin it reads stdin as today. No `agent` command. Rationale: one flag already means "sign in with a personal token"; a second command would duplicate it.
- D7: the CLI work reuses commit `f83e093` (branch `feat/cli-agent-login`) by cherry-pick onto the implementation branch, then is generalized in the same task commit.

## Reference map: every column that references `users`

`A` = the set of agent ids (`select id from users where is_agent`).

| Table.column | FK on delete | Rule | Notes |
|---|---|---|---|
| `sessions.user_id` | cascade | delete (cascade) | agents have none normally |
| `api_tokens.user_id` | cascade | delete (cascade) | agent tokens stop working |
| `team_members.user_id` | cascade | delete (cascade) | `Robots` may become empty (Q5) |
| `task_subscribers.user_id` | cascade | delete (cascade) | |
| `notifications.user_id` (recipient) | cascade | delete (cascade) | |
| `notifications.actor_id` | restrict | delete rows with actor in `A` | D4 |
| `audit_log.actor_id` | restrict | delete rows with actor in `A` | D3 |
| `cli_device_requests.user_id` | restrict | delete rows with user in `A` | |
| `tasks.assignee_id` | restrict | nullify when `created_by` not in `A` | person's task survives unassigned; `updated_at` unchanged |
| `tasks.created_by` | restrict | delete agent tasks | cascades `task_subscribers`, `task_assets`; `notes.task_id` → null (note authz does not depend on `task_id`) |
| `notes.created_by` | restrict | delete agent notes | |
| `properties.created_by` | restrict | delete agent properties | |
| `project_assets.created_by` | restrict | delete agent links | `projects.cover_link_id` → null; `task_assets` restrict → guarded |
| `assets.uploaded_by` | restrict | delete agent assets | cascades their `project_assets` → guarded |
| `clients.created_by` | restrict | delete unlinked agent clients | cascade on `project_clients` → guarded |
| `item_teams` (polymorphic, no FK) | — | delete rows for every deleted task/note/property/link | same as `deleteItemTeamsFor` |
| project owner, `project_members`, `shares` | — | none | removed by tasks 10/11/16; no longer exist |
| `teams`, `project_teams`, `settings`, `projects` | — | none | no user reference |

## Migration

Edit `server/src/db/schema/auth.ts` (remove `isAgent` and the `users_agent_not_admin` check), run `npm run db:generate`; drizzle writes `drizzle/0021_<name>.sql` with `DROP CONSTRAINT` and `DROP COLUMN`. Prepend the hand-written block below, marked `-- HAND-WRITTEN`, as in `0020`. Each statement ends with `--> statement-breakpoint`. The drizzle migrator runs migrations in one transaction, so a guard exception rolls everything back (NOT VERIFIED: the implementer confirms it on the installed `drizzle-orm` and states it in the report; if it is not transactional, stop and report: a partial run must not be possible).

Exact order:

```sql
-- HAND-WRITTEN: remove agent users (task 17). Keep in this order.
-- 1. Guard: never delete or rewrite people's data through cascades.
DO $$
DECLARE
  person_links int;
  person_attachments int;
  linked_clients int;
BEGIN
  SELECT count(*) INTO person_links
    FROM project_assets pa JOIN assets a ON a.id = pa.asset_id
    WHERE a.uploaded_by IN (SELECT id FROM users WHERE is_agent)
      AND pa.created_by NOT IN (SELECT id FROM users WHERE is_agent);
  SELECT count(*) INTO person_attachments
    FROM task_assets ta
    JOIN tasks t ON t.id = ta.task_id
    JOIN project_assets pa ON pa.id = ta.link_id
    JOIN assets a ON a.id = pa.asset_id
    WHERE t.created_by NOT IN (SELECT id FROM users WHERE is_agent)
      AND (pa.created_by IN (SELECT id FROM users WHERE is_agent)
        OR a.uploaded_by IN (SELECT id FROM users WHERE is_agent));
  SELECT count(*) INTO linked_clients
    FROM clients c
    WHERE c.created_by IN (SELECT id FROM users WHERE is_agent)
      AND EXISTS (SELECT 1 FROM project_clients pc WHERE pc.client_id = c.id);
  IF person_links + person_attachments + linked_clients > 0 THEN
    RAISE EXCEPTION 'Agent removal blocked: % people links to agent assets, % attachments on people tasks, % agent clients linked to projects',
      person_links, person_attachments, linked_clients;
  END IF;
END $$;
-- 2. People's tasks assigned to agents become unassigned.
UPDATE tasks SET assignee_id = NULL
  WHERE assignee_id IN (SELECT id FROM users WHERE is_agent)
    AND created_by NOT IN (SELECT id FROM users WHERE is_agent);
-- 3. Restrict FKs on activity rows.
DELETE FROM notifications WHERE actor_id IN (SELECT id FROM users WHERE is_agent);
DELETE FROM audit_log WHERE actor_id IN (SELECT id FROM users WHERE is_agent);
DELETE FROM cli_device_requests WHERE user_id IN (SELECT id FROM users WHERE is_agent);
-- 4. Agent tasks (cascades task_subscribers, task_assets; notes.task_id -> null).
DELETE FROM item_teams WHERE resource_type = 'task'
  AND resource_id IN (SELECT id FROM tasks WHERE created_by IN (SELECT id FROM users WHERE is_agent));
DELETE FROM tasks WHERE created_by IN (SELECT id FROM users WHERE is_agent);
-- 5. Agent notes and properties.
DELETE FROM item_teams WHERE resource_type = 'note'
  AND resource_id IN (SELECT id FROM notes WHERE created_by IN (SELECT id FROM users WHERE is_agent));
DELETE FROM notes WHERE created_by IN (SELECT id FROM users WHERE is_agent);
DELETE FROM item_teams WHERE resource_type = 'property'
  AND resource_id IN (SELECT id FROM properties WHERE created_by IN (SELECT id FROM users WHERE is_agent));
DELETE FROM properties WHERE created_by IN (SELECT id FROM users WHERE is_agent);
-- 6. Agent asset links and links to agent assets (projects.cover_link_id -> null).
DELETE FROM item_teams WHERE resource_type = 'asset_link'
  AND resource_id IN (SELECT pa.id FROM project_assets pa JOIN assets a ON a.id = pa.asset_id
    WHERE pa.created_by IN (SELECT id FROM users WHERE is_agent)
       OR a.uploaded_by IN (SELECT id FROM users WHERE is_agent));
DELETE FROM project_assets pa USING assets a
  WHERE a.id = pa.asset_id
    AND (pa.created_by IN (SELECT id FROM users WHERE is_agent)
      OR a.uploaded_by IN (SELECT id FROM users WHERE is_agent));
DELETE FROM assets WHERE uploaded_by IN (SELECT id FROM users WHERE is_agent);
-- 7. Agent clients (the guard ensured none is linked to a project).
DELETE FROM clients WHERE created_by IN (SELECT id FROM users WHERE is_agent);
-- 8. Agents (cascades sessions, api_tokens, team_members, task_subscribers, notifications as recipient).
DELETE FROM users WHERE is_agent;
-- generated by drizzle below:
ALTER TABLE "users" DROP CONSTRAINT "users_agent_not_admin";
ALTER TABLE "users" DROP COLUMN "is_agent";
```

Notes:
- Step 2 must precede step 4: a person's task assigned to an agent is not agent data.
- Step 4 must precede step 6: agent tasks' `task_assets` rows (cascade) otherwise block link deletion (restrict).
- Read-only pre-check for the maintainer before migrating `prismage_stable` or production: the three `SELECT count(*)` queries of step 1, plus `SELECT blob_pathname FROM assets WHERE uploaded_by IN (SELECT id FROM users WHERE is_agent) AND blob_pathname IS NOT NULL` (Q4). Put them in the task report, not in the repo.
- Migrating `prismage_stable` follows the `AGENTS.md` rule: stop and ask first.

## Files in scope

Server:
- `server/src/db/schema/auth.ts` — drop `isAgent`, its comment and check.
- `drizzle/0021_*.sql`, `drizzle/meta/0021_snapshot.json`, `drizzle/meta/_journal.json` — generated plus hand-written block.
- `server/src/services/users.ts` — remove `createAgent`, `createAgentToken`, `isAgent` in `publicUserDto`/`userDto`, the agent check in `updateUser` (line ~147) and `!old.isAgent` in the status rule (re-enable → `invited` when `lastLoginAt` is null, `active` otherwise). Drop now-unused imports (`randomUUID`, `createToken` if unused).
- `server/src/routes/users.ts` — remove `/api/admin/agents` routes, their `cookieOnly` uses and imports.
- `server/src/services/auth.ts` — remove the agent block in Google login.
- `server/src/services/password-login.ts` — remove `user.isAgent` from the failure condition.
- `server/src/db/set-password.ts` — remove the `isAgent` filter.
- `server/src/agents.test.ts` — delete; move the assertions still meaningful for people (see Tests) into existing files.
- `server/src/auth.test.ts`, `server/src/user-edit.test.ts` — drop `isAgent` keys and the agent case.
- New `server/src/db/remove-agents-migration.test.ts` (pattern of `teams-migration.test.ts`).

Shared: `shared/src/auth.ts` — remove `createAgentSchema`, `isAgent` from `publicUserSchema` and `userSchema` (`directoryUserSchema` follows).

Web:
- Delete `web/src/features/users/agent-dialog.tsx`, `web/src/components/agent-badge.tsx`.
- `web/src/features/users/users-page.tsx`, `edit-user-dialog.tsx`, `web/src/features/teams/teams-page.tsx`, `web/src/features/tasks/task-sheet.tsx`, `tasks-tab.tsx` — remove agent badge/dialog/menu item and `isAgent` branches; email and admin controls render for every user.
- `web/src/i18n/locales/en/users.json` (`newAgent`, `agentName`, `createAgent`, `agentToken`, `agentTokenHelp`), `common.json` (`agent`) — remove keys. Only `en` exists.
- Fixtures with `isAgent`: `users-page.test.tsx`, `teams-page.test.tsx`, `tasks-page.test.tsx`, `task-sheet.test.tsx`, `cli.test.tsx`, `notification-bell.test.tsx`, `assets.test.tsx`, `project-admin-actions.test.tsx`.

CLI (after cherry-picking `f83e093`):
- `cli/src/context.ts` — keep `IO.secret` from the commit.
- `cli/src/commands/auth.ts` — drop the `agent` parameter; `--with-token` uses `io.isTTY ? io.secret('Token: ') : io.stdin()`. Keep the commit's `Signed in as ${name ?? email}` change (add the trailing period back for consistency with other messages).
- `cli/src/run.ts` — remove the `agent` command, its URL-check exception and help line; help line becomes `login [--scope read|write] [--days 1..365] [--with-token] [--no-browser]` (unchanged) and the footer `Token input: login --with-token prompts without echo, or reads piped stdin. Never pass tokens as arguments.`
- `cli/src/completion.ts` — remove `agent` (the commit adds it; net: unchanged from `main`).
- Fixtures: `cli/src/cli.test.ts`, `commands/assets.test.ts`, `collaboration.test.ts`, `search.test.ts`, `task-features.test.ts` — keep the `secret` stub from the commit, drop `isAgent`.

Docs:
- `docs/cli/AGENT.md` — delete.
- `docs/cli/INSTALL.md` — remove "Agent users"; in the login section document: create a token on **Settings → Tokens**, run `prismage login --url <APP_URL> --with-token` and paste it at the prompt; piped stdin still works; `PRISMAGE_URL`/`PRISMAGE_TOKEN` still work for CI.
- `docs/specs/16-teams.md` — note that task 17 removed agent users (keep the historical `Robots` sentence, marked as history). `docs/PLAN.md` — add phase 17 and a Decisions line: "Task 17 removes agent users; every user signs in to the CLI with a personal token." `00-architecture.md` has no agent text; no change.
- Do not edit `docs/specs/REVIEW*.md` (history; their "agent" means coding agents).

## Interfaces

- Removed: `POST /api/admin/agents`, `POST /api/admin/agents/:id/tokens` → generic JSON 404 from Hono.
- `PublicUser`, `DirectoryUser`, `User` lose `isAgent`. Responses whitelist through zod `parse`, so the field disappears everywhere (tasks, notes, assets, teams, notifications, users).
- `PATCH /api/admin/users/:id` no longer has the agent `400`. Re-enabling a never-logged-in user gives `invited`.
- CLI:
  - `prismage login --url <origin> --with-token` with TTY stdin: prompt `Token: ` on stderr, no echo, newline after input.
  - `prismage login --with-token < token.txt`: unchanged.
  - `prismage agent login` → `Unknown command. Run prismage --help.` (exit 2, existing path).

## Error handling

- Migration guard: `RAISE EXCEPTION` with the three counts; migration aborts and rolls back; nothing is deleted. Maintainer resolves per the open questions.
- CLI token format check (`/^pmg_[A-Za-z0-9_-]{43}$/`): prompt → `Invalid token.`; piped → `Expected a token on stdin.` (existing); exit 2 like today's usage errors (keep whatever `CliError` default the branch uses; do not change exit codes).
- Valid format, rejected by `/api/auth/me` → existing 401 path, exit 3, nothing saved.
- Empty prompt input → same as invalid format. Ctrl-C → readline closes, process exits non-zero, nothing saved, terminal echo restored (`finally` already closes the interface).
- Tokens never reach stdout/stderr, `--json` output or `--verbose` logs (existing guarantees; keep the commit's `client.lastJson = undefined`).

## Tests

Server (Vitest, `DATABASE_URL_TEST`):
- `remove-agents-migration.test.ts`: in a fresh schema, apply `0000`–`0020`, seed one person, one admin, one agent, then:
  1. Happy path: agent owns a task (with a person's note attached, a person subscriber, a team override), a note, a property, an uploaded file asset linked by the agent, a link to a person's asset, an unlinked client, an audit row, a notification to a person, a session, a token, a device request; a person's task is assigned to the agent; a project cover is the agent's link. Apply `0021`. Expect: no agent rows anywhere, no `item_teams` rows for deleted items, the person's note survives with `task_id` null, the person's task survives with `assignee_id` null, the person's asset survives, cover is null, audit rows by people about the agent survive, `is_agent` column and constraint gone.
  2. Guard: one case each (person links an agent asset; person's task attaches an agent link; agent client linked to a project) → `0021` throws `Agent removal blocked` and every seeded row is unchanged.
- `auth.test.ts`: public user DTO key set without `isAgent`; `POST /api/admin/agents` → 404.
- `user-edit.test.ts`: replace the agent case with "re-enable a never-logged-in user gives invited".
- `agents.test.ts` assertions worth keeping move to existing token tests: a person's own write token can call the API, a disabled user's tokens stop working (keep only if not already covered; check before adding).
- Existing token tests already cover `POST /api/tokens` for non-admin users; add one only if missing.

Web (Vitest + Testing Library):
- `users-page.test.tsx`: no **New agent** button; email and admin checkbox render for every user. Remove the agent test.
- Updated fixtures compile without `isAgent`; `npm run lint` (`i18next/no-literal-string`) passes.

CLI (Vitest):
- `cli.test.ts`: replace the commit's `agent login` test with `login --with-token` + `io.isTTY = true`: `io.secret` called with `Token: `, token saved, never printed; invalid input → `Invalid token.`, nothing saved; `io.isTTY = false` keeps stdin behavior (existing test).
- `agent login` → unknown command.
- Rename the "runs agent commands from the environment alone" test to "runs commands from PRISMAGE_URL/PRISMAGE_TOKEN alone"; assertions unchanged.
- Help text snapshot/assertions, if any, updated; `completion bash` output has no `agent`.

E2E (Playwright): no agent flow exists in `e2e/`; no new spec. Run the existing suite.

## Implementation steps

1. Answer the open questions; update this spec if answers change the SQL.
2. `git switch -c feat/remove-agents main`.
3. `git cherry-pick --no-commit f83e093`; resolve conflicts if any (`git diff a80b2d5 main -- cli/` is empty today, so none expected).
4. Generalize the CLI, then server, shared, web, docs as listed.
5. Edit schema, `npm run db:generate`, prepend the hand-written block.
6. `npm run typecheck && npm run lint && npm test && npm run build`, then Playwright.
7. One commit `feat(users): remove agent users; token login for everyone in the CLI`. Do not push. `feat/cli-agent-login` (local and `origin`) is left alone (Q6).

## Acceptance criteria

1. `grep -rniE "is_agent|isAgent|AgentBadge|AgentDialog|createAgent|admin/agents" server shared web cli docs --exclude-dir=node_modules` matches only `drizzle/0018_*`, `drizzle/0020_*`, `drizzle/0021_*`, `drizzle/meta/*`, `teams-migration.test.ts`, `remove-agents-migration.test.ts` and history notes in `docs/specs/16-teams.md`.
2. `docs/cli/AGENT.md` deleted; INSTALL.md documents prompt-based token login.
3. Migration `0021` deletes agents and their data per the reference map, keeps every person's rows (tests 1–2), and aborts on the guard.
4. Any active user creates a token on Settings → Tokens and signs in with `prismage login --with-token` at a prompt with no echo; `whoami` shows them.
5. Piped `--with-token`, device login and `PRISMAGE_TOKEN` keep working.
6. Standard checks and Playwright pass; summary lines in the report.
7. `prismage-stable` and its database untouched by the worker.

## Open questions

Answered by the maintainer: existing agent data does not matter.

- Q1 — Answer: no blocking check. People's links to agent-uploaded assets are deleted together with the assets.
- Q2 — Answer: no blocking check. Attachments on people's tasks that point at agent links or agent-uploaded assets are deleted (`task_assets` rows only; the tasks stay).
- Q3 — Answer: no blocking check. Every agent-created client is deleted, with its project links (`project_clients` cascade).
- Q4 — Answer: no Blob cleanup script; the migration does not touch Blob. Orphan objects are accepted.
- Q5 — Answer: keep the `Robots` team.
- Q6 — Answer: do not delete `feat/cli-agent-login`.
- Q7 — Answer: confirmed. Audit rows and notifications authored by agents are deleted.

Consequence for the SQL: the Migration step 1 guard (`DO $$ ... RAISE EXCEPTION`) is dropped; the implemented `0021` instead deletes the rows the guard would have blocked on (attachments before step 4, with the links). The guard tests and the "aborts on the guard" criterion no longer apply; the migration test covers the deletion of those rows.
