# Prismage agent skill: install or update

`<APP_URL>` is the origin this file was downloaded from (for example `https://prismage.example.com`).

The skill (`<APP_URL>/cli/prismage-cli-SKILL.md`) is a short pointer: the full agent guide ships with the CLI and is read with `prismage guide`. Updating the CLI updates the guide; the skill file itself changes only rarely.

1. Install or update the CLI first: `npm install -g <APP_URL>/cli/prismage-cli.tgz`, then check that `prismage guide` prints the guide.
2. Claude Code:

   ```sh
   mkdir -p ~/.claude/skills/prismage-cli
   curl -fsSL <APP_URL>/cli/prismage-cli-SKILL.md -o ~/.claude/skills/prismage-cli/SKILL.md
   ```

3. Other agents that support `SKILL.md`: save the same file in their skills folder (e.g. `.agents/skills/prismage-cli/SKILL.md`). Agents without skills can run `prismage guide` directly.
4. If the existing `SKILL.md` is a symbolic link (for example to a development checkout), do not replace it: report it to the user instead.
5. Restart the agent or reload its skills. Log in to the CLI if needed (`prismage login`, run by the user).

For the profile summary, send `/prismage-cli` on its own. For a specific request, ask directly, for example: "Show me the todo tasks of project <name> and their tags."

## What the guide asks of agents

- Only when the user’s message is exactly `/prismage-cli`, report per profile the counts of unread notifications and overdue, due-soon, todo and doing tasks (`prismage summary --all-profiles --json`, read-only). For any specific request, show only the information requested, without unrelated session-check results.
- Read the task notes before starting (`prismage tasks show <task-id> --json` for `noteCount`, then `prismage tasks notes <task-id> --json` and `prismage notes show <note-id> --json`). Respect decisions and explicit deferrals; report incomplete results rather than assuming every note was read.
- Create actual subtasks with clear instructions when assigned work benefits from phases. Refer to Prismage items by their full name and full UUID.
- Write task descriptions and notes in Markdown, using lists, headings, code and links only where useful.
- Add a note only for an essential result, decision, blocker or handoff not already recorded. Aim for 1–3 short bullets, usually no more than 5 lines; preserve safety-critical details. Do not add routine worker-metadata notes or duplicate logs.
- Distinguish checks actually run from worker-reported checks. Put necessary technical detail in a separate report, reference it, and never include secrets.
