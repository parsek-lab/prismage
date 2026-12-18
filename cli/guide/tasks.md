# Tasks

```
tasks create <project-id> --title "..." [--description "..."] [--status todo|doing|blocked|done|archived] [--assignee <user-id>|none] [--due YYYY-MM-DD|none] [--parent <task-id>] [--tag <tag>...]
tasks update <id> [--status ...] [--assignee <user-id>|none] [--due YYYY-MM-DD|none] [--parent <id>|none] [--complete-subtasks] [--archive-subtasks] [--tag <tag>...|--clear-tags] [--clear-description]
tasks subtasks <id> | notes <id> | assets <id> | subscribers <id> | schedule <id>
tasks rank <id> --before <other-task-id>       # or: --last
tasks attach <id> <http-url> --name "..."     # or: --file <path>
tasks move <id> --project <project-id>        # moves subtasks too
tasks delete <id> [--assets delete|leave] [--yes]
tasks subscribe <id> / unsubscribe <id>
```

## Tags

`--tag` on update **replaces the entire tag list**: read the task first and repeat every tag to keep. Omit tag flags to preserve them; `--clear-tags` removes all. Never combine `--tag` and `--clear-tags`. In `tasks list`, repeated `--tag` matches any tag.

## Read-only assignee

- A create or update that would leave the assignee able to read but not write the task answers `409 ASSIGNEE_READ_ONLY` and saves nothing. In a terminal the CLI asks once: `y` raises the task's associated teams to write, `n` saves it read-only, anything else cancels. Without a terminal it exits 6 and never reads stdin; `--yes` never answers it.
- Non-interactive: on update pass `--teams <teamId>:write` for the teams that should write; on create, create unassigned, then `tasks update <id> --assignee <user-id> --teams <teamId>:write`. `409 ACCESS_CHANGED` means permissions changed while answering: run the command again.
- New tasks: normal teams read unless the task is assigned to someone other than the creator; only the creator and private teams write an unassigned task.

## Subtasks and archiving

- `blocked` is an open, non-terminal status: a blocked task is fully editable (fields, notes, assets), can change to and from any status, and is not read-only. It has no reason field: record why it is blocked in a note or the description.
- Closing a parent with open subtasks needs `--complete-subtasks` (or finish them first). Done and archived descendants do not block it; blocked and doing ones do.
- New notes (`notes create`, project or task) are read-only for other people by default: their own team set has the project's teams at `read`, private teams at `write`, and the creator keeps `write`. To let a team edit, `notes update <id> --teams <teamId>:write`; do not assume a teammate can edit a note you created. Existing notes are unchanged. A task's note is also hidden from anyone who cannot read the task (removing a team from the task hides its notes from that team; a note's own set never widens the task's access).
- Archived tasks are read-only: every write to them or their notes/assets fails with `409 TASK_ARCHIVED`; restore with `tasks update <id> --status todo`. An archived task cannot get subtasks (`409 PARENT_ARCHIVED`) or be deleted until restored.
- Archiving a task with subtasks needs `--archive-subtasks` (archives every descendant); otherwise `409 SUBTASKS_ARCHIVE_REQUIRED` and nothing changes.
- `tasks list` hides archived tasks: `--archived` lists only them, `--include-archived` mixes them in (mutually exclusive, not with `--due-soon`). `tasks show`, `tasks subtasks` and `search` always return archived tasks.

## List filters and facets

- Tasks: `--q`, `--status` or `--statuses todo,doing,blocked`, `--hide-done`, `--assignee <user-id>|unassigned`, `--tag`. `--mine` conflicts with `--assignee`; `--include-children` and `--task-project <id>` require `--project`.
- Projects: `--has-open-tasks`, `--has-todo-tasks`, `--has-my-todo-tasks`. `--has-open-tasks` means any status other than done/archived, so it includes blocked tasks; the two todo filters do not.
- Project tabs (`properties list`, `notes list`, `assets project`): `--q`, `--include-children`; notes add `--author <id>` and `--hide-task-items`; assets add `--kind file|link` and `--hide-task-items`.
- Facets: `tasks filter-options [--project <id>]`, `{properties,notes,assets} filter-options <project-id>`, `properties tags --project <id>`.
- `tasks parent-options [--task <id>] [--project <id>]` lists candidate parents (excluding the task, its descendants and archived tasks). It only filters candidates: `--parent` still accepts a readable parent from any project.

## Asset lifecycle

A task or project delete and a task move first read a preview endpoint; never bypass it or send the old body-less request.

- `tasks delete <id>`: with no assets it confirms and deletes as before. With assets and no `--assets`, it fails with a usage error that lists every full asset name and id; pass `--assets delete` (delete them with the task) or `--assets leave` (keep them in the owning project). It prints the inventory and effect, confirms unless `--yes`, then sends the choice with the previewed fingerprint.
- `tasks move <id> --project <dest>`: with assets it prints the destination, "Assets will inherit its permissions" and every affected full name, confirms (a non-TTY run without `--yes` fails), then sends the fingerprint. An asset-free task still moves without a prompt.
- `projects delete <id>`: with assets and no `--assets`, it fails with a usage error listing the free and task-linked groups. `--assets delete` deletes every listed asset with the project; `--assets reassign --project <dest>` transfers assets. Without `--transfer` every free asset transfers and task-linked assets are deleted, mirroring the web default; repeated `--transfer <asset-id>` replaces that selection and must stay inside the previewed inventory. Unselected task-linked assets are deleted: say so before confirming.
- `assets rename <asset-id> --name <name>` changes only the display name; the stored file name in downloads never changes.
- `assets detach <link-id>` removes a task association without deleting the asset, its tags or permissions. `assets unlink` is a deprecated alias for it and accepts `--yes` as a no-op. A project link cannot be removed.
- `assets move <link-id> --project <dest>` fails while the asset has any task association.

Refusals are final: `ASSETS_CONFIRMATION_REQUIRED`, `LIFECYCLE_STALE`, `ASSET_ASSOCIATION_CONFLICT`, `ASSET_TASK_LINKED` and `FORBIDDEN` mean nothing changed. Do not retry a stale confirmation without asking again; show the new preview to the user.

## Other updates

- `assets use-as-cover <link-id>` sets a project-owned external image as cover; task-owned links are rejected.
- `properties update` and `assets tags` support `--clear-tags`. Item updates support `--clear-teams` (empty override, can remove other teams' access) or `--inherit-teams` (restore inheritance).
