# Historical evidence: agent users and API-key authentication

Read-only audit for task "Agent user: historical audit and authentication
specification" (`fedde539-4f6f-4901-a557-1e7fb6c37944`). Corrected after
coordinator review `b75533b7-9a2e-4fac-b3d0-7c3f56bddc83`. Evidence gathered
with `git log -S/-G`, `git show`, `git show <rev>:<path>` and tracked docs.
First written at local `main` `1d10e6b`, re-verified at `eae313c`
(`git diff --stat 1d10e6b..eae313c` touches only `web/src/features/dashboard/*`).
No historical branch was revived, no historical file checked out or
cherry-picked, no historical code run, no `.env`/credential/production data
read. No secret value is reproduced.

Conclusion up front: the feature existed, was implemented in one commit
`77fcb7c` and removed about **26 hours later** in `89d6969` (2026-11-07
00:38:30 +0100 → 2026-11-08 02:50:48 +0100). The removal rationale is
**NOT VERIFIED**: no recorded incident, defect or deprecation reason exists;
only a product goal. Any security reading is inference.

## 1. Timeline (source-backed)

| Commit | Date (author, +0100) | Subject | Role |
| ------ | -------------------- | ------- | ---- |
| `77fcb7c` | 2026-11-07 00:38:30 | feat(users): agent users with admin-issued tokens | introduction; commit body empty |
| `7ad4830` | 2026-11-07 | feat(teams): team-based access for projects and items | adapted agent tests and UI to teams; one-line `docs/cli/AGENT.md` edit |
| `43783b8` | 2026-11-08 02:35:54 | docs(specs): add task 17 spec to remove agent users and generalize CLI token login | removal spec |
| `89d6969` | 2026-11-08 02:50:48 | feat(users): remove agent users; token login for everyone in the CLI | removal implementation + `drizzle/0021_stiff_sue_storm.sql` |
| `f83e093` | (branch `feat/cli-agent-login`, later merged) | feat(cli): agent login prompts for a token without echo | echo-less `login --with-token`; generalized in `89d6969` |
| `997d85d` | — | Merge branch `feat/remove-agents` | integration |

Elapsed introduction→removal: 1 day, 2 hours, 12 minutes (26 h 12 m), not
"eleven days". `git log -S"is_agent"` returns exactly these commits; no
earlier API-key or service-account implementation exists (`api_key`, `apiKey`,
`X-API-Key`, `serviceAccount`, "service account": no hits).

## 2. What the removed implementation did (evidence)

From `git show 77fcb7c`:

- `server/src/db/schema/auth.ts`: `users.is_agent` boolean `not null default
  false`, check `users_agent_not_admin`
  (`not (is_agent and is_admin)`), migration
  `drizzle/0018_dusty_steve_rogers.sql`.
- `server/src/routes/users.ts`: `POST /api/admin/agents` and
  `POST /api/admin/agents/:id/tokens`, both `cookieOnly` + `requireAdmin`;
  bodies `createAgentSchema` (`{ name }`) and `createTokenSchema`.
- `server/src/services/users.ts`: `createAgent` inserts
  `email = agent-<uuid>@agents.invalid`, `is_agent = true`,
  `status = 'active'`, audit `user.invite`; `createAgentToken` locks the row,
  404 for a non-agent, 409 for a disabled agent, then `createToken(tx,
  agentId, input, actorId)`.
- `server/src/services/tokens.ts`: `createToken` gained `actorId`; audit
  `auth.token_create` records `ids: [ownerId]` for admin-issued tokens (ids
  only, never the token).
- `server/src/services/auth.ts`: Google login rejected agents with
  `not_invited`. `server/src/services/password-login.ts`: agents always fail.
  `server/src/db/set-password.ts`: agent rows excluded (the maintenance script
  was already guarded in the introduction commit).
- `shared/src/auth.ts`: `createAgentSchema`; `isAgent` added to
  `publicUserSchema`, `directoryUserSchema`, `userSchema`.
- Web: `web/src/components/agent-badge.tsx` (an "Agent" `Badge`) and
  `web/src/features/users/agent-dialog.tsx`; badge rendered in the Users page
  (`users-page.tsx`), and in the assignee selectors of
  `web/src/features/tasks/task-sheet.tsx` and `tasks-tab.tsx`; agent branches
  in the teams page and i18n keys.
- CLI: `docs/cli/AGENT.md` (agent instructions, token via
  `PRISMAGE_URL`/`PRISMAGE_TOKEN`, never printed). `f83e093` added the
  echo-less prompt and an `agent` command; `89d6969` removed the command and
  kept the prompt.
- Tests: `server/src/agents.test.ts` (427 lines, ~10 `it` cases) covering
  creation, token issuance, permission behaviour and login rejections; deleted
  in `89d6969`. `server/src/db/remove-agents-migration.test.ts` tests the
  removal migration.

Correction to the previous revision: the old feature **did** have a visible
"Agent" marker, but only on the admin Users page and in assignee dropdowns; it
was not shown on task/note attribution surfaces (`createdBy`, note author,
notification actor, asset uploader). The earlier claim that it had "no visible
identity marker in actor surfaces beyond a badge added later" was imprecise;
the accurate statement is "no attribution-surface marker, and a badge limited
to admin/assignee UI". The new specification requires the badge on actor
attributions (A4).

The old credential was **not** a distinct API-key mechanism: it reused the
same `api_tokens` bearer token (`pmg_…`, SHA-256 at rest, read/write scope,
expiry, one-time reveal) minted by an admin for an `is_agent` identity. The
removed feature was an identity, not a second credential type.

## 3. What the removal did

`docs/specs/17-remove-agents.md` and `drizzle/0021_stiff_sue_storm.sql`:

- Dropped `is_agent`, its check, the admin agent routes, agent branches in
  auth/users/teams/tasks, the agent UI (`AgentBadge`, `AgentDialog`), i18n keys
  and `docs/cli/AGENT.md`.
- Deleted agent users and their data: agent tasks, notes, properties, links and
  uploaded assets, unlinked agent clients, agent audit rows and notifications,
  device requests, sessions and tokens; people's tasks assigned to agents
  became unassigned; person links/attachments pointing at agent assets were
  deleted. The maintainer explicitly accepted this data loss (spec 17 "Open
  questions", answered).
- Kept the historical migrations `0018`/`0020` unchanged and kept the seeded
  `Robots` team.
- Generalized the CLI prompt to `login --with-token` for every user and removed
  the `agent` command.

`docs/specs/16-teams.md` states "Production starts empty, so the seeded teams
are harmless there". That is a plan statement in the spec, not an
independently verified database fact; this audit did not connect to any
database.

## 4. Removal rationale

**Found evidence:** the only recorded reason is the product goal in spec 17:

- Goal A: "Agent users disappear from the product: no `users.is_agent` flag,
  no admin agent routes, no agent UI, no agent branches in auth, users, teams,
  tasks, CLI or docs."
- Goal C: "Every active user creates a personal token … and signs in to the CLI
  with it."
- `docs/PLAN.md`: "Task 17 removes agent users; every user signs in to the CLI
  with a personal token."

**Not found:** no security incident, exploit note, defect, deprecation or
performance reason appears in commits, specs, `docs/PLAN.md`,
`docs/specs/16-teams.md`, or the Prismage project notes searched. Commit
bodies `77fcb7c`, `43783b8`, `89d6969` are empty. The `Robots` team was kept
rather than cleaned; that is a weak argument against incident-driven removal,
not proof.

**Inferred (not verified):** simplification of the access model (teams
replaced project members and item shares), avoiding a placeholder-email user
class with an admin-only credential path, and consolidation on personal
tokens. These read the spec; they are not recorded reasons.

## 5. Why the old design must not be revived as-is

Not because the old code was proven unsafe, but because the current contracts
changed and the old design has properties the new specification does not want:

1. It relied on project membership as it existed before teams; today ACL is
   team-based (`project_teams`), and an identity must be granted through teams
   like any user.
2. Its marker appeared only in admin Users and assignee dropdowns, not on
   attribution surfaces; actor attribution could be mistaken for a person.
3. Admin-issued tokens existed only through `cookieOnly` routes; a
   reimplementation must keep the no-bearer-issuance boundary and one-time
   reveal.
4. It created users with placeholder emails and had to reject Google/password
   login explicitly. That remains necessary, including the maintenance
   `set-password` script (the introduction commit already filtered it; the
   new plan keeps and extends such guards).
5. Its removal deleted agent-owned data through cascades. The new plan is
   deactivation-only (A6): no deletion path, no reference-map surprises.

## 6. Evidence limits

- Historical `.env` files, secrets, credentials and databases were not read; no
  old credential value is reported. If a credential had appeared in historical
  code, this document would report a potential secret incident without the
  value; none was found in the inspected non-secret application source.
- No historical branch was checked out, no historical code executed, and the
  old implementation was not tested.
- `docs/specs/17-remove-agents.md` records intent and implemented steps; it
  does not prove runtime behaviour at the time.
- Whether the removal prevented an actual security issue is **NOT VERIFIED**;
  this report does not claim it did.
