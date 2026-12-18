# Web Push runbook

Push notifications ship **disabled**. Merging or deploying this code changes nothing for users:
`PUSH_ENABLED` defaults to `false`, `vercel.json` has no `crons` entry, and the migration, keys,
push-service hosts, scheduler and paid settings below need separate maintainer approval.
Contract: `docs/specs/push-notifications-contracts.md` (section 9.1 is normative).

"Supported code" (bounded route, fake-transport tests, builds) is not "activated" (approved
migration, keys, hosts, observed cadence, real-device display). A passing build or a mocked
test proves neither delivery nor browser or host compatibility.

## Activation gates (all required, none implied by this repository)

1. **Shared production database.** Vercel and the self-hosted instance may use the same
   production database. Preferences are account-wide, but devices, deliveries, capability,
   key rotation, heartbeat and dispatch are scoped to each instance's `APP_URL` origin. Give
   each origin its own VAPID pair, key ID and `CRON_SECRET`; identical key IDs on two origins do
   not make their configuration interchangeable, and one origin's heartbeat never enables the
   other.
2. **Migration `0037_push_notifications`.** Review the SQL, then apply it once to the production
   database with explicit approval (`npm run db:migrate` from a machine holding that
   `DATABASE_URL`). Vercel builds never migrate. Push routes other than the disabled fast paths
   need these tables. Rollback means turning sends off, not dropping tables.
3. **Approvals** recorded by the maintainer: sender contact (`WEB_PUSH_VAPID_SUBJECT`), the exact
   push-service hosts in `WEB_PUSH_ALLOWED_HOSTS`, VAPID key generation and storage, scheduler
   cadence and any paid plan or add-on, and retention of ownership tombstones for revoked
   endpoints.
4. **Function time limit of at least 30 s** on every host that runs the dispatcher (one call may
   spend up to 20 s plus acknowledgement and maintenance). Verify the effective limit of the
   deployed project; do not assume the plan default.
5. **Real-device evidence.** Record browser, OS and version, push-service host, permission and
   delivery observations, and measured cost. Mocks and HTTP 2xx are not display proof.

Missing cadence means push stays unavailable (`scheduler_unverified` / `scheduler_stale`); it is
never a reason to buy a plan or to promise timely delivery.

## Environment (`.env.example` lists them, all empty or off)

| Variable | Contract |
| --- | --- |
| `PUSH_ENABLED` | Only the literal `true` enables enqueue and send. |
| `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY` | A matching P-256 pair, base64url. The private key never reaches the browser or a `VITE_` variable. |
| `WEB_PUSH_VAPID_SUBJECT` | A real `mailto:` or HTTPS contact. |
| `WEB_PUSH_VAPID_KEY_ID` | Up to 64 characters `[A-Za-z0-9_-]`. Rotating the pair needs a new key ID; devices re-enroll. |
| `WEB_PUSH_ALLOWED_HOSTS` | Unique exact DNS hostnames; no wildcard, IP, port or empty member. |
| `CRON_SECRET` | Random 43..128 base64url characters, never `pmg_`-prefixed; unique per origin. |
| `PUSH_SCHEDULER_MODE` | `disabled` (default), `manual` (diagnostics send nothing) or `scheduled`. |
| `PUSH_SCHEDULER_INTERVAL_SECONDS` | Integer 60..300, required for `scheduled`. |

The feature is ready only when enabled, `APP_URL` is HTTPS (localhost only in isolated
development), the configuration is valid, the mode is `scheduled`, and the last completed
dispatch is at most three declared intervals old. Secrets belong in the host's secret store,
never in the repository, a URL, logs or command arguments.

## Rollout order (per origin, after the gates above)

1. Isolated environment first: separate database, origin, keys and hosts, and `manual` mode.
   Call the dispatcher by hand and confirm `GET /api/push/config` reports
   `scheduler_unverified` (UI unavailable, nothing sent).
2. Approve the schedule, set `scheduled` with the interval, and confirm one fresh heartbeat
   turns capability `ready`. Only events created after readiness can be queued; history is never
   replayed.
3. Enable for the maintainer's account on real devices and record the evidence above.
4. Alert through existing channels on queue age above 5 minutes or repeated credential failures
   (`401`/`403` from a push service stop new sends for that invocation).

Turning `PUSH_ENABLED` off stops new enqueue and sends but cannot recall messages a push
service already accepted.

## Operator setup for Chrome on a systemd host

After the activation gates are approved, the checked-out application includes an explicit
operator tool. It is **never** run by a build, deploy hook or server startup. Run it once on
the target host, in its checkout, using that origin's existing ignored `.env.local`:

```sh
npm run push:configure -- --contact <technical-contact-email> --enable
```

This generates a fresh matching VAPID pair and a scheduler secret locally, sets the exact
Chrome provider host `fcm.googleapis.com`, and updates only push-related values in the existing
environment file. It preserves database/auth settings and sets file permissions to `0600`.
It refuses existing push keys, scheduler secrets, enabled configuration, symlinks or output
files instead of silently rotating credentials. Never copy these generated files into Git,
a Vercel environment or another origin. Re-enrollment is required after a later planned rotation.
Without `--enable`, the generated configuration remains disabled; switching it on later is
an explicit operator environment edit, not a second setup run.

The tool creates `.env.local.push.curl` (the secret-bearing dispatcher configuration),
`.env.local.push.service` and `.env.local.push.timer`, all ignored and mode `0600`.
It does **not** restart the API, install a timer, call a provider or write a heartbeat.
Install the generated timer using the matching service/timer basename and an instance-specific
name if the user manages multiple origins on one host:

```sh
mkdir -p "$HOME/.config/systemd/user"
install -m 600 .env.local.push.service "$HOME/.config/systemd/user/prismage-push-dispatch.service"
install -m 600 .env.local.push.timer "$HOME/.config/systemd/user/prismage-push-dispatch.timer"
systemctl --user daemon-reload
# Restart this instance's existing API service so it loads its updated .env.local.
systemctl --user enable --now prismage-push-dispatch.timer
```

The timer starts its first bounded call after five seconds, then repeats every minute.
Its unit contains only the private curl-config path, not the credential. A successful first
call bootstraps readiness for subsequent calls; no historical notifications are replayed.
Check the timer/service status and the authenticated settings page before attempting device
enrollment. If the timer fails, do not manufacture a heartbeat or remove freshness checks.
Complete the self-hosted static-header prerequisites below before activation. This prepares
Chrome only; other browsers require separately reviewed exact provider hosts.

Rollback: stop/disable only this instance's timer and set `PUSH_ENABLED=false` before restarting
its API. Retain its keys for later intentional reuse; do not delete/recreate them as a retry.
The migration remains additive. Vercel configuration and scheduling remain separate approvals.

## Scheduler examples (not active; nothing here is installed by this repository)

The dispatcher is `GET /api/internal/push/dispatch` with `Authorization: Bearer <CRON_SECRET>`,
no cookie, query or body. Each call is bounded (20 s budget, 20 deliveries).

**Vercel Cron, example only.** Do not add it to `vercel.json` without approval:

```json
{ "crons": [{ "path": "/api/internal/push/dispatch", "schedule": "* * * * *" }] }
```

Vercel Cron is a legacy product, runs only on Production deployments, does not retry failures,
and Hobby allows daily cadence only. Verify entitlement before relying on it. A cadence test
needs an approved test project's Production-labelled deployment with non-production resources,
not Preview and not the live production project.

**Approved external scheduler or OS timer, same route on both hosts.** Keep the URL and header
in a `0600` file owned by the scheduler user (for example `/run/secrets/prismage-push-dispatch.curl`),
one file per origin:

```text
url = "https://<origin>/api/internal/push/dispatch"
header = "Authorization: Bearer <CRON_SECRET of that origin>"
```

```sh
curl --fail --silent --show-error --max-time 25 --config /run/secrets/prismage-push-dispatch.curl
```

The secret never appears in argv, process lists or shell history. No resident push service is
added. Do not run this against the live instance without the approvals above.

## Static hosting requirements

The web build regenerates `web/public/push-sw.js` from the locale files before the CLI tarball
build (`npm run build -w web`), and a test fails when the committed file drifts.

- **Vercel**: `vercel.json` already sets `worker-src 'self'`, `manifest-src 'self'`,
  `Content-Type: text/javascript; charset=utf-8`, `Service-Worker-Allowed: /` and
  revalidation (`max-age=0, must-revalidate`) for `/push-sw.js`, and
  `application/manifest+json` for `/manifest.webmanifest`. Static files are served before the
  SPA rewrite.
- **Self-hosted (prerequisite, not applied here)**: before enabling push on the nginx-fronted
  instance, the maintainer must add the same behaviour to that site: `/push-sw.js` as
  `text/javascript; charset=utf-8` with `Service-Worker-Allowed: /` and
  `Cache-Control: no-cache` (or `max-age=0, must-revalidate`), `/manifest.webmanifest` as
  `application/manifest+json`, a CSP containing `worker-src 'self'`, and no SPA fallback for
  those two paths. `vite preview` (the build server behind the proxy) already sends the right MIME types and
  `no-cache` for both files, but not `Service-Worker-Allowed` or this repository's CSP; the proxy must add
  them. Check with `curl -I https://<origin>/push-sw.js`. This repository does not edit
  the running instance, its services or its proxy configuration.

API responses stay `Cache-Control: no-store`; the worker has no fetch handler, no offline cache
and stores no private content. The encrypted push payload remains unchanged and generic,
preserving compatibility with existing subscribed devices. Before display, the worker may
resolve the notification ID through the existing same-origin authenticated read-only API
(`credentials: same-origin`, `cache: no-store`, no redirects, three-second abort). Only the
allowlisted event type selects a localized label; names, titles, actor details and contents
are never shown, cached or logged. Wrong-account/unauthorized/deleted events, unknown types,
network failure and timeout fall back to "Prismage" / "New activity is available". The lookup
never marks the event read. A click opens `/?notification=<id>` as before. Already enrolled
devices do not need new keys or subscriptions; users should open notification settings to
update their service worker before expecting event labels.

## Shared-database task-note event rollout

The `task_note_added` producer defaults on. Only the literal
`TASK_NOTE_NOTIFICATIONS_ENABLED=false` disables it. Existing assignment/status/mention events,
account consent, origin isolation and per-type push preferences are unchanged; push for the new
type still defaults false.

1. Obtain explicit production migration/release approval and verify only additive migration
   `0038_task_note_added.sql` is pending. Apply it once to the shared database.
2. Deploy the matching server, web and CLI to every shared-database instance with the producer
   switch explicitly set to `false`. Verify each origin serves CLI 0.7.0 and its matching web build.
3. After all consumers are upgraded, remove the switch (or set it true) per instance and
   restart/redeploy.
   Do not create real notes or send real pushes merely to test the rollout.
4. Rollback stops the producer first on all upgraded instances. Do not roll a strict consumer
   back to the old vocabulary after new events exist, and never remove the enum value or delete
   notification history as a rollback shortcut. Keep the matching consumers and additive schema.

## Browser support and device claims

Do not state a support matrix before it is recorded from real devices. Documented baseline:
feature detection in the settings page, explicit permission only from the Enable click, and
iOS/iPadOS 16.4 or later only for a Home Screen web app. Managed or private browsing contexts,
denied permission and OS delivery delays are expected limits.

## Known build output, not a delivery claim

`npm run build -w server` bundles the sender dependency (`web-push`) and emits an
optional-peer `kerberos` stub chunk for `proxy-agent-negotiate`, a transitive dependency of its
bundled proxy-agent package. The push transport never uses a proxy, so that chunk is a bundling
artifact; it says nothing about push delivery.
