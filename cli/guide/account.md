# Account and admin operations

Do not change accounts without explicit authorization.

- `profile update [--name <name>|--clear-name] [--locale en|it] [--theme light|dark|sgajo|system]`.
- Admin: `users invite --email <email> [--admin true|false]`; `users create-service --name <name>` (agent identity: active, no private team; tokens issued by an admin in the web app; JSON shows `isService: true` / `identityKind: "service"`); `users update <id>` (see `--help`).
- `users update` requires confirmation/`--yes`; `--team` replaces all memberships, `--clear-teams` removes them. Admin/status changes revoke sessions/tokens.
- `--set-password` reads a hidden prompt or piped stdin; never pass passwords as arguments or record them in notes.
- Cookie-only token management/device approval, browser login and push device enrollment remain browser-only; never borrow session cookies or bypass scope restrictions.
