# Working on Prismage tasks

## Task handover

Before taking a task over, read its additional notes.

- `prismage tasks show <task-id> --json` → `noteCount` greater than zero means notes exist.
- `prismage tasks notes <task-id> --json` → the task's notes (200-note cap: if results are incomplete, report the limit instead of claiming every note was read). On older CLIs, `prismage notes list <project-id> --json | jq '[.items[] | select(.taskId=="<task-id>")]'` is a capped fallback, not proof that no further notes exist.
- `prismage notes show <note-id> --json` → the body of a note.
- Notes carry maintainer decisions, dependencies and explicit deferrals. Respect them: do not start a deferred task, do not widen its scope, and report what you skipped and why.

## "agent" tag workflow

Tasks meant for agents carry the tag `agent`.

1. List them: `tasks list --project <id> --status todo --tag agent --json`.
2. Read each one and its notes (Task handover above). Respect deferrals and instructions not to start.
3. Set `--status doing` when starting, do the work, report.
4. Do NOT set `done` unless the user or the task instructions say so; leave verification to the user.
5. Re-run the list: new `todo` + `agent` tasks may have appeared. Do not start new tasks if the user asked you to stop.

When an assigned task benefits from being split into phases, create actual subtasks with `--parent <task-id>` and clear instructions for each. Do not replace subtasks with a list of phases in a note.

## Markdown descriptions and notes

Write task descriptions and note bodies in Markdown and keep simple text plain when formatting adds no value: numbered lists for ordered steps, bullet lists for related facts, checklists for tracked items, headings for substantial sections, inline code and fenced code blocks for commands/paths/snippets, links for references, tables only for compact comparisons, blockquotes for quotes. No raw HTML. Formatting must not make notes longer.

## Concise task notes

- Add a note only when it conveys an essential result, decision, blocker or handoff that is not already clear from the task, subtasks or existing notes. No routine start/progress/completion notes.
- Aim for 1–3 short bullets, usually no more than 5 lines total. Keep safety-critical information even when it needs more space.
- Include the result or decision, the key verification actually performed, and any blocker or next step. Distinguish checks you ran from checks reported by a worker.
- Do not repeat task descriptions, assignment metadata, model/effort, supervisor IDs, command lists, logs or earlier summaries. Mention a worker or commit only when needed to locate the work.
- Put necessary technical detail in a separate report and reference its path or link. Keep secrets out of both notes and reports.
- Update an existing note when appropriate instead of appending duplicate summaries.
