---
name: prismage-cli
description: Use the Prismage CLI (`prismage`) to read and manage projects, tasks, subtasks, notes, properties, assets and teams, and to report overdue / due-soon tasks and unread notifications. Use when asked to work on Prismage tasks, run the tasks tagged "agent" in a project, or check what is pending.
---

# Prismage CLI

The full guide ships with the installed CLI, so it always matches its version:

1. Run `prismage guide` and follow it, subject to the reporting rules below.
   Show the profile summary (unread notification and task counts) only when the user’s message is exactly `/prismage-cli`. On each such invocation, run the guide’s "Skill command: profile summary" step (`prismage summary --all-profiles --json`) and report the result. For any specific request, show only the information requested. Do not include unrelated results from session checks, even on the first use of the session.
2. Before working on tasks run `prismage guide workflow`; load other topics (`prismage guide <topic>`) only when needed.

If `prismage guide` is unknown, the installed CLI is too old: tell the user to install the server's matching CLI from `<APP_URL>/cli/prismage-cli.tgz` and stop.

When the user asks to add a task or subtask without saying who to assign it to, assign it to the owner of the profile in use: get their id with `prismage whoami --json` (field `id`, same `--profile` as the create command) and pass `--assignee <id>`. Use `--assignee none` only if the user asks for no assignee.

Notes you create are read-only for other people by default (you keep write), and a task's notes are visible only to people who can read the task; to let a team edit one, run `prismage notes update <id> --teams <teamId>:write` (details: `prismage guide tasks`).

Always, even without the guide: never pass tokens or passwords as arguments; do not run `login`/`logout`; run destructive commands (`--yes`) and `--decrypt` only when the user asked.
