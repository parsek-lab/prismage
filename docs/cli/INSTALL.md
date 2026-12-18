# Prismage CLI

## Requirements and installation

An **active account** is required. Every active user can create tokens, approve devices and use the CLI. Administrative commands require the admin flag; web admin mode does not affect CLI/API permissions.

Check `node --version` and `npm --version`. Node.js **22 or newer** is required. Download a supported LTS installer from <https://nodejs.org/> for Windows or macOS; on Linux use the official downloads or your administrator's approved Node distribution. Reopen the terminal after installing.

Replace `<APP_URL>` below with your Prismage origin, including `https://` and without a trailing slash or `/api`. The app's `/cli` page provides the exact install command and download for that instance.

```sh
npm install -g <APP_URL>/cli/prismage-cli.tgz
prismage --version
```

Update: from 0.14.0 run `prismage update [--profile <name>]`, which runs the same `npm install -g` with that profile's URL (npm output on stderr; `--json` prints `{"updated":true,"tarball":"..."}`); older CLIs need the install command above. Uninstall: `npm uninstall -g prismage-cli`. Do not use elevated privileges just to fix npm's global prefix: use a user-owned npm prefix or Node installation.

## First login

```sh
prismage login --url <APP_URL>
```

The CLI prints an eight-letter device code and opens `/cli/activate`. Sign in with Google if needed; the request survives the redirect. Check the client name and request time. Choose the scope and lifetime, type the code shown in your terminal, and approve. Return to the terminal; the CLI saves the token privately. Deny any request you did not initiate.

Two options (both shown on the app's `/cli` page):

- **Read** (default, 90 days): `prismage login --url <APP_URL>`. Lists and reads; cannot change anything.
- **Write** (here 30 days): `prismage login --url <APP_URL> --scope write --days 30`. Can change data with your permissions; use it only when needed.

Check the login with `prismage projects list`.

Use `--no-browser` on a headless machine and open the printed URL on another machine. Requests expire after ten minutes; start again if necessary. The CLI polls every five seconds and slows down when instructed.

### Token login

Every active user can create a token in the web user menu → **API tokens** (`/settings/tokens`). Then:

```sh
prismage login --url <APP_URL> --with-token
```

Paste the token at the `Token: ` prompt; it is not echoed. With piped stdin the token is read from stdin instead (headless machines and scripts). Copy it once into a private temporary file, then:

```sh
chmod 600 token.txt
prismage login --url <APP_URL> --with-token < token.txt
```

PowerShell: `Get-Content -Raw token.txt | prismage login --url <APP_URL> --with-token`.

Delete the temporary token file after login. Never paste tokens into command arguments, source control, chat or shell history. `--with-token` takes no argument: it prompts on a terminal and reads stdin otherwise. Login never prints a token, including with `--json`.

## Scope, expiry and revocation

Read tokens permit GET/HEAD only; write tokens permit actions allowed by your current admin flag and project permissions. Maximum lifetime: 365 days. There is no refresh token. Expired or revoked credentials require a new login.

List/revoke your tokens in **API tokens**. Admins can list/revoke tokens through the session-only user-token API. Changing the admin flag or disabling an account revokes its tokens immediately in the same transaction as its sessions. The CLI never grants permissions beyond the web UI.

`prismage logout` calls the bearer-only `/api/cli/logout` endpoint. This explicit exception lets both read and write tokens revoke **only themselves**. After successful revocation, the matching local token is removed. If the server cannot be reached, logout fails rather than pretending revocation succeeded. Environment variables must be unset separately in your shell.

## Configuration and scripts

Config path:

- Linux/macOS: `$XDG_CONFIG_HOME/prismage/config.json`, otherwise `~/.config/prismage/config.json`.
- Windows: `%APPDATA%\prismage\config.json`.

On POSIX the directory is mode 0700 and file 0600. The CLI refuses config files readable by other users; fix with `chmod 600 <config-path>`. Keep the directory private too.

```json
{
  "current": "default",
  "profiles": {
    "default": { "url": "https://your-instance.example", "email": "you@example.com" }
  }
}
```

Login adds the secret `token` field; it is intentionally absent from this example and from `config list` output.

```sh
prismage --profile development config set-url http://localhost:5174
prismage --profile development login --scope write
prismage config use development
prismage config list
```

`--profile <name>` selects a profile without changing the current one. Changing a profile URL clears its old credential. Overriding the URL does not silently send a saved credential to a different origin.

`PRISMAGE_URL` and `PRISMAGE_TOKEN` override the file (and the URL environment override takes priority over `--url`). Inject the token through your CI secret store, not a literal command. URLs must be HTTPS except HTTP on `localhost`, `127.0.0.1` or `[::1]`. Redirects are not followed with bearer credentials. Custom TLS and proxy support is whatever Node's fetch provides; never disable certificate verification.

### Environment-only use

`PRISMAGE_URL` and `PRISMAGE_TOKEN` need no `prismage login` and no config file; use them for CI and scripts.

Global flags: `--json`, `--profile`, `--url`, `--verbose`, `--help`, `--version`. JSON commands emit exactly the API JSON on stdout; warnings go to stderr, and API errors emit an error envelope on stderr. Login and configuration commands intentionally do not expose credential-bearing API responses. `--verbose` logs method/path/status only, never headers. Human output is plain aligned tables or key/value blocks, with no color or terminal escape sequences from data.

Exit codes: 0 success; 1 generic/network failure; 2 usage/confirmation; 3 unauthenticated (401); 4 forbidden (403); 5 not found (404); 6 conflict/validation (409/400).

Destructive operations require confirmation. Non-interactive scripts must supply `--yes`.

## Projects, teams and directories

Copy UUIDs using **Copy ID** on web project details, property rows or admin user rows. IDs are not secrets; any user with access can copy them.

```sh
prismage whoami
prismage projects list --status active --q release
prismage projects list --json
prismage projects show <project-id>
prismage projects create --name "Team release" --team <team-id> --team <other-team-id>:read
prismage projects update <project-id> --name "Next release" --status active
prismage projects parent <project-id> --project <parent-id>
prismage projects parent <project-id> --clear
prismage projects teams <project-id>
prismage projects teams set <project-id> --team <team-id>:write --team <other-team-id>:read
prismage projects delete <project-id> --yes
prismage projects cover <project-id> --link <link-id>
prismage projects cover <project-id> --clear
prismage teams list
prismage users list
```

Every user also has a fixed private team stored as `__private__` (shown as `Private team` in the web app): it cannot be renamed, deleted or given other members, and only its owner sees it in `prismage teams list`. Project access comes from teams, each at `read` or `write`; a user's level is the highest among their teams. Users with no team in common, including admins, have no project access (404). Editing fields, covers or teams requires `write`; deleting a project requires both project access and the admin flag. Projects have no owner, member or group commands; `--owner`, `--member`, `--all-users`, `--group`, role flags and `manage` levels are not supported.

`projects create` needs at least one team. Without `--team`, it uses all your teams at `write`; `--team` accepts only your own teams. Each `--team <teamId>[:read|write]` defaults to `write`. Duplicate ids are rejected. `projects teams set` replaces the entire list and requires at least one `--team`. Newly added teams' members receive project notifications, except the actor.

Items inherit the project level, except new notes (see below). `notes update`, `tasks update`, `properties update` and `assets tags` accept `--teams <teamId>[:read|write]` (repeatable) to override it with some of the project's teams, and `--inherit-teams` to go back. An override can raise a team above its project level. The creator keeps `write` while they have project access. `--clear-teams` sets an explicit empty override, while `--inherit-teams` restores project inheritance; neither flag may be combined with `--teams` or each other. Empty overrides can remove other teams' access, but preserve the API's creator/project-access rules; they do not guarantee private ownership. A new note, project or task note, whoever creates it (web, CLI or agent), starts read-only: it gets its own team set with every team of the project at `read`; private teams stay `write`, the only level they can have, and the creator keeps `write`. The set is fixed at creation: later project teams are not added. A task's note is readable only by someone who can read the task as well as the note, so removing a team from the task hides the task's notes from it, and a note's own set can narrow what the task allows but never widen it. Widen it with `notes update <id> --teams <teamId>:write`. Existing notes are unchanged, and moving a note clears its set.

### Administrative project inventory and access recovery

```sh
prismage users list
prismage admin projects list
prismage admin projects list --json
prismage admin projects teams set <project-id> --team <team-id> --team <other-team-id>:read
prismage admin teams list
prismage admin teams create --name "Design"
prismage admin teams rename <team-id> --name "Product design"
prismage admin teams members set <team-id> --user <user-id> --user <other-user-id>
prismage admin teams delete <team-id> --yes
```

`users list` requires the admin flag (server-enforced via `/api/admin/users`) and shows an `admin` boolean column instead of a role column. The active-user picker directory remains available to normal users. Administrative project commands require the admin flag, not web admin mode. The inventory includes all project metadata and teams (up to the shared 200-row limit), including orphan projects, but never items or cover identifiers; use `--json` for the full lists. Both inventory reads and team replacements are audited. The team-reset command uses the same validation and `write` default as normal project access. Join one of a project's teams before opening its content; item overrides still apply. A team used by a project cannot be deleted (409).

Repeat `--team` and `--user` where applicable. Directory responses honor the admin flag; resource commands use exactly the web API's permission filters. Run `prismage --help` for all flags.

### Project cover

The cover is one image among the project's assets. `--link` takes a **link ID** (copy it from the project's **Assets** tab, not the asset ID). The link must belong to the project and point to a ready PNG, JPEG, GIF, WebP or SVG file; otherwise the API answers `400 INVALID_COVER`. Setting or clearing the cover requires project `write`. Moving it to another project or deleting the asset clears the cover automatically; a task detach leaves the project link and its cover in place. To use a new image, upload it first with `prismage assets upload`.

## Assets and upload settings

Asset IDs identify reusable files/links. Link IDs identify one project's or task's `project_assets` row and are used to detach a task association. Everyone with read access to a link can read its ready asset. Blob storage itself remains private and downloads remain authorized. Copy both from the project's **Assets** tab. Links carry tags (separate per project, same rules as property tags); `assets project --tag <tag>` lists only links with that tag. `assets tags <link-id> --tag <tag>...` replaces the whole tag list, so repeat `--tag` for every tag to keep (`--clear-tags` removes all tags, as for properties); it needs project write access. The web equivalent is **Edit tags** on the Assets tab. All commands use the same server-side permissions as the web UI.

```sh
prismage assets project <project-id>
prismage assets project <project-id> --tag prod
prismage assets list --q report
prismage assets show <asset-id> --json
prismage assets add-link <project-id> https://example.com/document --name "Documentation"
prismage assets link <project-id> <asset-id>
prismage assets tags <link-id> --tag prod --tag api
prismage assets rename <asset-id> --name "Q3 report"
prismage assets detach <link-id>
prismage assets upload <project-id> ./report.pdf
prismage assets upload <project-id> ./notes.md --name notes.md
prismage assets download <asset-id> ./new-report.pdf
prismage assets unlink <link-id> --yes   # deprecated alias of detach; the asset is kept
prismage assets delete <asset-id> --yes
prismage settings upload
prismage settings set-upload 104857600 application/pdf image/png text/markdown
```

Uploads require project write access and a configured private Blob store. Supported file extensions: `.pdf`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.md`, `.zip`, `.mp4`; current settings may allow fewer types or a smaller size. A scoped ten-minute client token uploads directly to Blob; the server then verifies store metadata and atomically marks the asset ready and links it. Interrupted uploads remain hidden pending rows. MIME metadata is not content validation.

Downloads create a **new** local file (mode 0600 on POSIX); existing files are never overwritten. Large-file signed redirects are followed without bearer credentials and are never printed or logged. External-link assets have no downloadable file: read their URL with `assets show` or open them in the web UI.

Every asset belongs to exactly one project. `assets detach` removes a task association and keeps the asset in its owning project with its tags and effective permissions; it requires task write, asks no confirmation and deletes nothing. `assets unlink` is a deprecated alias of detach and accepts `--yes` as a no-op. A project link can no longer be removed: the server answers `ASSET_UNLINK_RETIRED`, so a stored asset stays listed in its project. `assets delete` removes the file and every link and requires asset read plus uploader/admin status. A failed Blob deletion retains all database rows for retry. Delete requires confirmation unless `--yes` is supplied.

`assets rename <asset-id> --name <name>` changes only the display name and requires write access to every association; any archived task association answers `409 TASK_ARCHIVED`. The stored file name never changes, so downloads keep it below and above the 4 MiB proxy boundary. `assets move` accepts project links only and answers `ASSET_TASK_LINKED` while any task association exists, including hidden ones.

Upload settings are readable by any authenticated user; only admins can change them. `settings set-upload` replaces the complete configuration; omit MIME arguments to disable new uploads. Maximum size is an integer from 1 to 5,368,709,120 bytes. Existing pending uploads are rechecked against the current configuration at completion. A missing Blob token does not prevent startup, link management or settings access.

### Private Blob smoke test (pending store)

Run only after the maintainer creates a **private development** Blob store and adds its token to this worktree's git-ignored `.env.local`. Do not use the stable instance or shared development database.

1. Start this worktree with its dedicated non-protected development DB, `APP_URL=http://localhost:5182`, `API_PORT=3012`, `WEB_PORT=5182`, `API_PROXY_TARGET=http://localhost:3012`. Migrate only that dedicated database; never `prismage` or `prismage_stable`. Sign in as a project writer and open **Assets**.
2. Upload a valid PDF, PNG/JPEG, Markdown, ZIP and MP4 (include one file larger than 4,194,304 bytes and a file exactly at that boundary). Verify progress, uploader, byte count, date, IDs, ready project links, downloads, and image/PDF/Markdown/video previews. ZIP has download only. Open an external-link asset. Re-link a zero-association asset of the same project with `assets link`; cross-project linking is refused with `409 ASSET_PROJECT_CONFLICT`, and linking an asset that still has an association returns `409 ASSET_ASSOCIATION_CONFLICT`.
3. In `/admin/settings`, reduce the maximum size and uncheck a MIME type. Attempt each rejected upload. Start an allowed upload, change the limits before completion, and confirm completion rejects now-disallowed metadata. Restore the desired settings. Detach the task association: the asset stays in its project with the same tags and effective permissions, and a project link can no longer be removed.
4. In browser developer tools, obtain a small file's `blobPathname` from the asset JSON and its private object URL from the Blob dashboard (never commit/log credentials or signed URLs). Run `curl -i '<PRIVATE_OBJECT_URL>'` without Authorization/cookies: expect a non-2xx denial. Run `curl -i 'http://localhost:3012/api/assets/<asset-id>/download'` without credentials: expect 401. In the authenticated browser, verify a small download returns 200 with `Content-Type`, `X-Content-Type-Options: nosniff`, sanitized `Content-Disposition` (SVG: attachment), and `Cache-Control: private, no-store`.
5. In authenticated browser developer tools, request the large download with `fetch('/api/assets/<asset-id>/download', {redirect:'manual'})` or inspect its network redirect. Verify 302/no-store and a GET-only pathname-scoped signed URL expiring within 300 seconds. Keep that URL out of logs/history: put it in a private curl config file (mode 0600), then run `curl --config <private-config-file> --header 'Range: bytes=0-1023' --dump-header <private-headers-file> --output <private-body-file>`; expect 206, a valid Content-Range and 1,024 bytes. Use the same URL after 301 seconds: expect denial; changing the pathname or using PUT must fail. Delete the private config/header/body files after verification. Verify CLI upload/download, then delete the test assets and confirm links/shares disappear. Stop only the server PIDs started for this smoke test.

NOT VERIFIED until this procedure runs: real Blob uploads/downloads/deletion, unsigned URL denial, presigned expiry/method/path enforcement, cross-origin Markdown fetch behavior, Range on signed URLs and browser previews. SDK 2.8.2 source was checked: omitting `onUploadCompleted` and `callbackUrl` does not configure a completion callback; no unauthenticated callback route exists.

## Properties

Key/value entries with tags, one set per project. Keys and tags are stored trimmed and lowercased; the same key can hold several values with different tags.

```sh
prismage properties list <project-id>
prismage properties list <project-id> --key public-url --tag dev
prismage properties create <project-id> --key public-url --value http://dev.website.com --tag dev --tag api
prismage properties update <property-id> --value http://website.com
prismage properties delete <property-id> --yes
prismage properties keys --q public
prismage properties tags --q dev
```

Repeat `--tag` to set several tags in one call. `properties update` replaces the whole tag list, so list every tag to keep; `--clear-tags` removes all tags; do not combine it with `--tag`. Creating entries requires project write access; editing and deleting need write access to the entry. Properties follow the project's teams unless they have a team override. Copy property IDs with **Copy ID** on the project's Properties tab.

### Encrypted values (CLI 0.11.0)

Encrypt values on the CLI without sending plaintext or secret keys to the API. Property names/tags, ACL metadata and approximate lengths stay visible. The web UI has no encryption controls yet and displays the opaque ciphertext.

```sh
prismage properties keygen --file ~/.config/prismage/secrets.json
prismage properties key-export --encryption-key ~/.config/prismage/secrets.json --file /secure/offline/recovery.json
prismage properties create <project-id> --key api-token --encrypt --encryption-key ~/.config/prismage/secrets.json --value-file /secure/value.txt
prismage properties show <property-id> --decrypt --encryption-key ~/.config/prismage/secrets.json --json
prismage properties list <project-id> --decrypt --encryption-key ~/.config/prismage/secrets.json --json
prismage properties update <property-id> --encrypt --encryption-key ~/.config/prismage/secrets.json --value-file /secure/new-value.txt
```

Prepare the UTF-8 input file privately; exact whitespace/newlines are preserved. Encrypted writes require `--value-file`, never `--value` (shell history/process arguments). Files must be regular, non-symlink files, not stdin. Nonempty encrypted input allows at most 2898 UTF-8 bytes because the envelope must fit the existing 4000-character storage cap. Plain properties keep their original limit and may also use `--value-file`.

`properties keygen` and `properties key-export` are offline commands: no login/server is needed and only the file path and key fingerprint are printed. Secret files are created with mode 600, never overwritten; on POSIX unsafe key permissions/ownership and symlinks are refused. Windows requires appropriate OS ACLs. The local key is not passphrase-encrypted or stored in an OS keychain. Protect the device accordingly.

**Recovery:** the exported file is an identical copy of the working key, not a separate or one-time recovery code. Store it offline/separately or in a trusted password manager. If the working key/device is lost, use the recovery file directly with `--encryption-key`, or securely restore a working copy with private permissions. Losing every copy permanently loses the values; neither Google/OTP login nor the operator can recover them. Never upload/commit/log a key file. For manual sharing, transfer the file through a trusted out-of-band channel: the recipient can decrypt every value protected by it if they obtain the ciphertext. Use different keys for different trust groups; removing access cannot revoke retained keys or old downloaded content.

`properties show` and `properties list` return ciphertext by default. `--decrypt --encryption-key` deliberately prints plaintext to stdout/JSON, so protect terminal history, redirections and agent logs. Mixed plaintext/encrypted lists work; mixed-key lists fail as a whole without partial output, so narrow by key/tag or use `show`. Wrong keys, tampering and unsupported formats fail closed. Server-side `--q` cannot search encrypted content. API ACL and read/write token scopes remain independent of decryption. Encrypted values cannot be downgraded to plaintext (`ENCRYPTED_VALUE_REQUIRED`); metadata-only edits and authorized moves remain supported without automatically distributing keys.

There is no new database migration. The API requires `encrypted: true` for encrypted writes, keeping response DTOs unchanged; older strict servers reject these writes instead of accepting unusable envelopes. This basic implementation has not received an external security audit and does not protect against compromised client code or local devices.

## API-aligned filters, task detail actions and accounts

All filters run on the existing API before its list cap, with unchanged server-side ACL and scope rules. No pagination or broader-access fallback is invented. See [the route coverage table](API-COVERAGE.md) for the complete mapping and browser-only exceptions.

```sh
prismage projects list --has-my-todo-tasks --json
prismage teams list --mine --json
prismage tasks list --project <project-id> --statuses todo,doing --tag agent --q release --json
prismage tasks list --project <project-id> --include-children --task-project <child-project-id> --json
prismage tasks list --assignee unassigned --hide-done --json
prismage tasks list --project <project-id> --mine --due-soon --json
prismage tasks filter-options --project <project-id> --include-children --json
prismage tasks parent-options --task <task-id> --json
prismage tasks parent-options --task <task-id> --project <project-id> --json
prismage tasks parent-options --project <project-id> --json
prismage tasks assignees <project-id> --json
prismage tasks notes <task-id> --json
prismage tasks assets <task-id> --json
prismage tasks subscribers <task-id> --json
prismage tasks rank <task-id> --before <other-task-id>
prismage tasks rank <task-id> --last
prismage notes list <project-id> --author <user-id> --q release --include-children --hide-task-items --json
prismage assets project <project-id> --kind file --q report --include-children --hide-task-items --json
prismage properties list <project-id> --q url --include-children --json
prismage properties tags --project <project-id> --include-children --json
prismage properties filter-options <project-id> --include-children --json
prismage notes filter-options <project-id> --include-children --hide-task-items --json
prismage assets filter-options <project-id> --include-children --hide-task-items --json
prismage notifications show <notification-id> --json
prismage notifications read <notification-id> --json
prismage notifications read-all --json
prismage notifications delete <notification-id> --json
prismage summary --all-profiles --json
prismage notifications prune --read-older-than 7 --yes --json
prismage assets use-as-cover <link-id> --json
prismage properties update <property-id> --clear-tags
prismage assets tags <link-id> --clear-tags
prismage tasks update <task-id> --clear-description
prismage projects update <project-id> --clear-description
prismage users directory --json
prismage users mentionable --json
prismage profile update --name "New name" --locale en --theme system
prismage users invite --email colleague@example.com --admin false
prismage users create-service --name "Build agent"
prismage users update <user-id> --name "Colleague" --team <team-id> --yes
prismage health --json
prismage push preferences show --json
prismage push preferences update --revision 3 --enabled true --type task_status_changed=true --json
```

Task `--status` selects one status; `--statuses` accepts a comma-separated list and conflicts with `--status`, `--archived`, `--include-archived` and `--hide-done`. Repeated task list `--tag` values match any tag; commas in a single tag flag are rejected because the API uses comma-separated filters. `--assignee <uuid>|unassigned` conflicts with `--mine`. `--include-children` and `--task-project` require `--project` without `--due-soon`. `--project --due-soon` uses `/api/tasks?projectId=...&dueSoon=true`, rather than silently ignoring the due filter. Existing archive flag combinations/confirmations remain unchanged. `--has-open-tasks`, `--has-todo-tasks` and `--has-my-todo-tasks` are available on project lists.

`assets use-as-cover` takes a project-owned external image link: the server fetches and validates the image, stores it in private Blob storage, and sets the project cover. Task-owned links are rejected by the existing API; use `projects cover --link` to select an already stored project image instead.

`notifications show` returns one of your own notifications by ID (read scope; it must still be readable by you, otherwise 404) and never marks it read. Notification read commands require write scope and deliberately change read state; listing unread notifications never marks them read. `notifications delete` removes one notification that belongs to you and asks for confirmation (`--yes` for non-interactive use); it never deletes the task, note or project the notification refers to, and an owned notification can be discarded even after its content becomes unreadable. Task note/asset/subscriber commands read the dedicated endpoints instead of inferring children from a capped project list. Ranking uses `--before` or `--last`, not both; it changes only the API's manual sibling ordering. Facets accept only their documented scope fields, not arbitrary list filters.

`users list` remains admin-only for compatibility. `users directory` and `users mentionable` use the existing server-filtered directories (the ordinary directory returns the API's admin/member-specific shape). `profile update` edits only your own name/locale/theme; `--clear-name` sets the name to null. Admin invitation defaults to a non-admin account. `users create-service --name <name>` creates an agent (service identity): active at once, never invited, with a generated immutable `service-<id>@agents.invalid` email, no password, Google sign-in, admin flag or private team. It reaches projects only through the normal teams an admin assigns (`users update <id> --team <team-id> --yes`) and is a valid assignee/mention target under the ordinary ACL. Its tokens (1–365 days, default 90) are issued once, in the web app Users page by an administrator signed in with the browser; no CLI or bearer request can mint them. The agent then signs in with `prismage login --with-token` (hidden prompt or piped stdin, never an argument). It cannot rename itself (`profile update --name` returns `FORBIDDEN`). Disabling it revokes its tokens at once; enabling it again keeps it active but never restores old tokens. `users list` shows a `kind` column (`person`/`service`) and directories an `agent` column. Admin `users update` supports email, name/clear-name, `--admin true|false`, `--disabled true|false`, repeated `--team <uuid>` or `--clear-teams`, and `--set-password`. Every user update requires terminal confirmation or `--yes`: team flags replace the entire membership list; admin/status changes revoke sessions/tokens. Self-demotion, last-admin safeguards and private-team rules remain server-enforced. Only change another account with explicit authorization.

`--set-password` accepts **no password argument**. It uses a non-echoing terminal prompt or piped stdin; a non-interactive update also needs `--yes`. Never put passwords in command arguments, logs, notes or shell history. Passwords are validated with the shared update contract; verbose diagnostics never include bodies. Browser password/Google login, device approval and token creation/list/revocation remain browser-only by their authentication policy; the CLI does not borrow cookies or bypass scope limits. `health` reads the existing public health endpoint without credentials.

`push preferences show` reads your push consent and the six approved per-type switches plus the `revision` to pass back. `push preferences update --revision N` changes the master switch (`--enabled true|false`) and/or repeated `--type TYPE=true|false` (task_assigned, project_shared, note_mentioned, task_mentioned, task_status_changed, task_note_added); at least one change is required, a stale revision returns exit 6 (`CONFLICT`: show again, then retry) and unknown or duplicate `--type` values are rejected locally. `--enabled true` records account consent only: the browser permission, the device enrollment and its management stay in the web app (Settings → Notifications), and `PUSH_UNAVAILABLE` (exit 1) means the server cannot deliver yet while type changes and turning push off keep working.

CLI 0.7.0 includes `task_note_added`: creating a task note notifies existing active, authorized subscribers other than the author. A successful mention takes precedence; project notes and ordinary edits do not create this event. The event targets the new note ID with null payload, never a copied note body/task title. Push for this type defaults off, including existing accounts with no stored preference. Explicitly opt in with `push preferences update --revision N --type task_note_added=true`; account consent and browser enrollment remain separate and unchanged. Match the CLI to the server's expanded notification/preference schemas; unknown future types remain rejected/off.

Package, lockfile and shared versions are aligned at 0.18.5. Every distributed CLI change requires a version increment, including compatible changes. The web-app update notice is scoped to the release version, so dismissing 0.18.4 does not hide the 0.18.5 notice. 0.18.5 updates the bundled guide, skill and install notes: new notes (project or task) are created read-only for every team except their creator and private teams, and reading a task's note now also requires read access to the task (server-side rules; no command, flag or API contract changes, no migration, existing notes keep their access).

0.18.4 updates the bundled API coverage notes only: `tasks subscribers`, `tasks subscribe` and `tasks unsubscribe` output gains the additive, display-only `avatarUrl` of the subscriber. Commands, flags and database schemas are unchanged.

0.18.3 updates the bundled API coverage notes only: the new self-service password and avatar routes are browser-only exceptions, and `profile update --name` keeps covering the own name. Commands, API contracts used by the CLI and database schemas are unchanged.

0.18.2 updates the bundled API coverage notes: the server's task-note event producer is now on by default. Commands, API contracts and database schemas are unchanged.

0.18.1 updates the distributed skill and bundled guide: only the exact standalone `/prismage-cli` message triggers the profile summary, and specific requests no longer include unrelated session-check results. Commands, API contracts and database schemas are unchanged.

0.18.0 adds the opt-in `X-Prismage-Asset-Contract: 1` header and strict V2 asset parsing, `assets rename`, the non-destructive `assets detach` (`assets unlink` deprecated alias), lifecycle previews and explicit `--assets`/fingerprint confirmations for `tasks delete`, `tasks move` and `projects delete`, and the six asset refusal codes. It also fixes Bash lifecycle flag completion: `--transfer` stays available after a `--project` or `--transfer` value when `--assets reassign` precedes it, and `tasks delete` offers `--yes`; that completion fix changes no commands, API contracts or database schemas. It needs the asset-ownership server change (migration 0041) and matches the web app; no migration is created here and the candidate is not publishable alone. 0.17.0 added the read-only-assignee answer on `tasks create/update`: it asks once in a terminal when the request would leave the assignee read-only (`y` make editable, `n` keep read-only, anything else cancels); without a terminal it exits 6 and saves nothing, and `--yes` never answers it. The distributed skill is unchanged; the bundled task guide documents the flow. No new route, command, summary count, permission or database migration is added. 0.16.0 added the `blocked` task status as a fifth value for `--status` and `--statuses`: it is open and non-terminal, blocked tasks stay editable and still need `--complete-subtasks` to close a parent, and `projects list --has-open-tasks` now includes blocked tasks. Older CLIs (up to 0.15.1) reject `--status blocked` and fail `tasks attach` / `notes create --task` on a blocked task until `prismage update`; browser tabs opened before that release must be reloaded. Every server origin that reads the shared database must run the new code before the first blocked value is written. 0.15.1 updates the bundled agent guide: the skill-command summary line labels which count is a notification and which are tasks. Commands, API contracts and database schemas are unchanged. 0.15.0 added `summary [--all-profiles]` over the new read-only `GET /api/summary` (own unread notifications and assigned overdue, due-soon, todo and doing task counts) and removes `notifications inbox` together with `GET /api/notifications/stale-read`; `notifications prune` is unchanged. The skill command now runs `summary --all-profiles`. No database migration. 0.14.0 added `prismage update`, which runs `npm install -g <profile URL>/cli/prismage-cli.tgz` for the current (or `--profile`) profile; no token is sent and API contracts and database schemas are unchanged. 0.13.3 updated the distributed agent skill and bundled guide: the skill command now reports, per profile, only the counts of unread notifications, overdue / due-soon tasks and todo / doing tasks, using read-only commands; it no longer runs `notifications inbox` (which marks the latest notification read) or proposes `notifications prune`. Commands, API contracts and database schemas are unchanged. 0.13.2 updated the distributed agent skill and bundled guide: the notification inbox runs only when the user invokes the skill by its command (`/prismage-cli` or `/skill:prismage-cli`), not when an agent loads the skill on its own. Commands, API contracts and database schemas are unchanged. 0.13.1 updated the distributed agent skill: tasks created without a named assignee go to the owner of the profile in use; the skill source moved to `skills/prismage-cli/`. Commands, API contracts and database schemas are unchanged. 0.13.0 added `notifications inbox [--all-profiles]` (per profile: the most recent unread notification, marked read once fetched, the unread count left and the count of notifications read more than 7 days ago; `--all-profiles` refuses `--profile`, `--url`, `PRISMAGE_URL` and `PRISMAGE_TOKEN`, and each token is sent only to its own origin) and `notifications prune [--read-older-than <days>]`, which deletes only the caller's own notifications read more than that many days ago (default 7, unread ones are kept). Both need a write token. The skill now runs the inbox on every invocation. No database migration. 0.12.1 updated the bundled agent guide: with several profiles and none named by the user, agents ask which profile to use and pass `--profile` instead of running `config use`. 0.12.0 adds `prismage guide [topic]`, the offline agent guide bundled with the CLI; the distributed skill now only points to it. API contracts and database schemas are unchanged. 0.11.1 updated the distributed agent skill: use Markdown where useful, create real subtasks for phased work, and write only concise, essential notes instead of mandatory worker-metadata reports. Commands, API contracts and database schemas are unchanged. 0.11.0 adds encrypted property values, offline key generation/recovery export and `properties show`, without a database migration or encryption UI. 0.10.0 added `users create-service --name <name>` and sends the `X-Prismage-Identity-Kind: 1` request header so responses mark agents (`isService`, admin `identityKind`); older servers ignore the header and older CLIs keep the unchanged response shape. Service identities need database migration `0039_service_identities`, whose production application requires separate approval. 0.9.0 added `notifications delete <id>`: it removes only the caller's own notification and never its target content. 0.8.0 added `tasks parent-options --project <id>`, an optional candidate-directory filter over the same endpoint; `--task` and the no-flag request are unchanged, and cross-project `tasks create/update --parent` stays supported. Rebuild the web app with its CLI prebuild before publishing the new package. Production release is gated on separate approval and application of the additive notification enum migration before the new producer is deployed; no production migration or deployment is authorized by this release preparation.

## Notes and tasks

Project Notes and Tasks are available on the project page's tabs; the CLI uses the same endpoints and permission filters. Copy the project or item UUID with **Copy ID**.

```sh
prismage notes list <project-id>
prismage notes show <note-id>
prismage notes create <project-id> --body "Weekly sync notes"
prismage notes create --task <task-id> --body "Task discussion"
prismage notes update <note-id> --body "Updated notes"
prismage notes delete <note-id> --yes
prismage tasks list --mine --due-soon
prismage tasks list --project <project-id>
prismage tasks list --project <project-id> --mine
prismage tasks show <task-id>
prismage tasks create <project-id> --title "Write release notes" --assignee <user-id> --due 2026-02-14
prismage tasks update <task-id> --title "Release checklist" --description "## Checklist" --status doing
prismage tasks create <project-id> --title "Tagged task" --tag agent --tag frontend
prismage tasks update <task-id> --tag agent --tag frontend
prismage tasks update <task-id> --clear-tags
prismage tasks attach <task-id> https://example.com/docs --name Docs
prismage tasks attach <task-id> --file ./report.pdf
prismage tasks subscribe <task-id>
prismage tasks unsubscribe <task-id>
prismage tasks subscribe <task-id> --user <user-id>
prismage tasks unsubscribe <task-id> --user <user-id>
prismage tasks update <task-id> --assignee none --due none --duration 1.5
prismage tasks create <project-id> --title "Review the release" --parent <task-id>
prismage tasks update <task-id> --parent <task-id>
prismage tasks update <task-id> --parent none
prismage tasks update <task-id> --status done --complete-subtasks
prismage tasks update <task-id> --status archived --archive-subtasks
prismage tasks update <task-id> --status todo
prismage tasks list --archived
prismage tasks list --include-archived
prismage tasks list --project <project-id> --include-archived
prismage tasks subtasks <task-id>
prismage tasks schedule <task-id>
prismage tasks delete <task-id> --yes
```

Open task details from a task title or `/projects/<project-id>?tab=tasks&task=<task-id>`. The Sheet edits title, Markdown description, status, assignee and due date, and lists task notes, task assets and subscribers. Tasks and asset links follow the project's teams unless they have a team override. Assignees are selected from the project's access list; the server still checks that they can read the task. Rows show readable note and asset counts. Task notes also remain in the Notes tab with a task link. Deleting a task always deletes its notes; the task's own assets are deleted or left in their owning project only as the explicit `--assets delete|leave` choice says (see the lifecycle table below).

`notes create --task <task-id>` discovers the project automatically; an optional positional project ID must match the task's project (`400 INVALID_REFERENCE` otherwise). A note created with `--task` belongs to the task and follows its access; deleting the task deletes it. `notes list <project-id>` shows the project's notes plus those of its tasks. Notes have their own team override, independent of the task's.

`tasks attach` requires exactly one of an HTTP(S) URL with `--name`, or `--file`, and creates an asset owned by the task. It needs project write and task read. `assets detach <link-id>` removes only the task association (`assets unlink` is its deprecated alias); the asset stays in its owning project with its tags and permissions.

Deleting a task, moving a task and deleting a project read a read-only preview endpoint first and never fall back to the old body-less request. With a non-empty inventory, `tasks delete` and `projects delete` require an explicit `--assets` choice; without it they fail with a usage error that lists every full asset name. They print the inventory and effect on stderr (so `--json` stdout stays valid), confirm unless `--yes`, and send the choice with the previewed fingerprint. `tasks move` prints the destination, the permission-inheritance warning and every affected full name, then confirms; a non-interactive run needs `--yes`. Project reassignment prints the destination, both groups, the transfer/delete counts and the same destination-permission warning before it asks for confirmation. Inventory names are shown in full with control characters escaped, so a name can never inject terminal controls or extra selection lines.

| Command                                                   | Effect on assets                                                                                      |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `tasks delete <id> --assets leave`                        | Detach each asset into its owning project; tags and effective permissions are preserved               |
| `tasks delete <id> --assets delete`                       | Delete the task's own assets, with stored files, after commit                                         |
| `tasks move <id> --project <dest>`                        | Move the task, its subtasks and their assets; task links stay; assets inherit destination permissions |
| `projects delete <id> --assets delete`                    | Delete every listed asset, with stored files, after commit                                            |
| `projects delete <id> --assets reassign --project <dest>` | Transfer the selected assets (link detached, destination permissions); delete the rest                |

Project reassignment without `--transfer` mirrors the web defaults: every free asset transfers and every task-linked asset is deleted. Repeated `--transfer <asset-id>` replaces that selection and must stay inside the previewed inventory; an empty explicit selection is not expressible. Unselected task-linked assets are deleted with the project. Pending uploads block project deletion entirely, and hidden assets make the whole operation fail generically. `LIFECYCLE_STALE`, `ASSETS_CONFIRMATION_REQUIRED`, `ASSET_ASSOCIATION_CONFLICT` and `FORBIDDEN` leave every row unchanged: show the new preview instead of retrying blindly.

The Assets tab lists the assets of the project and of its tasks, with the owning task's title.

### Subtasks

Task tags: repeat `--tag <tag>` on `tasks create` or `tasks update`. On update, the supplied tags **replace the entire list**: include every existing tag you want to keep. Omitting both flags preserves the tags; `--clear-tags` explicitly removes all of them. `--tag` and `--clear-tags` cannot be combined. Tags are trimmed, normalized to NFC, lowercased and deduplicated, using the same validation and limits as the web app. A write-scope token and task write access are required; archived tasks must be restored before editing their tags.

`--parent <task-id>|none` sets or clears the task a task belongs to; `tasks subtasks <task-id>` lists its direct subtasks. A parent may live in any project: linking needs read access to the parent and write access to the task, so a parent can be in a project you cannot write. Nesting is unlimited, and a task cannot be its own parent or belong to one of its own subtasks (`400 INVALID_PARENT`). Subtasks are only a hierarchy, not a blocking relation: a done parent with open subtasks is allowed, and reopening a subtask changes nothing else. `tasks parent-options [--task <task-id>] [--project <project-id>]` lists readable candidate parents: `--project` narrows the directory to that exact project (never a project name, no child-project expansion) and needs read access to it, while `--task` keeps excluding that task and all its descendants. Omitting `--project` keeps the all-readable-project directory. The filter only applies to this listing; it does not restrict `--parent` on create/update.

`--duration <hours>|none` sets the estimated work (stored in whole minutes, `1.5` = 90). `tasks schedule <task-id>` returns the derived planning figures: total effort, critical path (the longest chain of subtask estimates; a task with open subtasks ignores its own estimate), and the latest working day to start (Monday to Friday, 8 h a day, no holidays) given the due date, also limited by readable ancestors' due dates. Hidden and finished tasks are not counted.

A parent can be hidden by team overrides: then `tasks show` reports `parent` as `null` and only `--parent <task-id>` or `--parent none` changes it. `tasks move` moves the task together with all of its subtasks into the destination project; the links are kept and it is refused with `403 SUBTASKS_FORBIDDEN` if you cannot write any of them or their projects. `tasks delete` keeps the direct subtasks: they lose their parent and become top-level tasks, so the confirmation mentions it. Completing a task whose subtasks are not all done needs `--complete-subtasks`, which completes them too; without it the API answers `409 SUBTASKS_OPEN` and writes nothing, and if any of them cannot be written it answers `403 SUBTASKS_FORBIDDEN` with zero writes. Done and archived subtasks never block completion.

### Archived tasks

`--status archived` archives a task; `tasks update <task-id> --status todo|doing|done` restores it to that status. Twice with the same status is a no-op. An archived task is read-only until restored: changing any other field, its teams, its parent, its notes or its assets answers `409 TASK_ARCHIVED`, and it cannot be deleted (`409 TASK_ARCHIVED`). Restore is the only allowed write, and it needs a write-scope token with task write access.

Archiving a task that has subtasks always needs `--archive-subtasks`: every descendant, done ones included, becomes archived with it. Without the flag the API answers `409 SUBTASKS_ARCHIVE_REQUIRED` and changes nothing, even when all descendants are already archived. Creating a subtask under, or moving a task into, an archived parent answers `409 PARENT_ARCHIVED`. An archived task cannot be moved (`409 TASK_ARCHIVED`) and cannot be deleted until restored. No restore cascade exists: restoring a parent leaves its children archived; restore them one by one.

`tasks list` hides archived tasks. `--archived` lists only them (`status=archived`) and `--include-archived` adds them to the mixed list (`includeArchived=true`); the two flags are mutually exclusive and neither is accepted with `--due-soon`, which never includes archived tasks. Both work with `--project` and `--mine`. `tasks show`, `tasks subtasks`, `search` and notifications always return archived tasks. Completion status changes notify subscribers as any other status change does.

`tasks list` lists all tasks across readable projects (or one project with `--project`); `--mine` selects only tasks assigned to you. `--due-soon` keeps those due within two days or overdue, never done or archived ones. The web Tasks tab defaults to **Assigned to me** with an **All** switch stored as `?tab=tasks&assignee=me|all`. A task deep link opens even outside that filter. `--assignee none` and `--due none` clear the field. An assignee must be able to read the task, otherwise the API answers `409 ASSIGNEE_CANNOT_READ`: grant project access first.

The creator and assignee are subscribed automatically; reassigning adds the new assignee without removing the previous one. Existing task creators/current assignees are backfilled during migration. Any project member can subscribe/unsubscribe themselves. Project writers may add/remove another active project member with `--user <id>`; missing project access returns `400 INVALID_REFERENCE`. The Sheet offers the same controls. Status changes notify current active subscribers, excluding the actor, with the task title and previous/new statuses in the **web bell only**. No CLI notification command exists. Notes retain independent privacy.

### Moving items to another project

```bash
prismage tasks move <task-id> --project <project-id>
prismage notes move <note-id> --project <project-id>
prismage properties move <property-id> --project <project-id> [--allow-duplicate-key]
prismage assets move <link-id> --project <project-id>
```

Moving needs write access on both projects and is audited. Team overrides are cleared, so the destination's access applies. A task takes its notes along; an asset-bearing task move is confirmed against the complete inventory first and then keeps every task asset link while the assets change owning project and inherit the destination permissions (see the lifecycle table). It is refused with `409 ASSIGNEE_CANNOT_READ` if the assignee could not read the destination, and subscribers who lose access are removed. A task also takes all of its subtasks along, unchanged and without a new prompt. A task's note becomes a note of the destination project, without the task. An ordinary asset move accepts project links only: it keeps the link, inherits the destination permissions and clears the source project's cover if it was the cover, and any task association makes it fail with `409 ASSET_TASK_LINKED` without moving anything. A property whose key already exists in the destination is refused with `409 CONFLICT` unless you pass `--allow-duplicate-key`, which repeats the key there.

## Search and audit

Global search covers project names and descriptions, property keys and values, note bodies, task titles and asset names, and returns at most 50 results: exact matches first, then prefix, then contains. It applies the same read filters as the rest of the API, so private items you cannot read never appear. The web app offers the same search in the header (Ctrl/Cmd+K).

```sh
prismage search "release notes"
prismage audit --action project.create --from 2026-01-01T00:00:00Z
prismage audit --actor <user-id> --json
```

`search` needs at least 2 characters. `audit` is admin only (normal users get `FORBIDDEN`), lists the newest 200 events and accepts `--actor <user-id>`, `--action <action>`, `--from` and `--to` (ISO 8601 datetimes with a timezone). Events hold ids and field names only, never titles or values.

## Shell completion

Generate a completion script using `prismage completion bash|zsh|fish|powershell`.

- Bash: `prismage completion bash > ~/.prismage-completion.bash`, then source that file from `~/.bashrc`.
- Zsh: write `prismage completion zsh` output to `_prismage` in a directory on `$fpath`; enable `compinit`.
- Fish: `prismage completion fish > ~/.config/fish/completions/prismage.fish`.
- PowerShell: append `prismage completion powershell` output to your `$PROFILE`.

Completion covers top-level commands/global flags; use `--help` for command-specific options.

## Local development and SSH tunnels

For a separate local instance use `http://localhost:<WEB_PORT>`. A remote development instance can be reached through SSH, for example:

```sh
ssh -N -L 15174:127.0.0.1:5174 user@dev-host
prismage --profile tunnel login --url http://localhost:15174 --with-token < token.txt
```

Create the token in that development instance's web UI first. A device verification link uses the server's configured `APP_URL`, not the tunnel origin: use a token login when those origins differ. Generic installations using web port 5173 may substitute it, but this project's maintainer stable instance reserves 3001/5173: development/test work must use other ports and never touch the stable database/services.

## Troubleshooting and security

- **401**: expired/revoked token or disabled account. Log in again with an active account. Logout cannot authenticate an already invalid token; remove the stale local token manually if needed.
- **403**: read scope cannot mutate, or your admin/project permissions deny the operation. Create a write token only when needed.
- **Version mismatch**: update the server or reinstall from the current instance's tarball. CLI 0.1.1 replaces the incompatible 0.1.0 task attachment commands. Each web build regenerates its matching CLI tarball, including `npm run build -w web`; do not bypass its `prebuild` hook. Release changes must keep `shared/src/cli.ts`, `cli/package.json` and the lockfile's CLI version in sync. Run `npm run test:cli:distribution` to build the web distribution and test an HTTP tarball installation against a local mock API (no database or Blob credentials).
- **INVALID_RESPONSE**: JSON was returned but it does not match this CLI's response schema. Install the matching CLI from the instance's `/cli/prismage-cli.tgz`. `--verbose` includes bounded issue codes and trusted schema field paths; `--json --verbose` includes them in `error.issues`. Diagnostics never echo response values, unexpected key names, custom validation messages or credentials. HTTP errors retain their status-derived exit code and safe contract code.
- **tasks attach --link**: this flag belongs to the retired project-asset attachment model. Use `tasks attach <task-id> --file <path>` or `tasks attach <task-id> <http-url> --name <name>` to create a task-owned asset. Existing project assets cannot be attached to tasks.
- **Network/proxy/TLS failure**: check the origin, connectivity, tunnel and trusted certificate chain. Do not use insecure TLS overrides. On Windows/POSIX ensure npm's user-owned bin directory is on PATH.
- **Config permissions**: use the reported `chmod 600` command; never make a credential file world-readable.

Never share tokens. Prefer read scope for automation, short lifetimes, and separate named tokens per machine/job. Revoke lost credentials immediately through the web UI. Server audit records contain token IDs, scope and expiry, never tokens or device codes.

## Agent skill

`/cli/prismage-cli-SKILL.md` is a short `SKILL.md` that points coding agents to `prismage guide`, the agent guide bundled with the installed CLI (`prismage guide <topic>` for `workflow`, `tasks`, `notifications`, `encryption`, `account`). The guide always matches the installed CLI version; updating the CLI updates it. Install, update and usage instructions for agents: [SKILL-INSTALL.md](SKILL-INSTALL.md) (published at `/cli/SKILL-INSTALL.md`).
