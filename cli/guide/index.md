# Prismage CLI agent guide

Matches this installed CLI. `prismage --help` lists every command and flag; check it before using one not described here.

Topics (`prismage guide <topic>`):

- `workflow` — task handover, the "agent" tag workflow, Markdown and concise notes. Read it before working on tasks.
- `tasks` — task commands, subtasks, archiving, tags, list filters and facets.
- `notifications` — notifications and push preferences.
- `encryption` — encrypted project properties.
- `account` — profile, users and admin operations.

## Conventions

- Always pass `--json` and parse the output; never scrape the human format. Lists come back as `{"items":[...]}`.
- Ids are UUIDs. Whenever referring to a Prismage item, include its full name and full UUID; never abbreviate either.
- Profiles: if `prismage config list --json` shows more than one profile and the user has not named one, ask which to use (show each name and URL, mark the current one) before running any other command. Then pass `--profile <name>` on every call. Never run `config use`: it changes the default profile for other sessions and agents.
- Never pass tokens as arguments. Do not run `login`/`logout`; ask the user.
- Destructive commands (`delete`, and the `projects delete` choices) need `--yes` or an explicit terminal confirmation: run them only when the user asked. `assets detach` is non-destructive and never needs `--yes`; `assets unlink` is a deprecated alias of it.
- A `read`-scope token cannot write (403 `INSUFFICIENT_SCOPE`); report it, do not work around it. Never substitute broader queries to work around access failures.
- `VERSION_MISMATCH` on stderr: the CLI and server releases differ; tell the user to run `prismage update` (it installs the matching CLI from the current profile's server).

## Skill command: profile summary

Run this only when the user’s message is exactly `/prismage-cli`, every time, before any other session checks. It is read-only and the only command that reads every profile; it does not change which profile you work with.

1. `prismage summary --all-profiles --json` → one entry per profile, with `counts`: `unreadNotifications`, `overdue`, `dueSoon`, `todo`, `doing` (tasks assigned to that profile's user).
2. Report one line per profile, labelling what each count refers to, in this form (translated to the user's language): `<name> (<URL>) — Notifications: N unread · Tasks: N overdue, N due soon, N todo, N doing`. Do not list or open the items unless the user asks.
3. Entries with `ok: false`: report `error.code` (`UNAUTHENTICATED` → the user must log in to that profile) and continue with the others.

## Session checks for specific requests

For any specific request, show only the information requested. Do not include unrelated results from session checks, even on the first use of the session.

1. Profile: `prismage config list --json`. One profile → use it; several and none named by the user → ask (see Conventions).
2. When you need the current user’s ID (for example, for `--assignee`), get `id` from `prismage whoami --json`.
3. When asked for overdue or due-soon tasks, use `prismage tasks list --mine --due-soon --json`. `--due-soon` = has a due date, not `done`/`archived`, `dueDate` <= today (server UTC) + 2 days. Split by `dueDate`: `< today` → overdue, otherwise due soon.

## Finding ids

- Projects: `prismage projects list --q <text> --json`; detail `projects show <id>`.
- Tasks: `tasks list --project <id> --json`; `tasks show <id>`; free text `search <text> --json`.
- Users: `whoami` for yourself; `users directory --json` / `users mentionable --json` (server-filtered); `tasks assignees <project-id> --json` for eligible assignees. `users list` is admin-only.
- Teams: `teams list [--mine] --json`. A private team keeps the stored `name` `__private__` and carries a display-only `ownerName`; other users' private teams stay hidden and no command looks owners up.
- Project tabs: `notes list <project-id>`, `properties list <project-id>`, `assets project <project-id>`; `assets upload <project-id> <file>`, `assets add-link <project-id> <url> --name "..."`, `assets download <asset-id> <path>`, `assets rename <asset-id> --name <name>`, `assets detach <link-id>`.

## Example: todo tasks of a project with their tags

`projects list --q <name> --json` → `id`; then `tasks list --project <id> --status todo --json | jq '[.items[] | {id,title,tags}]'`. Report title, id and tags.

## Pitfalls

- `--due` / `--assignee` accept `none` to clear; omitting a flag leaves the field unchanged.
- Dates are `YYYY-MM-DD`; "today" is server UTC.
- `tasks list` without `--mine` lists all visible tasks, not just yours.
