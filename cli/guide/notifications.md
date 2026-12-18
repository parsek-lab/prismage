# Notifications and push

- Counts only (unread notifications and your task counts, every profile): `summary [--all-profiles]`, read-only.
- `notifications list [--unread]`, `notifications show <id>` (never marks it read).
- `notifications read <id>` / `read-all` change read state; `notifications delete <id> --yes` removes only that own notification, never the task, note or project it refers to. Run them only when the user asks; never to check unread counts.
- `notifications prune [--read-older-than <days>] --yes` deletes your own notifications read more than `<days>` days ago (default 7); unread ones are kept. Run it only after the user confirmed it for that profile.
- `notes create --task <id>` notifies the task's existing subscribers (`task_note_added`, push off by default).
- Push: `push preferences show`, then `push preferences update --revision N [--enabled true|false] [--type TYPE=true|false ...]` (write scope). A stale revision is exit 6: show again. `--enabled true` is account consent only; browser permission and device enrollment stay in the web app; `PUSH_UNAVAILABLE` means the server cannot deliver yet. Change push settings only when the user asks.
