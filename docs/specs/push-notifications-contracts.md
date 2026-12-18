# Push v1 — executable contract (review prerequisite)

Child: **Push: definire contratti eseguibili per Vercel e terotero**
(`74cbe8b0-f84c-4941-b7cf-ccc20aa70404`); parent: **notifiche push**
(`ef2790ee-a4fc-4775-82a6-89374d3a3496`); project: **Prismage**
(`3f786acf-9399-47cf-a79b-32cf03b6f87c`). Both stay `doing`.

## 1. Authority and boundary

Reviewed main `44f306b`, then CLI alignment `8ccefaa`, refreshed on 2026-11-12 to
**c99d9bc091f0fc72fbfe68126bb4a9f9f55c055d** (CLI 0.5.0/version policy and renewed
copy-install update notice). Notification/auth/dispatch baseline code is unchanged
by these later CLI commits.
This narrows/supersedes the [discovery proposal](push-notifications.md).
Do not overwrite editor/Markdown, CLI alignment or unrelated work.

**Approved:** explicit opt-in; six adjustable types (task-note extension approved on 2026-11-13); `task_assigned`,
`project_shared`, `note_mentioned`, `task_mentioned` initially on after enable,
`task_status_changed` and `task_note_added` initially off; support both Vercel and self-hosted.
**This assignment:** specification only; coordinator review before coding/delegation.
**Proposed, not maintainer-approved:** transport/dependency, session binding, generic
payloads, SQL outbox, read cancellation, limits/retention and CLI mappings below.
Production migrations, secrets, paid provisioning and scheduler activation require
separate approval. No additional subtasks are created here.

Smallest slice: account settings, browser enrollment, the approved producers including task-note creation,
generic OS messages, ID resolver and one bounded HTTP dispatcher. Preserve in-app
inbox/read/badges, recipient ACL/self-exclusion and task subscriptions. No queue
vendor, new daemon, offline cache, rich previews, additional unapproved events/reminders, quiet hours,
email/SMS, native app or per-device type overrides.

## 2. DTOs, routes and errors

Implement strict Zod schemas in `shared/src/push.ts`; these are exact wire shapes.
`UUID` = existing idSchema; `ISO` = UTC ISO datetime; `Revision` = integer
0..2147483647. No unknown fields/coercions. PATCH requires pushEnabled or a
nonempty partial types object; unknown/future types are rejected/off, never wildcard.

```ts
type Types = {
  task_assigned: boolean;
  project_shared: boolean;
  note_mentioned: boolean;
  task_mentioned: boolean;
  task_status_changed: boolean;
  task_note_added: boolean;
};
type Preferences = { pushEnabled: boolean; types: Types; revision: Revision };
type PreferencePatch = {
  revision: Revision;
  pushEnabled?: boolean;
  types?: Partial<Types>;
};
type Capability = {
  ready: boolean;
  reason: null | 'disabled' | 'configuration' | 'scheduler_unverified' | 'scheduler_stale';
  publicKey: string | null;
  keyId: string | null;
  scheduler: {
    mode: 'disabled' | 'manual' | 'scheduled';
    expectedIntervalSeconds: number | null;
    lastCompletedAt: ISO | null;
  };
};
type Registration = {
  revision: Revision;
  intent: 'enable' | 'confirm';
  bindingId: UUID | null;
  keyId: string;
  label: string | null;
  subscription: {
    endpoint: string;
    expirationTime: number | null;
    keys: { p256dh: string; auth: string };
  };
};
type Device = {
  id: UUID;
  label: string | null;
  currentSession: boolean;
  state: 'active' | 'revoked' | 'expired';
  createdAt: ISO;
  lastConfirmedAt: ISO;
  expiresAt: ISO;
};
type RegistrationResult = {
  device: Device;
  bindingId: UUID;
  preferencesRevision: Revision;
};
type DispatchResult = {
  claimed: number;
  accepted: number;
  retried: number;
  terminal: number;
  budgetExhausted: boolean;
}; // counts are nonnegative integers
```

Bounds: trimmed label 1..80 characters or null; keyId ASCII `[A-Za-z0-9_-]{1,64}`;
endpoint <=2048 ASCII characters (section 5); browser expiration null or future
safe-integer milliseconds; canonical unpadded base64url p256dh/auth decoding to a
valid uncompressed 65-byte P-256 point / 16 bytes. Device expiry = min(browser expiry,
last confirmation +30 days); session expiry additionally gates eligibility.
Inventory never returns endpoint/hash, keys or session IDs.

| Method/path | Authentication; success; CLI mapping/exception |
| --- | --- |
| `GET /api/push/config` | cookieOnly; 200 Capability. Browser enrollment discovery exception. |
| `GET /api/push/preferences` | requireSession; 200 Preferences; `push preferences show`. Missing storage ->master false, approved defaults, revision 0; no GET write. |
| `PATCH /api/push/preferences` | requireSession; 200 Preferences; `push preferences update --revision N [--enabled true|false] [--type TYPE=true|false ...]`. Write bearer scope or cookie CSRF. |
| `GET /api/push/subscriptions` | cookieOnly; 200 `{items:Device[]}`; own records, active first then createdAt descending/ID, cap 200. Browser credential inventory exception. |
| `POST /api/push/subscriptions` | cookieOnly; Registration ->200 RegistrationResult, create/reconcile. Browser/session-binding exception, never token enrollment. |
| `DELETE /api/push/subscriptions/:id` | cookieOnly; 204; own-device revoke, owned tombstone idempotent, other/unknown ID 404. Browser credential-management exception. |
| `POST /api/push/subscriptions/revoke-all` | cookieOnly; empty body ->204; revoke caller's push bindings only. Browser credential-management exception. |
| `GET /api/notifications/:id` | requireSession; 200 existing shared Notification (no wrapper); `notifications show ID`. Own AND currently readable, else 404; no latest-50/read filter. |
| `GET /api/internal/push/dispatch` | Scheduler secret only; empty query/body ->200 DispatchResult. Infrastructure exception, no user CLI command. |

Retain no-store, existing 1 MiB API limit, cookie CSRF/origin checks and mixed-auth
400 AMBIGUOUS_AUTH; registration adds 4 KiB limit. Existing envelope/codes apply:
400 VALIDATION_ERROR (safe field paths), 401 UNAUTHENTICATED,
403 FORBIDDEN/INSUFFICIENT_SCOPE, 404 NOT_FOUND, 409 CONFLICT.
Add only **503 PUSH_UNAVAILABLE** to shared errors/localization. Stale revision/key,
endpoint ownership collision and 10-active-device cap ->409; malformed/expired
subscription ->400. Never expose provider responses or secret input.

PATCH locks preferences/checks revision; effective mutation increments once, no-op
unchanged. Revision exhaustion blocks new consent/enrollment with409; revocation/
logout must still work (retain maximum revision, invalidate bindings/generations). Revision also covers binding create/rebind/revoke, so
stale enrollment cannot undo revocation. Device mutations invalidate/refetch preferences;
POST returns resulting revision. Master false->true and registration require ready
capability or ->503; type saves/disable/revocation remain possible while unavailable.
Registration never implicitly enables account preferences.

**CLI coordination:** main's new AGENTS/route-inventory test require parity.
One CLI/integration owner extends `8325392`, preserving list/read/read-all. Add the
three route mappings above (preferences show/update, notification show), shared
validation, raw-JSON/error/scope tests, help/completion, API-COVERAGE, guide and
versioned/distributed skill/docs. Reject duplicate/unknown --type; --enabled true
is account consent, not browser permission. Record all six browser/infrastructure
exceptions. Push CLI changes **must bump version**, including compatible additions:
keep cli/package.json, lockfile packages.cli.version and shared CLI_VERSION equal.
Integrator owns release from then-current version (0.5.0 here), version-scoped
notice reactivation and immediately previous-release dismissal regression; run web
build with CLI prebuild and verify downloadable tarball/version/docs. Do not republish
changed CLI contents under an old version. This specs-only task changes none.

## 3. Additive schema proposal (not execution)

Generate a new migration from then-current main, no reserved ordinal/applied-SQL
edits/backfill. UUID defaults random; timestamps timestamptz set by service/DB.
Columns non-null unless `?`. Four tables:

| Table | Columns and mandatory constraints |
| --- | --- |
| `notification_preferences` | user_id UUID PK/FK users CASCADE; push_enabled bool false; enabled_since timestamp?; generation UUID random; revision int default 0 CHECK >=0; updated_at. Enabled iff enabled_since non-null. |
| `notification_type_preferences` | user_id FK preferences CASCADE; type existing notification_type; enabled bool; enabled_since timestamp?; generation UUID random; PK(user_id,type), enabled/timestamp consistency. Initialize exactly six approved defaults on first write; task_note_added false; missing future type ineligible. |
| `push_subscriptions` | id UUID PK; user_id FK preferences CASCADE; session_id text? FK sessions SET NULL; endpoint_hash text UNIQUE (64 lowercase SHA-256 hex of URL.href); endpoint/p256dh/auth text?; key_id text; binding_id UUID; label text?; created_at, enabled_since, last_confirmed_at, expires_at; revoked_at timestamp?. UNIQUE(id,user_id). Non-revoked rows require endpoint/keys; session-null rows are ineligible. DTO length checks. |
| `push_deliveries` | id UUID PK; user_id, notification_id, subscription_id UUIDs; channel_generation/type_generation/binding_id UUIDs; state text; attempts smallint default 0 CHECK 0..5; next_at, expires_at, created_at; lease_token UUID?, lease_until?, accepted_at?, finished_at?; outcome text?. UNIQUE(notification_id,subscription_id,binding_id); composite owner FKs to notification/subscription (id,user_id), CASCADE. |

Add UNIQUE(id,user_id) on existing notifications for ownership FK. State CHECK:
`pending|leased|accepted|cancelled|expired|failed`; leased iff both lease fields
non-null. Outcome CHECK:
`accepted|disabled|unreadable|read|revoked|expired|provider_gone|rate_limited|provider_error|network|invalid_payload|credentials`.
Indexes: pending(next_at,id), leased(lease_until,id), each partial by state;
subscriptions(user_id,session_id), deliveries(user_id,notification_id).
Verify session.user_id = subscription.user_id in SQL as well.

Heartbeat uses existing generic settings key `push.runtime.v1` with
`{lastCompletedAt:ISO}`, lazy dispatcher-only upsert, never upload-settings API.
Isolated tests must have separate DBs/keys/origins. Production origins may share a DB;
apply the mandatory origin isolation amendment in section 9.1. Rollback disables sends,
not drops tables. Production migration remains a separate approval/deployment gate.

## 4. Atomic consent, enrollment and session lifecycle

- PATCH: INSERT account ON CONFLICT DO NOTHING, lock account row, initialize types,
  check revision, change submitted fields atomically. DB clock_timestamp for enable
  time; true->false rotates corresponding channel/type generation and clears time;
  false->true sets fresh time. Cancel affected pending/leased rows on disable.
- Producers: one `insertNotifications(tx,values)` helper INSERT RETURNING +
  `enqueuePush(tx,rows)` in the business transaction. INSERT SELECT joins active
  recipient, enabled account/type, same-owner active endpoint/live session and
  existing recipient SQL ACL; require ready runtime and each enabled_since <=
  notification.created_at. Snapshot generations; expire event+1h; unique conflict
  ignored. No network, backfill or preference/subscription row locks; DB failure
  rolls back the mutation. Existing event transaction timestamp is the cutoff:
  boundary races may conservatively skip, never replay older events.
- Off/on races: generations and enable cutoff invalidate a late uncommitted enqueue
  even if eager cancellation missed it. Preference writes acquire no resource
  locks; registration/revocation lock account then subscriptions by ID. Worker
  commits lease before preference reads: no delivery->preference lock inversion.
- POST: lock account/check revision; lock/recheck active current session FOR KEY
  SHARE. Confirm requires matching bindingId and active/unexpired same-owner,
  same-session/key/keys endpoint; else409. Enable requires bindingId null, explicit
  UI action; create/rebind rotates binding/time, cancels old work, increments revision.
  Already active same tuple is idempotent. Never transfer another user's endpoint
  (409, local unsubscribe/new subscription recovery); never auto-enable a revoked one.
- Logout/admin/password/disable: revoke bindings/cancel rows, increment affected
  account revision, then existing session deletion, in the same transaction.
  Single-session logout preserves other devices. FK SET NULL, active-user/session
  expiry checks fail closed. Push revoke-all does not revoke sessions/API tokens.
  Browser unsubscribe/local cleanup is best effort after server logout, never a
  condition for it. Active same-binding confirmation refreshes expiry without
  changing revision; expired/revoked binding needs explicit enable.

Cookie enrollment uses cookieOnly + existing X-Requested-With/origin CSRF, deriving
identity/session from server context. Preferences/resolver deliberately allow
bearer scope; tokens cannot enroll/manage browser credentials. Revoke clears lease
fields so a stale acknowledgement cannot resurrect delivery.

## 5. Verified transport seam

No installed web-push (`npm ls --all`). Bounded public research, 2026-11-12:
registry **web-push 4.0.0**, ESM/Node>=16, no advertised bundled types;
[tagged README](https://github.com/web-push-libs/web-push/blob/v4.0.0/README.md),
[source](https://github.com/web-push-libs/web-push/blob/v4.0.0/src/web-push-lib.js),
[index](https://github.com/web-push-libs/web-push/blob/v4.0.0/src/index.js).
Nothing installed/sent. Approve/pin dependency and verify Node22/Vite bundle before
adoption; use a narrow local server declaration for the inspected API, not any.

Verified named export `generateRequestDetails(subscription,payload,{vapidDetails,
contentEncoding:'aes128gcm',TTL,urgency:'normal'})` returns POST endpoint/headers/Buffer
without network. sendNotification accepts an HTTPS agent, but only socket-inactivity
timeout, unbounded response accumulation and endpoint-bearing errors. Therefore use
**generateRequestDetails + bounded node:https wrapper**, not its sender/custom crypto.

Mandatory transport:

1. Validate/canonicalize HTTPS URL.href: default443, no userinfo/fragment/literal IP,
   exact ASCII hostname in operator-configured WEB_PUSH_ALLOWED_HOSTS, no wildcard.
   Validate before crypto and connect; returned method/endpoint must still match.
2. Reuse `publicLookup` from safe-fetch: every resolved address public, actual socket
   uses pinned validated lookup; retain hostname for TLS/SNI. agent:false, no proxy,
   redirects, global agent, caller headers/cookies, GCM key or global VAPID state.
3. Absolute 5s abort including DNS/TLS/body; response <=8KiB, headers <=16KiB;
   destroy/settle once and clear timers. Keep only status and Retry-After
   (finite 0..86400 seconds, HTTP-date supported); discard body/raw errors.
4. Per-request VAPID headers; <=1KiB payload; TTL = remaining whole seconds to event
   expiry, skip <1. Sanitize all library/network errors before existing error logger;
   never log endpoint, keys, Authorization or provider bodies. Unknown hosts ->400,
   not an unsafe fallback/universal-browser claim.

## 6. Shared bounded dispatcher and activation runbook

Exact-path interception after safe no-store/body/error middleware, **before**
global CSRF/pmg_ bearer parsing. GET only; other method404, query/body400,
any Cookie403, missing/wrong scheduler bearer401, valid auth/bad sender config503.
No prefix exemption. CRON_SECRET compared through SHA-256/timingSafeEqual with
bounded header length; ordinary API tokens never qualify.

| Environment | Contract |
| --- | --- |
| PUSH_ENABLED | Only literal true permits enqueue/send; default false. |
| WEB_PUSH_VAPID_PUBLIC_KEY/PRIVATE_KEY/SUBJECT/KEY_ID | Valid matching P-256 pair, real mailto/HTTPS contact, bounded keyId. Rotation revokes bindings/re-enrolls; no multi-key service. |
| WEB_PUSH_ALLOWED_HOSTS | Required unique comma-separated exact ASCII DNS hosts; no wildcard/IP/port/empty member; operator verifies intended providers. |
| CRON_SECRET | Separate random 43..128 base64url characters, not pmg_-prefixed; no argv/URL/repo/log. |
| PUSH_SCHEDULER_MODE / PUSH_SCHEDULER_INTERVAL_SECONDS | disabled default, manual diagnostics, scheduled only after operator approval; scheduled interval integer60..300 seconds, not tier auto-discovery. |

Ready iff enabled + valid HTTPS APP_URL/config/keys/hosts + scheduled mode + last
completed heartbeat age <=3×declared interval, not future. Localhost exception only
isolated dev. Reason precedence: disabled, configuration, scheduler_unverified
(mode/heartbeat absent), scheduler_stale, null. Not ready ->null publicKey/keyId.
Config/enqueue statically disabled fast paths never query new tables; other push
routes require the approved migration. Heartbeat is observed completion, not proof
of future cadence/support. Sender secrets never become VITE_ variables.

Per invocation: **20-second absolute budget, maximum 20 deliveries, concurrency 2,
5-second HTTPS, 45-second lease**; worker DB statement/lock timeout 2 seconds. No send with <10s remaining
(network/ack/heartbeat margin); abort at budget, leave unprocessed work durable.
Verify/configure Node function limit >=30s before activation. No resident worker,
setInterval, deferred promise or post-response send. Sending rechecks readiness;
manual/disabled/stale/absent-heartbeat invocation sends nothing. Successful bounded
completion including maintenance/diagnostic calls writes DB-clock heartbeat;
auth/config/DB failure does not. Next eligible events can queue after readiness;
never backfill missed history.

Claim due pending/expired leases with SKIP LOCKED and attempts<5; set token,
increment attempt, commit, then that attempt may send. Expired fifth lease fails,
never a sixth send. Before every send recheck generations/cutoffs, unread event,
active user, same-owner live session, endpoint/key version and current recipient
resource/project SQL ACL (moves/private notes/deletes, no admin bypass). No transaction
across HTTPS; acknowledgement CAS matches lease token. In-flight sends are irretractable.
`claimed` counts this call's leases; accepted/retried/terminal count successful CAS
outcomes for those leases, not cleanup. budgetExhausted means the time/headroom or
20-delivery bound stopped processing, not a claim that the queue is empty.

| Outcome | Action |
| --- | --- |
| 2xx | accepted, never claim displayed/read. |
| 404/410 | revoke endpoint generation/cancel its work only. |
| 429/5xx/network/timeout | Five total attempts; retry delays60,120,300,900s ×(1+uniform0..0.2), valid Retry-After lower bound, event expiry wins. |
| 401/403 | failed credentials; stop new sends this invocation, sanitized alert; no mass endpoint deletion/circuit-breaker service. |
| Other 3xx/4xx/invalid payload | failed, no blind retry. |

Cleanup respects the same deadline, maximum 20 rows per cleanup category per call:
expire work/bindings, purge terminal delivery metadata and revoked endpoint/key
material after 7 days. Retain only owner/hash
collision tombstone; its retention approval is a rollout gate. Account lock precedes
binding changes during cleanup too. Flag-off cannot recall provider-accepted messages.

**Deliver runbook/examples later; do not provision/execute here:**

1. Ship disabled, empty placeholders, no active crons entry. Code/mock builds on both
   targets do not require paid services. Migration/secret approval precedes activation.
2. Isolated DB/origin/keys/hosts, manual diagnostic endpoint calls; UI remains
   unavailable until separately authorized scheduled mode/observed heartbeat.
3. Vercel example only: `{"crons":[{"path":"/api/internal/push/dispatch","schedule":"* * * * *"}]}`.
   Verify entitlement: documented Cron is legacy, Production-only, no failure retry;
   Hobby daily cadence insufficient. Paid cadence is **not approved**. An approved
   external scheduler may call the same route, no provider SDK.
4. Self-hosted one-shot: `curl --fail --silent --show-error --max-time 25 --config /run/secrets/prismage-push-dispatch.curl`
   from approved OS cron/timer; trusted URL/header in0600 file, no secret argv/new
   resident push service. Never configure/restart the production instance here.
5. Actual Vercel cadence test needs an approved test project's Production-labeled
   deployment with non-production resources, not Preview/current production. Test
   bounded calls/overlap/recovery/routing on both targets. Record actual device/cost
   evidence, not SLA (~43,200 minutely calls/month).

## 7. Browser and notification resolver

Normal `/settings/notifications`, outside admin mode: account master, six type
switches, save/error states, support/permission/enrollment distinction and device
list/revoke/enable. Reuse shadcn/i18next. No permission prompt on login/load/type save.
Prepare worker/config; explicit Enable confirms chosen account consent (PATCH master
true), requests browser permission, then POST enable with current revision/bindingId
null. Failure never shows enrolled; enabled-with-no-device is an explicit valid state.
Background confirm uses saved bindingId/current revision, never auto-retries409 as
enable. Reconciliation cannot resurrect revoked devices.

Root `/push-sw.js`, no fetch/offline API/app caching; manifest id/start_url/scope `/`,
standalone/icons, self-only worker-src, correct MIME/revalidating worker headers on
both hosts. Explain feature detection, denied permission, iOS/iPadOS Home Screen
installation (documented16.4 baseline), managed/private contexts and OS delays.
No tested browser-support claim before actual versions/provider hosts are recorded.
VAPID private key/dispatcher secret never reach browser; locally generated subscription
keys go only to authenticated same-origin enrollment, never bundles/logs/inventory.

Strict payload: `{v:1,notificationId:UUID,bindingId:UUID,expiresAt:ISO,locale:'en'|'it'}`,
unknown user locale ->en. Worker bundles localized generic "Prismage" / "New activity
is available", public icon, tag bindingId:notificationId, renotify false. Non-English
strings only in locale resources. No resource/actor/status/team/content/Blob URL or
credential. Dedup: tag plus expiring IndexedDB100 event IDs, oldest/expired eviction;
best effort, not exactly-once. Known stale bindings ignored best effort; browser
fallback/already accepted OS messages cannot be guaranteed absent after logout.

Click constructs only `/?notification=<UUID>` on trusted origin; focus/open and
resolve via GET by ID, not latest50. Reuse current authorized context projection
and SQL readability; other owner/moved-unreadable/deleted ->404, no cached content.
Selection does not mark read. Safe-return helper shared by login/password/Google
allows `/`, existing `/cli/activate` behavior and exactly `/?notification=<canonical
UUID>`; reject extra query/fragment, external origin, controls/backslash. Preserve
ID across login, no arbitrary redirect.

## 8. Phased work packages and acceptance

Definitions only; coordinator creates tracked tasks **after review**. Start from
then-current main; sole integrator handles shared seams, no stale-file replacement.

| Package/owner | Owned interfaces/files; exit gate |
| --- | --- |
| W1 contracts/data — mechanical after freeze | `shared/src/push.ts`, shared error addition, `server/src/db/schema/push.ts`, new `drizzle/*` and tests. Export schema/DTO/defaults only; `ensurePreferences` and preference mutation service belong to W2, not W1. Exit: DTO/default/constraint/owner-FK tests, reviewed SQL; no production execution. |
| W2 account/ACL — security reasoning | `server/src/{routes,services}/push.ts`, `server/src/authz/notifications.ts`, notification resolver and auth lifecycle functions. `readableNotification(actor,id,db)` ->existing Notification/404; `revokePush(tx,userId,sessionId?)`. Depends W1; revision/off-on/session/CSRF/scope/cross-owner tests. |
| W3 sender/outbox — security reasoning | `server/src/services/{notifications,push-delivery}.ts`, `server/src/lib/{web-push,push-config}.ts`, narrow `server/src/types/web-push.d.ts`. `enqueuePush(tx,rows)`, `dispatchPushBatch({db,clock,random,transport,deadline})`, `sendWebPush(subscription,payload,{signal})` ->sanitized `{status,retryAfterSeconds}` or safe typed failure. Depends W1/W2; SSRF/rollback/lease/retry tests. |
| W4 clients — UI owner + separate mechanical CLI owner | `web/src/features/push/*`, `web/public/push-sw.js`, manifest/icons/locales and dashboard ID selection; `cli/src/commands/push.ts` and notifications extension/tests/help/coverage/skill docs atop alignment work. Depends frozen W2; mocks prove contracts, not real delivery. |
| W5 integration — sole shared-seam owner | `server/src/app.ts`, env/example/barrels, auth safe-return/logout wiring, web routes/menu/index/i18n, packages/lock, CLI parser/version seams, README/scheduler examples, E2E/build tests. Depends verified W1–W4; no production migration/activation without separate approval. |

Test paths below are relative to `server/src`, except explicit shared/web/CLI/E2E paths.

| Test owner | Required assertions |
| --- | --- |
| W1 `shared/src/push.test.ts` + `db/push-migration.test.ts` | All six defaults/toggles/masterfalse, unknown/empty DTOs, ownership FKs and rollback-safe additive schema. |
| W2 routes/push.test.ts + resolver/auth tests | Revision conflicts; stale Enable after revoke; off/on vs uncommitted enqueue; current/other-session logout; admin/password disable; ACL/moves/private task-owned notes/deletion; no admin bypass. |
| W3 services/push-delivery.test.ts + lib/web-push.test.ts | Duplicate claims, expired leases/fifth attempt, crash-after-acceptance, stale ack/cancellation, read-before-send, TTL/Retry-After, bounded budget; DNS/mapped/private/mixed addresses, pinning, redirects/proxies, slow-drip/oversized responses; no leaked payload/log/error secrets. |
| W4 `web/src/features/push/push.test.tsx` + `cli/src/commands/push.test.ts` | Gesture/denied/unsupported/save failure, multi-device/account switch, no cache/prompt loops/re-enable, safe-return; exact CLI routes/bodies/scopes/rawJSON/errors and exception inventory. |
| W5 e2e/push.spec.ts + route/build/release tests | Exact scheduler auth bypass only, pmg_/cookie rejection, invalid/stale/missing config fail closed, disabled shipping config; cross-target bundle/MIME/CSP/routing; bumped aligned CLI version, tarball/prebuild and previous-release dismissal notice regression. |

Full typecheck/lint/tests/build use an isolated approved test DB (server setup
migrates); never production fixtures. Distinguish **supported code** (shared bounded
route, configuration/fake transport, builds) from **activated** (approved migration,
keys/hosts, observed cadence, real-device display). HTTP2xx/build is not delivery
proof. Observe sanitized counts/queue age; age>5min/credential failures alert via
existing channels, not another push subsystem.

## 9. Remaining gates

### 9.1 Coordinator review amendment — normative implementation baseline

Coordinator review on 2026-11-12 accepts the conservative design choices for disabled-code
implementation: generic private-content-free payloads, session binding, consent generations,
read-before-send cancellation, bounded durable outbox, stated timeout/retry/device/retention
limits, and a pinned reviewed `web-push` crypto-only adapter with SSRF-safe `node:https`
transport. These are implementation decisions, not claims of maintainer infrastructure,
paid-tier or production activation approval. Review installed package metadata/source and
Node/Vite compatibility before adopting it; stop on incompatible API/security findings.

**Do not assume production databases are separated by origin.** Vercel and the running
self-hosted instance can share the production DB. Apply these requirements in every phase:

- Preferences are account-wide across origins. Add canonical `origin` (HTTPS URL.origin,
  server-configured APP_URL only) to subscriptions and deliveries. Add a unique subscription
  key `(id,user_id,origin)` and enforce delivery ownership with a composite FK using those
  columns. Subscription endpoint-hash uniqueness remains global to prevent ownership
  transfer. No request-supplied origin/session/user authority.
- Enrollment, device inventory, current-device revocation, delivery enqueue/claims/cleanup,
  capability, key-rotation handling and dispatch must be scoped to the current configured
  origin. Neither instance may send, expire, revoke for key mismatch, or claim another
  origin's work. Deliberate account-wide master/type disable, revoke-all, and session/account
  revocation cancel affected records across origins; user-owned single-device DELETE is
  restricted to the current origin. Global endpoint uniqueness conflicts return generic409.
- Dispatcher heartbeat key is `push.runtime.v1:<sha256(canonical origin)>`, never the shared
  bare key. Validate active key IDs/configuration only against the current origin. Separate
  VAPID/scheduler secrets may be configured per origin. Identical key IDs on distinct origins
  are not evidence that keys/configuration are interchangeable. Heartbeat freshness of one
  instance must never enable another instance. Add cross-origin fixtures for all these cases.
- Session IDs/types/FKs and schema conventions must match the actual current repository;
  resolve mechanical types from existing schema, not the illustrative `text` in this plan.
  W1 owns only DTOs/defaults/schema/migration/tests; W2 owns stateful preference/auth services.
  Shared schemas validate canonical browser-key encoding and the exact uncompressed 0x04
  point prefix; W2 must additionally validate P-256 curve membership with built-in server
  crypto before persistence. Never treat a correctly sized key as cryptographically valid.
  All changes remain on the integration branch until independently verified. No production
  migration, secret generation/provisioning, active schedule or feature activation here.


Before coding: coordinator accepts/edits this contract and proposed dependency,
transport, limits/read-cancellation/retention. Do not delegate architecture/privacy/
SSRF decisions to mechanical implementers. Before activation/self-hosted integration:
separate production migration, secrets/contact/host policy, scheduler/budget/tier/
cadence and tombstone-retention approvals; record tested devices. Missing cadence
means unavailable/off, never purchase or promise timely push. These operational
conditions do not block disabled-code implementation after review.

This prerequisite task implements/installs/migrates/provisions/merges/deploys nothing
and accesses no production instance, DB, services or reserved ports.

### 9.2 Approved task-note event extension (2026-11-13)

The coordinator approved `task_note_added` under `agent-task-note-notifications.md`: real note ID, null content-free payload, existing active subscriber plus task/note read checks, no author event, successful mentions taking precedence, and push default false. Missing stored switches remain false; explicit opt-in uses the existing revision/generation cutoffs and does not change account/browser consent. The initial type vocabulary/examples above now include this sixth approved type; unknown future types remain rejected/off.

Preparing the additive `notification_type` enum migration and testing on a newly verified disposable loopback-only `prismage_test*` database are authorized for this implementation. No production migration, deployment, browser permissions or real pushes are authorized. Section 9.1 origin isolation remains unchanged. Release requires explicit production migration approval and matching server/web/CLI consumers across shared-DB instances before the new producer emits events; old strict schemas cannot safely consume the expanded type vocabulary. CLI integration target is 0.7.0 over released 0.6.0.
