# Notifications for new task notes — review contract

## Identity and readiness

- Parent: **notifica nota su task** (`884121b0-71aa-40de-b9fc-b052777f1b16`).
- Specification: **Agent specification: notifica nota su task** (`4a71c214-8565-453b-bbf2-0864ec2a1432`).
- Basis: local `main`, `4a349ea518bc424e67fac31b820a57980ba5c3ef`.
- Review: coordinator read the six specifications at `148c87d` and approved `task_note_added`, successful-mention precedence, author suppression, current subscriber/note ACL rechecks and default-off push with unchanged consent. Implementation may prepare/test an additive enum migration on a verified fresh disposable local database only. CLI release target: `0.7.0` (released base `0.6.0`). **Production migration/deployment remain separately approval-gated.** Keep both tasks `doing`.
- Implementation supervision: `prism-note-events-20261113`; actual Pi session remains `01a1d63b-bfe8-77c7-9cda-792258eecca0`. The original planning evidence below is historical; actual implementation results belong in the implementation report.
- Worker: `prismage-app:prism-specs`; Pi, `openai-codex/gpt-6.1-sol`, effort `high`; Pi session `01a1d63b-bfe8-77c7-9cda-792258eecca0`; supervisor task `prism-specs-20261113-1848`.

## Objective and existing evidence

Notify authorized existing task subscribers when a note is **created** on that task. Do not notify on ordinary note edits, unrelated project notes, or the author's own activity. Preserve mention notifications, subscription semantics, transactional delivery and privacy.

Inspected:

1. `server/src/services/notes.ts:createNote`: project write, task read/same-project/archive validation under task share lock, note insertion, `applyMentions`, DTO assembly in one transaction. Task notes store `projectId=null`, inherit their task's project/ACL, and may later have their own ACL or move to a project note.
2. `services/notifications.ts`: `applyMentions` deduplicates lowercase email tokens and only acts on newly mentioned active/team-sharing/read-authorized users; `authz/users.ts:mentionableFilter` suppresses the actor. Task-note mentions auto-subscribe. `notifyTaskStatusChanged` suppresses actor and uses `currentSubscriberFilter`; subscription rows alone are not authorization. `insertNotifications` stores and enqueues transactionally, returning rows and translating storage/enqueue failure to `500 INTERNAL_ERROR`.
3. `authz/task-subscribers.ts` rechecks active user and current task access. `authz/notifications.ts` has an exhaustive SQL type dispatch; unknown types are hidden. Notification list uses current readability **before** a 50-row cap; ID resolution is independent of the cap and read state. Assembly uses current authorized context after moves, not stale task names.
4. `shared/src/notifications.ts`, `server/src/db/schema/enums.ts` and `schema/notifications.ts`: five types; PostgreSQL `notification_type` enum, not text. Payload is null except task-status changes. Thus adding a real sixth stored type cannot safely be “no migration.” `notification_type_preferences.type` uses the same enum.
5. `shared/src/push.ts`, `services/push.ts`, `services/push-delivery.ts`: explicit type schema/defaults; account master default off; missing stored type preference is off for existing accounts; enqueue requires active consent, enrolled device, readiness and readability. Generic push payload contains IDs/expiry/locale, **no task or note content**. `notification-presentation.ts`, bell, dashboard `SelectedContext`, push settings and CLI all depend on the notification union.

## Proposed event contract

Use a new literal **`task_note_added`**, not a repurposed mention or status event:

```text
Notification.type         = task_note_added
Notification.resourceType = note
Notification.resourceId   = created note ID
Notification.projectId    = owning task's current project at creation
Notification.payload      = null
Notification.actor        = author (existing public-user projection)
```

- Add it to the null-payload arm of `notificationSchema` and `NOTIFICATION_TYPES`. No new payload fields, table, endpoint or request flag are necessary.
- Reuse `POST /api/projects/:id/notes` with `taskId`, and the existing CLI `notes create --task`. An update to a note is not a new-note event. A second distinct created note produces a separate event; this task does not promise HTTP POST idempotency where none exists.
- New event text: translated equivalent of “{{actor}} added a note to a task in {{project}}.” Use current project context, not a copied body or an unauthorized task title. Existing assembly gives note resources `context.taskTitle=null`; do not invent a task title in this field.
- Target the existing project notes view, as `note_mentioned` does. Dashboard selection loads the precise note through the existing note-detail hook. Expand the note-notification classification for both types; never treat a note resource ID as a task ID.

### Recipient selection and deduplication

Coordinator-approved policy: an actual mention notification takes precedence over a subscription notification for the same newly created note and recipient.

1. Before `applyMentions`, capture the task's currently authorized subscribers in the creation transaction, excluding author. Query subscriber rows with `currentSubscriberFilter`; also require each recipient to read the newly inserted note using existing item ACL helpers. Snapshotting first prevents a mention-induced subscription from creating a second generic event for the same operation.
2. Run existing mention processing unchanged in effect. Allow `applyMentions` to return the actual notified recipient IDs (internal additive return value; existing callers may ignore it). It must not return every parsed email or all mentionable users: only successful authorized notifications count.
3. Insert `task_note_added` for captured recipients minus the actually mentioned recipients, using one recipient set and `insertNotifications`. Existing nonsubscribers may still receive their usual mention; the author's mention/self event remains suppressed.

Do not exclude subscribers merely because their email appears in text: an unsupported/unreadable/non-team-sharing mention must not erase their otherwise valid subscriber event. Do not add a DB-wide uniqueness constraint: it could break repeat mentions/status changes; there is no existing cross-event notification dedupe guarantee.

### Readability after creation, movement and revocation

- Add the new type to `readableNotificationFilter`, checking the referenced note's current item read ACL. For task-owned notes additionally require current read on the current owning task; for a detached project note use its note ACL. No historical subscription is an ongoing read grant, and unsubscribing alone need not erase an already authorized historical event.
- Keep resource existence/project consistency checks in `assemble`, ownership checks in list/show, and current ACL rechecks in enqueue/dispatch. Do not let an inaccessible task's title leak through note context, payload, count, push or detail links.
- Existing `retargetNotifications(tx, 'note', ids, projectId)` handles task/project-note moves. Deletion or revoked note/task/project access hides the event and removes it from unread count. No new subscriber directory is exposed.

## Push defaults and migration gate

**Approved default:** in-app subscription event always exists for eligible recipients; push for `task_note_added` defaults **false**, analogous to noisy status changes. Never automatically grant account/browser consent.

- Add the boolean to `pushTypesSchema`, `DEFAULT_PUSH_TYPES`, push preference tests and translated push setting label/description. Existing accounts with no stored row for this future type remain false; newly initialized accounts store false. Explicit opt-in uses current revision/generation logic and must not deliver historical events.
- Keep generic `PushPayload` and service-worker wire version unchanged; this is not a new push-content protocol. Existing dispatch/privacy/cancellation rules apply. Preserve the normative origin-isolation rules in `docs/specs/push-notifications-contracts.md` section 9.1: preferences account-wide, but enrollment/enqueue/dispatch/heartbeat scoped to server-configured origin with current composite ownership FKs. Shared production storage is never evidence that another origin may send. No real device enrollment, permission prompts or test pushes.
- Amend the older push spec's frozen five-type vocabulary/default examples and `docs/cli/API-COVERAGE.md` explicitly after coordinator approval. This request adds one approved type; it does not authorize wildcard handling or auto-enabling unknown future types.
- Minimal future migration: additive value in PostgreSQL `notification_type`, with normal Drizzle journal/snapshot and isolated migration regression test. No notification/history backfill and no preference backfill are needed for false-by-default semantics. Respect PostgreSQL enum transaction restrictions: do not insert the new enum value in the transaction that introduces it; migrate before producers can write it.
- The coordinator must obtain explicit approval before any production migration; do not bypass this by deploying a producer that fails inserts, overloading an old event, converting the enum column to text, or silently omitting the new type. Implementers may prepare a reviewed migration only when their assignment permits it; this specification worker does not.

## Ownership, errors and compatibility

- Server: `services/notes.ts` creation path, `services/notifications.ts`, `authz/notifications.ts`; shared notifications/push contracts and enum migration metadata. Keep subscriber/authz helper changes minimal and avoid unrelated note/encryption/list consultation work.
- Web: `features/notifications/notification-presentation.ts` (note target, text, distinct color), `features/dashboard/selected-context.tsx` (new note case), existing push settings (enum-driven), and English/Italian `notifications.json` / `push.json`. Proposed sixth color: cyan (`border-l-cyan-500`), preserving five existing distinct colors. Dashboard layout ownership belongs to the dashboard task; integrate event support first.
- CLI: `cli/src/commands/notifications.ts` list/show round-trips new event; `commands/push.ts` accepts the new type through `PUSH_TYPES`; regression-test preference PATCH and unknown types. `notes create --task` needs no extra flag. Update help/type vocabulary, `docs/cli/API-COVERAGE.md`, `.claude/skills/prismage-cli/SKILL.md` and published coverage/skill copies through prebuild.
- Error behavior remains `400 VALIDATION_ERROR`, existing reference/task-archive errors, `401`, scope/CSRF `403`, concealed-resource `404`. A notification/enqueue failure aborts note, mentions, subscriptions and all notification rows in the same transaction. Do not catch and ignore notification errors after committing the note.
- Additive server JSON remains unchanged in shape, but old strict clients cannot understand a new union member or preference key. Ship a matching versioned CLI/web; document old-client update requirement rather than claiming transparent schema compatibility.
- Release: increment `cli/package.json`, lockfile `packages.cli.version`, `shared/src/cli.ts` together (basis `0.6.0`; select next available version at integration). Keep web dismissal version-scoped; test previous-release dismissal does not hide this release. `npm run build -w web` must regenerate CLI tarball and distributed docs; verify installed tarball version/notice before publication. No CLI bump/build occurs in this planning-only commit.

## Required tests and acceptance

| Scenario | Required result |
| --- | --- |
| Two valid subscribers, one author; create plain task note | Exactly one new event per other eligible subscriber; none for author. |
| Existing subscriber mentioned twice with mixed case | One `note_mentioned`, no generic duplicate; ordinary eligible subscriber receives one new event. |
| Newly mentioned nonsubscriber | Existing mention and auto-subscription only; no extra generic event during this note creation. |
| Subscriber disabled, lost project/task access, or note unreadable | No event/enqueue; no unreadable body/title/owner leakage. |
| Authorized subscriber's email present but mention processing rejects it | Still gets generic event if not actually mentioned/notified. |
| Project note or note edit without new mention | No `task_note_added`; existing edit-mention behavior unchanged. |
| Insert/enqueue/audit fault injection | No persisted note, subscription, mention or new-event residue. |
| Later ACL loss, note/task move, detach, deletion; own/foreign IDs | List/count/show/selected detail/dispatch recheck access; move context current; foreign/missing inaccessible IDs identical 404. |
| No preference row / existing account lacking type / explicit opt-in | Default false; no implicit consent or historical enqueue; generations/cutoffs retained. |

Extend `server/src/collaboration.test.ts` (mention parsing/self suppression/task-note autosubscribe), `server/src/teams.test.ts` (revoked subscriber/override behavior), `routes/notification-resolver.test.ts`, notification snapshot/context tests, push enqueue/dispatch tests with **fake transport**, shared schemas, CLI notifications/push tests, bell and selected-context web tests. A migration test uses only a disposable local DB. Include list/read/read-all compatibility and all six type labels/colors; dashboard integration must occur after this contract and tests are reviewed.

## Integration and actual checks

1. Coordinator approves new literal, precedence, default-off and migration plan.
2. Implement/test shared contract, producer, read ACL and preferences together; coordinator reviews before dependent dashboard code.
3. Integrate matching CLI/web and release validation; production migration remains separately permission-gated.

Document checks: all six specs passed Prettier; staged planning artifacts passed `git diff --cached --check`. Task-record validation confirmed all twelve records are `doing` with `agent` and all returned note counts match their recorded totals.

Actual checks: all applicable AGENTS and both CLI skills read; original/spec task details and all returned notes read with matching `noteCount`; listed source paths and relevant ACL/parent/dashboard test excerpts inspected; existing push specification type/default clauses and normative section 9.1 read. **No tests, DB connection, migration generation/execution, push transport or notification creation were used to verify this feature.** Future tests must use explicitly verified isolated local `prismage_test*`, never shared-production Neon; test setup itself executes migrations, so validate the target before invocation. Authorized handover notes on the specification subtask are administrative records, not feature-test notifications.
