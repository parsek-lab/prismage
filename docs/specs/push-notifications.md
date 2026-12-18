# Web Push notifications — implementation plan

Status: **historical discovery proposal**. The later
[executable implementation contract](push-notifications-contracts.md) records the
approved opt-in/type defaults, current-main review and narrowed implementation
interfaces; it supersedes conflicting recommendations below. This original
planning-only snapshot is retained, not a new source of implementation approval.

Task: **notifiche push** (`ef2790ee-a4fc-4775-82a6-89374d3a3496`), project
**Prismage** (`3f786acf-9399-47cf-a79b-32cf03b6f87c`).

Prepared 2026-11-12 against local `main`
`f31769fe3637fc143cec508fa1748368f79754f3`.

## 1. Scope and evidence rules

Deliver a design for optional browser/OS push notifications. The user must be
able to choose **each notification type** they receive through push. Browser
permission alone is not consent to every type. Preserve the current in-app
inbox, recipients, permissions and read-state behavior unless separately approved.

This document is not approval to add dependencies, alter the architecture
contract, generate/apply migrations, provision credentials, contact push endpoints,
implement features, merge or deploy. This planning task leaves the task `doing`
for maintainer review. No production database, production instance, services or
reserved ports are involved.

Evidence labels:

- **Existing / verified:** source inspection at the base commit; not a claim that
  integration tests or production behavior were exercised during this task.
- **Proposed:** an implementation contract to approve, not working functionality.
- **Unknown / release gate:** requires a maintainer decision, infrastructure
  inspection or real-device test before any compatibility/reliability promise.

Task detail and task notes were read through Prismage JSON, including coordinator
note `d08955fe-468c-4262-90b3-249e4186334f`; no deferral was recorded. The project
had no project-level notes. Respect existing deferrals: due-soon is a task section,
not a notification; do not invent reminders, email, SMS, native apps, digests,
quiet hours or new event types. Separate work and blocked infrastructure changes
mentioned in historical reports are not prerequisites to start implementing here.

## 2. Existing capabilities and gaps

### 2.1 Events and recipient semantics

The authoritative registry is
[`shared/src/notifications.ts`](../../shared/src/notifications.ts), not the older
three-type summary in [`docs/PLAN.md`](../PLAN.md).
[`services/notifications.ts`](../../server/src/services/notifications.ts) and its
callers implement these five types:

| Type | Existing generation behavior | Proposed push default after explicit channel enable |
| --- | --- | --- |
| `task_assigned` | A new non-null assignee other than the actor, at task creation or actual reassignment; assignee must be active and able to read the task. | On |
| `project_shared` | Newly reached active users at project creation/project-team replacement, deduplicated across teams, excluding the actor. | On |
| `note_mentioned` | Newly introduced, case-insensitive, deduplicated `@email` tokens in note Markdown; active users sharing a team with the actor and able to read the note. | On |
| `task_mentioned` | Same mention rules for task descriptions; newly mentioned users may be auto-subscribed to the task. | On |
| `task_status_changed` | Real status transitions, including affected descendants in completion/archive cascades; current readable, active task subscribers, excluding the actor. | Off |

All five types exclude the actor. Assignment/status helpers do so explicitly;
project sharing removes the actor from recipients; mentions use
[`authz/users.ts`](../../server/src/authz/users.ts) `mentionableFilter`, which
excludes the actor and requires a shared normal team (private teams do not count).
Preserve these existing rules. A changed project team list triggers
`project_shared`; ordinary team membership edits in
[`services/teams.ts`](../../server/src/services/teams.ts) do not call that helper.
Do not expand this into a generic notification for every possible access gain.

Task subscriptions and browser push subscriptions are different concepts.
[`authz/task-subscribers.ts`](../../server/src/authz/task-subscribers.ts) retains
subscriber rows after access revocation but rechecks active/readable status.
[`services/tasks.ts`](../../server/src/services/tasks.ts) auto-subscribes creator
and assignee; reassignment does not unsubscribe the old assignee. Push preferences
must not subscribe/unsubscribe tasks or grant resource access.

### 2.2 Storage, delivery and presentation

[`db/schema/notifications.ts`](../../server/src/db/schema/notifications.ts) stores
recipient, actor, resource/project identifiers, read timestamp and event timestamp.
Status events additionally store a historical title and old/new status payload;
other current types have a null payload. Project deletion cascades notifications;
resource identifiers themselves have no task/note FK.

[`routes/notifications.ts`](../../server/src/routes/notifications.ts) exposes list,
mark-one-read and mark-all-read APIs. Lists are newest first, capped at 50;
`unreadCount` is computed separately. SQL authorization filters hide inaccessible
resources. Assembly rechecks authorization/current project context and names,
including resource moves. Mark-one requires ownership; mark-all updates the
caller's unread rows, including rows currently hidden by access filters.

The web hook in
[`use-notifications.ts`](../../web/src/features/notifications/use-notifications.ts)
polls every 60 seconds. Bell/dashboard use localized presentation; the dashboard
can preview an event without marking it read. Existing link generation in
[`notification-presentation.ts`](../../web/src/features/notifications/notification-presentation.ts)
opens task sheets or the project's notes tab; it is not an exact-note push-link
resolver. The CLI supports `notifications list [--unread]`; there is no push CLI.

Source search found no push dependency, sender, outbox, service-worker registration,
web app manifest, push API route or notification-type preferences. `web/public`
contains only `favicon.svg`. No delivery retry/deduplication infrastructure exists.

### 2.3 Authentication, settings and deployment

| Area | Verified code and consequence |
| --- | --- |
| Authentication | [`lib/session.ts`](../../server/src/lib/session.ts) supports hashed cookie sessions and scoped CLI bearer tokens. Cookie sessions last 30 days, with sliding refresh after an hour; active-user status is checked. Cookie mutations require the existing CSRF header/origin policy. |
| Logout/revocation | [`routes/auth.ts`](../../server/src/routes/auth.ts) deletes only the current session on logout. [`services/users.ts`](../../server/src/services/users.ts) deletes all sessions and revokes API tokens on admin-flag changes, disable or password replacement. No browser push cleanup exists. |
| Preferences | User profile has locale/theme, not notification preferences. [`routes/settings.ts`](../../server/src/routes/settings.ts), [`services/settings.ts`](../../server/src/services/settings.ts) and [`SettingsPage`](../../web/src/features/settings/settings-page.tsx) manage global upload settings. The page is under `/admin/settings`; it is not an appropriate home for personal push controls. |
| Authorization | [`authz/projects.ts`](../../server/src/authz/projects.ts) requires active membership through project teams, with no admin content bypass. [`authz/items.ts`](../../server/src/authz/items.ts) adds item overrides, creator rules and task-owned note inheritance. Push must reuse these SQL rules for the recipient, not the originating actor. |
| Vercel | [`vercel.json`](../../vercel.json) serves the Vite SPA and rewrites `/api/*` to [`api/index.js`](../../api/index.js), which re-exports the bundled Node Hono entry. [`server/vite.config.ts`](../../server/vite.config.ts) bundles dependencies; there is no configured cron. The CSP defaults to self and contains no explicit worker directive. |

[`app.ts`](../../server/src/app.ts) interprets **any** API Authorization header
through the normal `pmg_...` bearer-token path. A Vercel scheduler bearer secret
would therefore fail as an ordinary CLI credential. An internal worker needs an
explicit, tightly scoped authentication boundary, not just another route mount.

The architecture contract currently freezes dependencies and prohibits adding one
without approval. It also does not approve a notification queue/cron service.
This plan proposes those changes for review; it does not supersede that contract.

Unknown: actual Vercel account tier/settings, current production origin and routing,
function limits, Neon budget, user device inventory and outbound network policies.
Machine-specific deployment details do not belong in this versioned document.

## 3. Recommended architecture

### 3.1 Standard Web Push, not a native or vendor-specific SDK

Use the Push API + Notifications API + a small same-origin service worker, with
server-side VAPID and encrypted Web Push payloads. Propose the Node `web-push`
package **subject to explicit dependency/security approval**. Verify current
maintenance/security status, pin the reviewed version in the lockfile, and verify
its Node/bundler compatibility and
ability to enforce safe outbound HTTPS options before implementation. Do not
hand-write cryptography. No Firebase/OneSignal account, Apple signing certificate
or native app is a design prerequisite; external platform documentation is not
proof that this deployment/device combination works.

Use Postgres as the durable outbox at the repository's documented small scale:

1. Existing business transaction creates an in-app notification.
2. In the same transaction, create delivery rows for eligible, already-enrolled
   endpoints using the event-time user preferences and consent generations.
3. An authenticated scheduled Node invocation leases a bounded batch and rechecks
   current user, session, preference, endpoint and resource authorization.
4. Send encrypted generic payloads outside the DB transaction; record acceptance,
   retry or terminal failure per endpoint.
5. The service worker displays a generic OS notification. A click opens a
   same-origin inbox destination; authenticated APIs resolve content and access.

The durable delivery rows **are** the outbox; no extra queue is required initially.
Do not scan the last 50 inbox rows, use polling as a delivery driver, backfill old
notifications or depend on a long-lived process, timers, fire-and-forget promises
or browser tabs staying open. No network call occurs while a business transaction
holds locks. Failure of the remote push service cannot roll back task/note edits;
a failure to persist the atomic outbox does roll back the transaction, like other
transactional notification writes. A global kill switch bypasses new push enqueue
without changing in-app behavior during an outage.

### 3.2 Scheduling on Vercel: conditional recommendation

For the initial small deployment, recommend a one-minute **Vercel Cron** dispatcher
only if the maintainer confirms an account tier with that cadence and approves the
cost. Official documentation checked on 2026-11-12 lists once-per-day Hobby versus
once-per-minute Pro/Enterprise. It now labels Cron Jobs a legacy feature that will
migrate to Schedules. Do not assume the newer Schedules/Queues products have the
same availability, pricing or contracts; they were not evaluated here.

Use `/api/internal/push/dispatch` as a proposed scheduler GET endpoint with
`CRON_SECRET` authentication. Mount/handle that exact route after safe common
error/body-limit/no-store middleware but **before** generic CLI-bearer auth and
ordinary session/CSRF routing. It must reject cookie authority, API tokens, missing
or invalid worker credentials and unsupported methods. It is not an auth bypass
for any other `/api/internal/*` path. Compare secrets safely and never log them.
Preserve ordinary middleware behavior everywhere else. Test Hono/Vercel rewrites
with the scheduler Authorization header on an isolated preview, invoked manually.
Vercel documents Cron runs on Production deployments, not Preview deployments.
A real cadence test therefore needs a separately authorized test Vercel project
whose Production-labeled deployment uses only isolated, non-production data/keys;
this plan neither provisions it nor authorizes tests on the running application.

The scheduler only wakes the outbox worker: correctness must survive overlapping,
duplicate and missed invocations. Vercel documents that it does not retry a failed
Cron invocation. Cron is not a reliable retry queue itself.
Use a wall-clock time budget shorter than the verified function timeout, a batch
of at most 50 deliveries and bounded concurrency (start at 3). Check before
claiming another batch; leave remaining work durable for the next invocation.

Unknown / release gate: if only Hobby is available, daily polling does **not**
meet timely-push requirements. Choose a paid suitable tier or separately approve
an authenticated external durable scheduler/queue. Do not silently promise
near-real-time delivery or add that provider. Start with a best-effort target of
roughly 1–2 minutes under light load, not an SLA; actual scheduling jitter, cold
starts, retries and OS policies can extend it. Delay implementation until the
scheduler/cost decision is resolved.

## 4. User consent and per-type preferences

### 4.1 Proposed semantics

| Control | Default and scope | Effect |
| --- | --- | --- |
| Deployment push flag | Off until explicitly rolled out | Stops enqueue and sending; does not affect the inbox. |
| Account `pushEnabled` | False for all existing/new users | Global push master switch across devices; permission grants never turn it on implicitly. |
| Five type switches | Defaults in section 2.1; shown individually before activation | Account-wide choices, shared across enrolled devices; explicit false overrides defaults. |
| This device | Not enrolled | Enables/revokes only this browser profile/Home Screen installation and its bound session. |
| In-app inbox | Existing behavior unchanged, all existing event types | Push opt-out neither deletes events nor hides badges or marks them read. |

Label controls explicitly **Push notifications**, **Notification types** and
**This device**. Explain that the in-app inbox remains available. This satisfies
choice for the push channel; whether the maintainer also wants per-type in-app
suppression is a separate decision, not implied implementation scope.

The effective eligibility rule is:

`deployment enabled AND account enabled AND selected event type AND enrolled endpoint AND valid bound session AND active user AND current resource read access`.

Evaluate consent at event creation **and** immediately before every send. No
endpoint/no channel consent at event time means no delivery row and no later
replay. Saving preferences does not request OS permission. Turning a type or the
account off cancels corresponding unsent rows and advances its consent generation;
turning it on again cannot resurrect them. Keep generation checks even if a
cancellation races a worker lease. Keep user selections when a device is revoked.
New future notification types default to push **off** until deliberately offered
and selected; an unknown type must fail closed, not inherit an all-types wildcard.

Push acceptance/display/dismissal does not mark an inbox event read. Recommended:
marking it read before dispatch cancels unsent pushes on all devices; reading
after a push has already been accepted cannot recall that OS notification.
Enabling a type does not change existing recipient rules or task subscriptions.
There is no push for due-soon, new ordinary comments, all team activity or every
project change unless separately specified later.

### 4.2 Permission UX and platform constraints

1. Add a normal authenticated `/settings/notifications` page, reachable from the
   user menu without admin mode. Reuse existing shadcn Checkbox/Switch/Field/Button
   components, localized via `react-i18next`; include keyboard and screen-reader
   states and server-side save errors.
2. Show support/permission/enrollment as separate states: unsupported, insecure
   context, needs installation, default permission, denied, granted-but-not-enrolled,
   active, revoked or server-save failure. Explain generic lock-screen contents.
3. Prepare the worker and public VAPID key before showing an actionable **Enable
   on this device** button. Request permission/subscribe only from a direct user
   gesture; preserve browser activation rather than hiding the prompt behind
   unrelated asynchronous work. Never prompt on login, page load or every visit.
4. On acceptance, save the subscription with the authenticated server. Show success
   only after persistence. If save fails, show retry/revoke actions; a browser
   permission grant alone is not a functioning server enrollment.
5. If denied, do not reprompt in a loop. Explain browser/OS settings recovery. If
   unsupported or declined, the inbox remains usable with no fake success state.

Use HTTPS on deployed origins. Localhost secure-context exceptions and automated
mocks are useful for development, not evidence of mobile support. Feature-detect
`serviceWorker`, `PushManager`, Notifications and the required methods; avoid a
browser-name-only compatibility decision.

WebKit's published iOS/iPadOS baseline is 16.4 with a web app added to the Home
Screen and permission requested from direct interaction. Plan an installable
manifest with stable `id`, `start_url`, `scope`, display mode and appropriate icons;
do not equate an ordinary mobile browser tab with a Home Screen installation.
WebKit states no Apple Developer Program membership is needed for standard Web
Push. These documented facts are not a promise of support on every present/future
Safari or iOS version. Test actual intended versions and installation flows.

Desktop Chromium/Firefox/Safari and Android are **candidate test targets**, not a
verified support matrix. Private browsing, embedded webviews, enterprise policy,
battery restrictions, Focus/Do Not Disturb, cleared site data, browser termination
and network conditions can block/delay notifications. No guarantee of audible,
instant, closed-browser or offline eventual display. Use `userVisibleOnly: true`;
this is not a silent background-sync or reliable badge mechanism.

## 5. Data design, migrations and secrets — design only

### 5.1 Proposed additive tables

| Table | Essential fields/invariants |
| --- | --- |
| `notification_preferences` | One row per user (user FK cascade), `push_enabled` false, channel generation, timestamps. Lazy creation under a unique user key; missing row behaves as disabled. |
| `notification_type_preferences` | Unique `(user_id, notification_type)`, boolean enabled and type consent generation. Defaults explicit for the five known types; future types fail closed. Do not expose another user's settings. |
| `push_subscriptions` | UUID, user FK, nullable session FK with `ON DELETE SET NULL`, origin/environment, globally unique endpoint hash within the environment, endpoint + `p256dh`/`auth` secrets, VAPID key version, generation, created/last-confirmed/expiry/revoked timestamps and optional bounded user device label. Session null/expired means ineligible even before cleanup. |
| `push_deliveries` | UUID, notification FK cascade, subscription FK, immutable subscription/channel/type-generation snapshots, state, attempts, `next_attempt_at`, expiry, lease token/deadline, accepted/finished timestamps, sanitized outcome. Unique `(notification_id, subscription_id, subscription_generation)` and due-state index. This is the durable outbox, not a stored content snapshot. |

A delivery's user is derived from its notification; enforce same-owner subscription
selection in the enqueue query and recheck at dispatch. If a separate user column
is introduced for indexing, add an enforceable ownership invariant rather than
trusting denormalized values. Proposed states: `pending`, `leased`, `accepted`,
`cancelled`, `expired`, `failed`. Distinguish push-service **accepted** from user
**received**; do not add a misleading delivered/read timestamp.

Use consent generation increments on master/type disable and subscription
revocation/rebinding. Snapshot them when enqueueing. Enqueue and preference changes
must serialize through the per-user preference row in a documented lock order;
ensure/create that row safely even for disabled defaults. The future implementer
must test lock ordering against existing task/project/user locks rather than
holding new locks across HTTPS. Recheck generations after leasing and use lease
compare-and-set updates so stale workers cannot overwrite newer outcomes.

Propose a maximum of 10 active endpoints per user and a 30-day stale-registration
cleanup interval; session expiry may end eligibility earlier. `lastConfirmedAt`
means authenticated reconciliation, not push acceptance. Retain sanitized terminal
delivery metadata for 7 days, then delete; purge revoked/expired endpoint secrets
within 7 days, keeping at most the minimal ownership tombstone needed to avoid
unsafe endpoint reassignment. Confirm retention with the maintainer. Use bounded
scheduled cleanup, including missed-run catch-up, not an unbounded table scan.

Generate new immutable additive Drizzle migrations only in a later approved task;
never edit previously applied SQL. No push backfill of existing notifications.
Seed/lazy defaults leave everyone opted out. Review FK deletion behavior, unique
and due-work indexes on an isolated test DB. Deployment sequence later: approve
migration, apply through the established maintainer-controlled migration workflow,
ship with sending disabled, configure/test, then opt in test users. Rollback turns
off enqueue/sending; retain additive schema and existing inbox data rather than
automatically dropping tables. Old app versions must continue to work.

### 5.2 Configuration and key management

Proposed server environment names: `PUSH_ENABLED`, `WEB_PUSH_VAPID_PUBLIC_KEY`,
`WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_VAPID_SUBJECT` (maintainer contact URI),
`WEB_PUSH_VAPID_KEY_ID`, and scheduler `CRON_SECRET`. Validate them only when the
push phase is enabled; missing/invalid credentials must fail closed without
breaking ordinary login or the inbox. Do not generate or commit real keys here.

Only the VAPID **public** key/key ID and capability status may be returned to the
browser through an authenticated config API. Private keys, subscription auth
material, raw endpoints and worker secrets must not enter `web`, `shared`, Vite
variables, query strings, audit metadata or error logs. Database backups and
application credentials must be restricted: endpoint URLs are capabilities.
Use infrastructure encryption at rest; application-level endpoint encryption and
an additional encryption key are a maintainer security decision, not silently
assumed protection.

Separate keys, databases, origins and scheduler secrets for production and any
isolated preview. Push stays disabled on arbitrary preview URLs. Stable custom
origin changes require explicit new consent/enrollment; browser permission and
subscriptions do not migrate between origins. Plan VAPID rotation by retaining
the prior private key only for a bounded transition, or explicitly invalidating
old subscriptions and requiring re-enrollment. Never switch keys transparently
while pretending existing subscriptions still work. Prefer the latter, simpler
re-enrollment strategy at this scale; document the user-visible interruption.

## 6. Subscription lifecycle and multi-device security

### 6.1 Enrollment and reconciliation

Enrollment APIs are **cookie-only** (`cookieOnly`), protected by existing CSRF,
no-store and strict shared DTO validation. Derive user/session/origin from the
validated context and configured `APP_URL`, never submitted `userId`, `sessionId`
or Host headers. Do not allow CLI read/write bearer credentials to create push
subscriptions or manage device consent.

Validate endpoint/key lengths, base64url encoding and expected decoded key sizes;
accept only bounded HTTPS endpoint URLs with no credentials/fragments or custom
port. A malicious subscriber could otherwise turn the sender into SSRF. Require
an approved provider-host policy, reject internal/literal/private destinations,
disable redirects, set short timeouts/body limits and pin public DNS results at
connection time. Unknown provider hosts remain unsupported until reviewed, rather
than accepting arbitrary public URLs and claiming universal browser support.
[`lib/safe-fetch.ts`](../../server/src/lib/safe-fetch.ts) already provides
`publicLookup` for DNS pinning; its image-fetch function is **not** a push sender.
Verify the approved push library can use equivalent transport controls. If not,
stop for a transport/security decision, not an unprotected fallback. Do not send a
test request merely to validate a submitted URL.

Registration is idempotent for the same user/session/key version and endpoint;
changes to keys or session binding advance generation and cancel old pending work.
A global endpoint uniqueness rule prevents sending another account's private
activity to the same browser registration. Never silently transfer ownership
because a new user posts an existing endpoint. Return a generic conflict and
require local unsubscribe/new enrollment; if the browser keeps the same endpoint,
stop and expose recovery rather than weakening ownership checks.

On authenticated app entry, settings entry and worker updates, compare
`pushManager.getSubscription()`, permission, VAPID key version and the server's
safe current-device metadata. Reconcile idempotently without new prompts. Handle
`pushsubscriptionchange` as an optimization only; it is not guaranteed and cannot
mint a valid session. A background worker with no valid cookie session cannot
re-enroll. Site-data clearing or uninstall can leave stale server rows; session
checks, registration expiry and 404/410 cleanup bound their lifetime.

### 6.2 Logout, account switching and remote revocation

Bind each endpoint to the enrolling cookie session, not indefinitely to a user.
Deleting a session nulls that binding, so the dispatcher fails closed without
waiting for the browser to unsubscribe. Ordinary logout must transactionally
revoke matching subscription generations/cancel unsent rows as well as delete
the session. Best-effort browser cleanup follows: unsubscribe, clear local push
binding/dedup state and close matching displayed notifications. A local cleanup
failure must not prevent server logout.

Other sessions/devices continue to receive their selected types after one-device
logout. The account master switch stops all push, without logging out other
sessions. The settings page offers revoke-this-device, revoke-a-listed-device
and revoke-all-push-devices; the latter cancels push registrations, not auth
sessions or CLI tokens. Re-enrollment always requires a current authenticated
user and explicit local intent. Do not silently re-enable a remotely revoked
device on the next app poll.

Account disable, password replacement or admin-flag changes already delete all
sessions: make all bound subscriptions ineligible immediately and add explicit
revocation/cancellation in that transaction. Re-enabling a user does not resurrect
old push bindings. Ordinary team/item access changes need not revoke unrelated
devices; every send rechecks the event's resource ACL and cancels a failed check.
Moves resolve the resource's current authorized project, not a stale enqueue URL.

On a shared browser, logout clears the old local binding before another account
may enroll. Include a non-authorizing random binding-generation identifier in
payload/worker storage to reject known stale local events and avoid focusing a
window signed into a different account. That identifier is not an API credential.
This is defense in depth, not proof that remote logout can recall already queued
push-service messages or OS notifications. A browser may emit its own fallback
notification when it expects a visible push; do not base privacy on silently
suppressing every stale event. Only generic, non-sensitive payloads are safe.

## 7. ACL, payload privacy and click behavior

The sender must load the **recipient's current active user**, validate the bound
session and ownership, then use SQL authz for the current project/item, including
private overrides and task-owned notes. Do not use `actor.isAdmin`, a worker
superuser or the creator's prior authorization as the recipient grant. Extract a
reusable notification-readability/context query in the authz layer; preserve inbox
read-time behavior and move/snapshot safeguards. Deleted or unreadable resources
cancel unsent deliveries. Never choose recipients using a JS post-filter after
an unauthorized query. Do not use the capped list API as an internal ACL check.

Recommended v1 payload is versioned and below 1 KiB before encryption: generic
localized title **Prismage**, body **New activity is available**, opaque event UUID,
binding-generation identifier, event expiry and a constant same-origin inbox
route. No project/task titles, note text, actor names/emails, status transitions,
team membership, attachment identifiers, signed Blob links, session cookies or
API tokens. The UUID is not a capability to read the event. Use public bundled
icons, never private remote images. The selected types determine **whether** to
send, not whether to leak their detailed contents to a lock screen.

Web Push encryption protects contents in transit to the browser, not notification
center screenshots or a compromised endpoint/device. Providers still observe
metadata such as endpoint, sender, timing and size. Generic text reduces but does
not eliminate activity leakage. Explain this before opt-in. Rich previews are
out of v1 scope and need a separate privacy decision.

The worker has no general fetch/offline caching handler; never cache authenticated
API data or app HTML. Serve a stable `/push-sw.js` at root scope with correct JS
content type and revalidation-friendly caching; add an explicit same-origin
`worker-src` policy, manifest link/icons and verify all assets are static files,
not the SPA fallback. Worker updates must preserve valid bindings without stale
cached application data. Derive click URLs from the trusted app origin, never
open arbitrary payload URLs.

Click focuses/opens `/?notification=<uuid>` as a proposed inbox route. Add a
cookie-authenticated `GET /api/notifications/:id` resolver that returns only the
caller's currently readable event (otherwise indistinguishable 404). A dashboard
handler can select the event by ID even if outside the latest-50 page and fetch
its authorized resource context using current APIs. Loading/selecting does not
mark it read; retain explicit read actions. For logged-out clicks, route to login
with a locally validated relative return destination, then resolve after login.
Current Google `safeReturn` only permits `/cli/activate`; extending it requires
an allowlisted inbox shape, not arbitrary redirects. If access or the owning
account changed, show a generic unavailable state; never show cached content or
the previous user's details. No change to CLI output/contracts is required.

## 8. Delivery, retry and deduplication contract

### 8.1 Worker algorithm

1. Select due pending rows or expired leases with `FOR UPDATE SKIP LOCKED`, bounded
   batch size, assign fresh lease tokens/deadlines and commit. Never keep a DB
   transaction open during the network call.
2. Immediately before sending, query current preference generations, notification
   unread/readability, active user, session lifetime and subscription status/key
   version. Cancel or expire ineligible rows. Recheck before every retry.
3. Send through the approved SSRF-safe transport, with a 10-second request timeout
   and push TTL no larger than the event's remaining one-hour lifetime. Snapshot
   expiry once from event creation; do not extend it on retries.
4. Compare-and-set outcome only for the matching lease token. If the worker crashes,
   the lease expires and another invocation can retry. Keep expired work terminal
   even if the provider later returns success.
5. Report sanitized batch counts, queue age and errors; continue unrelated rows on
   individual endpoint failures. Stop taking work before the invocation budget
   and let the next scheduled call resume.

Leases must exceed per-request timeout plus bookkeeping margin and be reclaimable
without simultaneous active owners. Check the global kill switch before each
network send. An administrative disable/ACL change can race the final check and
an external request: do not hold DB locks across HTTPS to manufacture an absolute
revocation guarantee. The guarantee is no new eligible work after observed
revocation; already in-flight/accepted generic messages cannot be recalled.

### 8.2 Outcome policy (proposed)

| Result | Action |
| --- | --- |
| Provider 2xx | `accepted`; never claim display/read. Do not retry routinely. |
| 404/410 | Revoke that endpoint, advance generation, cancel its remaining deliveries, remove secrets through cleanup. Other devices remain valid. |
| 429, 5xx, timeout/network failure | Retry within expiry, at most five total attempts: initial plus delays of 1, 2, 5 and 15 minutes with bounded jitter. Honor valid `Retry-After` as a lower bound; if beyond expiry, expire instead. |
| 400/413 or malformed/encryption failure | Terminal sanitized failure; investigate request/payload/key validation. Do not retry blindly or expose raw provider response bodies. |
| 401/403 | Suspect sender/key/provider policy, alert and pause affected key/provider traffic to avoid a retry storm; do not delete every user's endpoint as if all had unsubscribed. |

Retries are per endpoint, not per user. One successful device does not cancel
another device, except the approved read-before-dispatch rule. Multiple event
types from one mutation remain distinct events: a mention and an assignment may
produce two notifications. Do not coalesce different types and bypass user choices.

Atomic enqueue + a unique delivery key avoids ordinary duplicate work; lease
claims prevent concurrent dispatch. Exactly-once delivery is **not** possible
across the database/provider boundary: a crash after provider acceptance and
before DB acknowledgement can resend. Use a stable notification tag derived
from event ID and binding generation, `renotify: false`, and a small expiring
worker dedup store; check existing displayed notifications where supported.
This reduces duplicate display, not a universal guarantee after site-data
clearing, worker failure or browser-specific behavior. A new event ID must not
replace an unrelated earlier event. Do not rely on optional provider collapse
headers until verified with each supported service.

## 9. Staged implementation and file ownership

These are **future work packages**, not created/started subtasks. First approve
section 12 and freeze shared DTO/schema/security contracts. Then create separately
tracked implementation tasks if useful; this planning task does not authorize them.
Each stage depends on verified acceptance of the preceding foundation; only
contract-frozen disjoint UI/sender work may run in parallel.

| Stage / owner | Proposed owned files and interfaces | Exit gate |
| --- | --- | --- |
| 1 — contract/data owner | New `shared/src/push.ts`; `server/src/db/schema/push.ts`; new additive `drizzle/*` and migration tests. Freeze config/preferences/subscription DTOs, generations, bounds, states and errors. No new event enum values. | Dependency/scheduler/privacy decisions approved; schema/ownership/rollback reviewed and isolated DB tests pass. |
| 2 — account/ACL API owner | New `server/src/{routes,services}/push.ts`, `server/src/authz/push.ts`; refactor notification readability into authz; own `GET /notifications/:id` and per-user settings/enrollment/revocation. Own session/logout/admin-revocation seams in `routes/auth.ts` and `services/users.ts`. | Cookie-only, CSRF, cross-user/session/device and ACL tests pass; inbox unchanged. |
| 3 — outbox/sender owner | New `server/src/services/push-delivery.ts` and `server/src/lib/web-push.ts`; small notification insertion/enqueue hooks in `services/notifications.ts`; `enqueuePush(tx, notificationIds)` and `dispatchPushBatch({clock,budget,transport})`. | Atomicity, generation/read cancellation, bounded claims, retries, SSRF and crash/duplicate tests pass with fake transport. |
| 4 — web/worker owner | New `web/src/features/push/*`, `web/public/push-sw.js`, manifest/icons; localized push UI strings. Own enrollment/reconciliation, device controls and dashboard notification-ID selection; no offline cache. | Accessible opt-in/type/device flows, permission-denial recovery, account-switch and click tests pass. |
| 5 — integrator/operations owner | Sole owner of `package*.json`, schema/shared barrels, `server/src/app.ts`, env schema/`.env.example`, `web/src/routes.tsx`, user menu/logout coordination, `web/index.html`, i18n registration, `vercel.json`, README and cross-feature tests. | Dependencies approved/pinned; actual isolated Vercel/device smoke tests, cost/retention runbook and maintainer rollout approval. |

Avoid concurrent edits to `services/notifications.ts`, auth lifecycle, dashboard
or shared registration files: assign one owner, other stages submit interface
requirements. No CLI implementation or release/version change is planned.
A later implementer must reread current `main`; this source snapshot is not a
license to overwrite concurrent work.

### Proposed HTTP interfaces (strict shared schemas)

| Surface | Contract |
| --- | --- |
| `GET /api/push/config` | Cookie-only; enabled/capability status, public VAPID key/key ID; no secrets or device endpoints. |
| `GET /api/push/preferences`, `PATCH /api/push/preferences` | Cookie-only; account master plus exhaustive known per-type booleans and revision. PATCH changes submitted known fields only, rejects unknown types/fields; stale revision is 409 for explicit conflict recovery, not silent overwrite. Saving and generation/cancellation are atomic. |
| `GET /api/push/subscriptions`, `POST /api/push/subscriptions` | List safe own device metadata only; idempotent current-session upsert from standard subscription JSON plus bounded label/key ID. Return own opaque ID, binding generation and status, never another endpoint/user. Limit active registrations. |
| `DELETE /api/push/subscriptions/:id`, `POST /api/push/subscriptions/revoke-all` | Revoke own devices only, idempotent for owned records; cross-user ID is 404. Server cancellation wins even if local unsubscribe fails. No request-supplied target user. |
| Internal dispatch + notification resolver | Dedicated authenticated GET `/api/internal/push/dispatch` as section 3; cookie-only GET `/api/notifications/:id` as section 7. Neither changes the existing CLI list contract. |

## 10. Tests and acceptance criteria for future implementation

### 10.1 Required automated coverage

| Group | Required cases |
| --- | --- |
| Preferences/DTOs/UI | All five type switches independently enforced; defaults/master-off; explicit false; unknown future type off; non-admin access; revision conflicts; failed saves; no prompt on page load; granted permission without server persistence not shown as active. |
| Transactions/worker | Business rollback leaves no delivery; no endpoint/consent at event time creates no later replay; off/on cannot resurrect old work; unique enqueue; simultaneous workers/lease expiry/stale acknowledgements; bounded batch/budget; timeout/Retry-After/TTL/attempt exhaustion and each response class. Use injected clock and transport. |
| ACL/privacy | Cross-user device/list/resolver denial; no admin content bypass; active/disabled/invited states; team removal, private overrides, task-owned notes, project/resource deletion and moves between enqueue/lease/send; no privileged worker widening; no secrets/content in payload, logs or error DTOs; generic inaccessible-click fallback. |
| Sessions/devices/transport | Multiple devices and sessions; current logout versus revoke-all versus global master; admin/password revocations; offline cleanup failure; key rotation; expired session; endpoint ownership collision; hostile URLs, redirects, DNS rebinding, private/mapped IPs, malformed keys and unsupported provider hosts. |
| Browser/worker regressions | Denied/unsupported/install-needed states; reconcile without prompting; no silent re-enrollment after revoke; duplicate push tag behavior; account switch and stale message; click from logged out/wrong account; safe relative return handling; no authenticated caching; existing inbox/read-state, mention/status/task-subscription and CLI-list behavior unchanged. |

Run backend integration tests only against a dedicated, explicitly isolated test
DB. Current server test setup automatically migrates its test DB; planning
verification deliberately does not invoke it. Future approved implementation
must run full typecheck/lint/unit/integration/build checks and relevant Playwright
tests; mock results are not proof of actual push delivery.

### 10.2 Release acceptance checklist

1. A normal user can enable/disable any of the five types, reload, use another
   enrolled device and see the same saved choices. With the master off no push
   is enqueued; with one type off, new events of that type still appear in-app
   but produce no push on any device. Future types remain off by default.
2. On actual declared supported browser/OS versions, test fresh user-gesture
   opt-in, installed iOS/iPadOS where required, real sender acceptance and visible
   notification, click/focus, expiry and denied permission. Record exact versions,
   foreground/background/closed-browser outcomes and limitations; do not label
   mocked/unsupported combinations as working.
3. In a separate preview with non-production data/keys, verify `/push-sw.js` and
   manifest MIME/scope/cache headers, CSP, deep-link/login flow, original Hono
   paths, scheduler auth, unauthorized rejections and manually overlapping
   invocations. Verify real schedule cadence only in a separately approved test
   Vercel project's Production deployment with non-production resources (section
   3.2), not a Preview or the running application's production deployment. Never
   change production CSP or auth based only on mocks.
4. Revocation, ACL change, read-before-dispatch and account switching stop new
   eligible sends as specified; in-flight races expose only generic text. One
   device logout does not disable others. No private task/note/project content
   reaches push payloads, logs, stale browser cache or a different signed-in user.
5. Kill switch, retry/lease recovery, expiry, cleanup, key rotation and rollback are
   exercised with fake failures plus a bounded real test. Maintainer accepts the
   chosen spend cap and support matrix before any production opt-in rollout.

## 11. Operations, costs and limits

At one scheduler call per minute, expect approximately **43,200 invocations per
30-day month** even with an empty outbox. Fan-out is roughly events × eligible
recipients × enrolled devices, plus bounded retries; request duration, DB wakeups,
network traffic and cleanup can dominate a three-user installation. This is a
capacity estimate, not a price quote. Confirm actual Vercel plan, function duration,
cron/schedule product status, Neon wake/sleep/connection/compute charges and budgets
before approving the architecture. No provider costs or free tier are assumed.

Track pending count, oldest eligible age, accepted/retried/expired/cancelled counts,
status-class failures, active devices and dispatch duration without endpoint URLs
or message content. Suggested alert thresholds: eligible oldest age over 5 minutes,
repeated authentication failures, or sustained worker errors. Use existing
restricted operational channels, not a new recursively generated push alert.
No provider display receipt exists in this design; successful HTTP does not mean
user attention. Expose an explicit bounded user-triggered test only if separately
approved; rate-limit it and keep it generic, not an open notification relay.

Use spending alerts, per-user device/registration limits and bounded sender
concurrency. Choose distributed registration-abuse protection if volume requires
it; per-process memory rate limits are not a global Vercel quota. Keep scheduled
work disabled in previews by default. A site outage leaves events durable only
until their expiry; do not replay stale activity after recovery. Revisit the DB
outbox design only when queue age/volume or required latency exceeds these bounds,
then evaluate a durable managed queue under a separate approved design.

## 12. Maintainer decisions required before coding

| Decision | Recommendation / unresolved evidence |
| --- | --- |
| Channel meaning and defaults | Approve push-only preferences while preserving the inbox, four initial types on after explicit enable and status changes off; new types off. Confirm the read-before-dispatch cancellation rule and no quiet-hours/due-reminder scope. |
| Infrastructure and dependency | Confirm current Vercel tier and one-minute scheduler budget; decide legacy Cron versus a separately evaluated replacement. Approve reviewed/pinned `web-push` and its safe transport integration, or stop. No actual account quota/routing verified here. |
| Support and installation | Choose exact browser/OS/device targets and approve manifest/icons/install guidance. Real devices and current endpoint hosts still need verification; no universal compatibility promise. |
| Security and lifecycle | Approve generic lock-screen payloads, session-bound enrollment/re-enrollment, provider-host policy, no endpoint ownership transfer, endpoint encryption posture and key-rotation recovery. Accept irretractable in-flight notification limitations. |
| Retention, rollout and operations | Confirm 1-hour event expiry, five-attempt maximum, device cap, 30-day stale cleanup, 7-day secret/outcome retention, monitoring ownership/spend cap and maintainer-controlled migration/rollout window. |

## 13. External evidence and verification limits

The following official pages returned HTTP 200 during this planning task on
2026-11-12. They establish documented constraints, **not** tested application
compatibility, current account entitlements or a commercial support promise:

- [Vercel Cron usage/pricing](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing):
  tier-dependent cadence/precision, function usage charging and legacy Cron status.
- [Vercel managing Cron jobs](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs):
  `CRON_SECRET` bearer authentication, duration, concurrency, delivery/idempotency
  and error-handling considerations. The application owns retry durability.
- [WebKit: Web Push on iOS/iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/):
  documented 16.4 Home Screen baseline, user-interaction permission requirement,
  standard Web Push and no Apple Developer Program membership requirement.
- [MDN Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API):
  worker/subscription model, endpoint capability secrecy and CSRF warning.
- [MDN PushManager.subscribe](https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe):
  secure contexts, direct user gesture, `userVisibleOnly` and VAPID public key.

No push send, browser permission prompt, real-device test, infrastructure account
inspection, direct production database connection, production smoke test, migration
or application change was performed for this plan. Prismage task metadata access
and the requested handover note are separate, explicitly authorized operations.
The task handover note records branch/commit, document checks actually executed,
and actual harness/model/effort/session separately from the supervisor task ID.
