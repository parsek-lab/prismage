# Implementation-spec handoff review

## Status and scope

**Not ready for an unrestricted independent-agent handoff.** Documentation corrections below preserve recorded product decisions. Unresolved conflicts remain decisions for the maintainer, not instructions to select whichever rule is easiest to implement.

Reviewed: `AGENTS.md`, `PLAN.md`, `00-architecture.md`, tasks 01–06, and `07-08-collaboration-search-audit.md` (including task 09). Changes are confined to `specs/`; no application code, account actions, worker launches, repo initialization, or commits. At review time this directory is not a Git repository and contains no application implementation to execute. `PLAN.md` still says “None blocking”; that statement does not resolve the blockers identified here.

## Changes made

### Foundation and core

| File | Clarifications/corrections |
| --- | --- |
| `00-architecture.md` | Correct root migration path; Node rather than Edge; API/SPA routing precedence; previously required node-server/markdown libraries added to the list; validation/error/envelope exceptions; phase-aware env loading, test URL isolation, app-origin handling, and postgres-js pool constraints. Existing strict sequential order retained. |
| `01-bootstrap.md` | Remove inconsistent deprecated `hono/vercel` prescription in favor of architecture's default app export; clean-checkout/shared build requirements; env loading; no empty migration or live auth/Blob prerequisites; routing verification and local-workflow conflict made explicit. |
| `02-auth-users-groups.md` | Clarify trusted server-side Google exchange versus unverified JWT decoding; claim checks, normalized email, flow-cookie cleanup, session rotation/status checks, CSRF/CORS, transactional race guards, separate self/admin PATCH schemas, user-scoped UI cache clearing, and security tests. |
| `03-clients-projects.md` | Temporary authz is not deployable; team membership does not confer manage; client/nested filtering, transactional references, explicit shorthand routes, and out-of-process E2E session seeding rather than an HTTP backdoor. |
| `04-permissions.md` | Preserve task 03 exports; distinguish creation from existing-item mutation; SQL alias contract, read-hiding, share validation/cleanup, and staged item matrices; call out unresolved policy conflicts rather than resolve them. |

### Feature and delivery specs

| File | Clarifications/corrections |
| --- | --- |
| `05-properties.md` | Correct blanket project-write wording; PATCH/tag replacement semantics; visible-source autocomplete/casing; literal ILIKE matching; safe URL schemes. |
| `06-assets.md` | Correct `access` option placement and SDK-version assumptions; exact owner/path upload binding; source-asset authorization; CSRF-compatible SDK headers and signature-verified callback handling; registration races, MIME caveat, conditional reads, scoped signing, cache separation, and regression tests. Unresolved link and lifecycle decisions remain blocked. |
| `07-08-collaboration-search-audit.md` | Explicit CRUD mounts; notification read-time authz and recipient safety; search filtering/ranking/snippet constraints; earlier-phase audit retrofit responsibility; release/preview migration isolation; correct `X-Frame-Options` header name. |
| `REVIEW.md` | This decision register, upstream verification, risk assessment, and conditional parallelization proposal. |

## Unresolved decisions — maintainer approval required

### D01 — Bootstrap/deployment contract (blocks 01 production acceptance)

- `PLAN.md` phase 1 requires `vercel dev`; architecture explicitly says Vite + Node and `vercel dev` is not required. Confirm which acceptance criterion governs; neither file outside `specs/` was changed.
- Confirm the exact supported filesystem catch-all spelling (`api/[[...route]].ts` is prescribed), rewrite destination/preserved pathname, `/api` root behavior, and project framework preset for the combined Vite SPA + Node function. Current official examples prove single-entry Node Web handlers, not this exact optional-catch-all configuration. Do not claim the latter is deployment-tested.
- Freeze compatible dependency/tooling majors and workspace export/build strategy: Zod + validator/resolver, React Router, Tailwind + Vite/shadcn, lint/TypeScript tooling. The library list fixes choices but not integration versions; lockfile changes need one owner. Node 22 satisfies the existing minimum; do not silently select Edge or a different package manager.

### D02 — Identity, sessions, and membership lifecycle (blocks 02)

- **Arctic is deprecated:** the maintainer must accept continued use of the fixed library or approve a replacement separately. This review does not replace it. Decide persistent Google `sub` binding and behavior when the same verified email presents a different subject or a Google account changes email; schema currently stores email only. Google recommends `sub` as the stable account identifier. An OAuth nonce policy is also unspecified; state/PKCE remain mandatory.
- Define `SESSION_SECRET`'s actual purpose: random opaque hashed sessions do not inherently use it, yet it is a required env variable. Do not invent a JWT/signed-session format or silently delete the variable. Confirm whether the specified indefinitely sliding 30-day session needs an absolute lifetime; no absolute limit was added.
- Define supported admin status transitions (`invited`/`active`/`disabled`), reinvite/reactivation behavior, and Team auto-membership after role changes. First-login members join Team, bootstrap admin joins Team, invited admins are not explicitly added, and guests must never join Team; manual system-group membership and member→guest transitions must enforce a consistent rule. The replace-membership API also lacks a membership-detail response/read endpoint for its admin editor.
- The active-user directory deliberately exposes emails to all authenticated users, including guests; group lists are membership-restricted. Confirm the resulting sharing-picker scope without silently broadening discovery. OAuth/session abuse throttling and trusted-client-IP handling are unspecified; assess these before public deployment rather than inventing an in-memory serverless rate limiter. Freeze what `/auth/me` and each user/group response may expose, and case-insensitive invite/uniqueness semantics.

### D03 — Core schema and API details (blocks 03 and shared contracts)

- Explicit FK delete/nullability/default constraints are missing for many user/group references, sessions, and later items. Group deletion can conflict with required project `team_group_id`; choose reject, reassignment, or another recorded policy. Project owner/creator deletion behavior must be explicit even if users are currently only disabled. Freeze shared enum declarations and timestamp/update semantics rather than create incompatible enums in different features.
- Define owner-transfer eligibility (active users? guests? team membership?) and team-group reassignment checks on PATCH, including resulting loss of access. Creation restricts team choice but PATCH does not state the equivalent check. Project-level `write` currently does not permit status changes, whereas task UI/collaboration suggest a quick status selector; confirm that manage-only remains intended.
- Freeze client/project DTOs and mutable-field limits: optional versus nullable notes/descriptions, reference projections, archive filters/defaults, boolean query parsing, list sorting, q bounds, and create/update/delete status codes. The 200-row cap without pagination may truncate users or picker vocabularies; decide how consumers detect truncation. “All routes call authz” currently has no named client helper; define the shared client-policy entry points rather than copy role checks across routes.

### D04 — Permission policy and share identity (blocks 04–08)

- Resolve explicit guest write versus `team: same level as project (guests: read)` and task 06's blanket “guest read-only” test. A guest explicit-write case must have one expected outcome across every feature. Also reconcile “Editing/deleting: creator, or project manage for team” with “guest with explicit write share can edit”: is that project share, item share, and does item write apply to team items? Preserve creator/manage-only edits unless the maintainer explicitly changes them; project write alone is not enough under the current text.
- Does private-item creator/share access require parent-project read access? What happens after project/team access is revoked, or when an item-only grantee cannot open the project URL? Define direct endpoint, nested list, search `projectId`, parent labels, and deep-link behavior together. Decide whether a creator retains mutation rights after losing project access.
- Who may change `visibility`, change grants, delete, or re-share? Current text explicitly lets an item write grantee replace shares, potentially disclosing private content to others. Confirm that delegation is intended. Define whether item shares on team items are meaningful and whether they survive a visibility change. Team-item creators after transfer and project-manager cascade deletion of private children also need explicit tests.
- `shares.resource_type='asset'` identifies one UUID, but privacy belongs to `project_assets`, whose PK is `(project_id, asset_id)`. Choose a stable per-link identity or another explicit share model; do not choose global asset shares accidentally. Freeze resource/grantee existence and cascade cleanup semantics. Task 04 arrives before child tables: real endpoint tests must be completed in each owning feature, not skipped forever.
- Sharing pickers cannot currently discover arbitrary groups: non-admins list only their own groups. Confirm intended grantee eligibility/discovery (own groups only or a separately authorized directory). Keep the current user/email directory decision visible rather than treat convenience as permission to expand it.

### D05 — Property vocabulary contracts (blocks 05)

- Global tags preserve original display casing, including casing created only on a hidden item. Decide whether tags are intentionally public vocabulary or whether readable properties need their own authorized display spelling. Returning a globally chosen hidden spelling can violate “no private key/tag leaks”; filtering associations alone cannot repair that schema ambiguity.
- Freeze case normalization/Unicode rules, duplicate input tag treatment, exact key/tag filtering semantics, suggestion q bounds/empty query behavior, deterministic ordering, and key grouping casing. No arbitrary choice was added to the schema.

### D06 — Assets, uploads, delivery, and deletion (blocks 06 and asset search)

- Reconcile per-link privacy with global uploader read and global admin delete. `linked_by` is the private-link creator but `uploaded_by` bypasses link privacy; admin may delete an asset they cannot read. Link/unlink project-write rules can bypass task 04's private-item mutation rules. Confirm these overrides or amend policy explicitly. Freeze per-link identity from D04, visibility update route, re-link duplicate behavior, link metadata exposure, and whether unlink destroys link grants.
- Freeze a server-owned pending-upload contract (persistence, opaque identifier, expiry, exact path/owner/project binding, consume/retry behavior) before coding. `head(pathname)` alone allows registration theft. Upload token requires `projectId` while registration allows unlinked files; decide whether unlinked direct upload is supported and who may create unlinked external links. File registration lacks an explicit `kind:'file'` discriminator. Per-file limits alone do not bound repeated uploads/storage costs; decide whether upload rate/count/storage quotas are needed before public deployment. No pending table/new endpoint or quota mechanism was invented in this review.
- Add the missing authorized asset-list/search endpoint for “Link existing asset”; define filename/name limits, URL limits, file/link nullability and mutually exclusive fields, integer byte limits, and the fixed MIME allowlist permitted in settings. SVG must remain attachment-only, including signed delivery and preview behavior. Stored MIME is attacker-influenced metadata, not file-content validation; no antivirus/sniffing requirement was invented.
- Set one tested delivery policy: current task 06 threshold is >50 MB; PLAN says avoid proxying >100 MB; neither explains Vercel's documented 4.5 MB non-streaming limit, streaming-duration constraints, Range/206 media seeking, or what to do without signed support. Private-read minimum 2.3 is not a signed-URL minimum. SDK 2.8.2 supports signed URLs; lock and test a compatible version. Confirm acceptable <=5-minute bearer access after revocation and verify attachment/Range headers on the signed path. Do not proxy an unbounded 5 GB fallback or promise large previews without a test.
- Choose deletion/retry behavior when blob deletion fails: deleting DB rows first may leave unrecoverable billed/private objects, while best-effort deletion is expressly required. Specify warnings response shape, retained retry information, treatment of abandoned/failed-registration uploads, and races with link/registration/download. A new cron/queue is not approved by this review.

### D07 — Collaboration and notifications (blocks 07)

- Freeze task description bounds/nullability, task status default, PATCH bodies, deletion/status responses, date-only serialization, and the cross-project `/tasks` UI API. Description/project metadata and notification payload schemas cannot remain arbitrary JSON for independent agents.
- Decide behavior when a task assignee can read the project but not its private task: reject assignment, require a preexisting item grant, or another explicit rule. Assignment must not implicitly grant access. Define notifications for reassignment/unchanged assignee, group share changes, self-notification exclusion, and mention parsing/duplicate/edit semantics.
- Live due-soon rows have no stored notification UUID/read marker, yet APIs require `:id/read` and `read-all`. Choose stable identities/read-state storage or explicitly non-dismissible reminders. Define unread counts, deterministic merge/deduplication, overdue inclusion, date window inclusivity, timezone, and how revoked/deleted resources affect stored rows.

### D08 — Audit/search boundary and failure semantics (blocks 08; foundation required for parallel proposal)

- Freeze action enum/allowlisted metadata and helper signature, transaction coupling, and audit-write failure policy. Earlier tasks cannot call a nonexistent helper; current sequential task 08 must retrofit them. If audit foundation moves earlier for parallel work, approve that schedule change explicitly. Asset unlink and client/property/note/task mutations are not all in the mandatory audited action list; do not expand it silently.
- Audit admin visibility includes ids/actions associated with private resources although admins cannot read their content. Confirm acceptable metadata/title exposure; never hydrate private names or values. Actor FK retention and deletion semantics remain unspecified.
- Freeze search type enum, titles/snippet lengths, global deterministic tie-breaking, result deduplication for multi-project assets, and whether unlinked uploader-owned assets belong in search. PLAN's search list is narrower than task 08 (tasks/assets added); confirm task 08's broader scope. Search parent projections depend on D04. Check Neon `pg_trgm` privilege/index support in the actual environment.

### D09 — Release gates and execution schedule (blocks 09; parallelism needs separate approval)

- Vercel has build deployments, not an implicit universally serialized release phase. Decide who runs production migrations, at what gate, against which database, with what concurrency/rollback/recovery policy. Use committed migrations only. Preview credentials/stores and OAuth callback origin isolation require explicit setup; do not attach production resources automatically.
- Architecture mandates strict sequence and commits per task. The parallel plan below is **a proposal only**, not authorization to change that order. Repository initialization belongs to task 01; Git worktrees cannot be used in this directory until a repository/base commit exists.

## Upstream feasibility verification

Checked against official documentation/source and published package declarations available during this review. Documentation/source checks are not live integration tests. Current upstream pages may describe APIs newer than a minimum dependency version.

### Node/Vercel and database

| Claim | Evidence and verdict |
| --- | --- |
| Single Node Hono function is feasible | [Vercel Node runtime](https://vercel.com/docs/functions/runtimes/node-js) documents a single `api` entry with a default `{ fetch }` Web-standard handler and rewrites. [Official Hono guide source](https://github.com/honojs/website/blob/main/docs/getting-started/vercel.md) default-exports the app. This supports the architecture; exact optional catch-all + SPA configuration remains untested. |
| `hono/vercel` is not a safe unspecified adapter choice | [Official adapter source](https://github.com/honojs/hono/blob/main/src/adapter/vercel/handler.ts) marks it deprecated for removal in v5. Keep Node default-app export already selected in architecture; do not switch to Edge. `@hono/node-server` is still needed for the separate local server. |
| Drizzle + postgres-js + Neon is feasible on Node | [Official Drizzle Neon guide source](https://github.com/drizzle-team/drizzle-orm-docs/blob/main/src/content/docs/pg/connect-neon.mdx) shows `drizzle-orm/postgres-js` and `postgres`. [Neon pooling docs](https://neon.com/docs/connect/connection-pooling) document transaction pooling and protocol-level prepared statement support; blanket claims that Neon always requires `prepare:false` are outdated. [postgres-js docs](https://github.com/porsager/postgres#readme) describe pool bounds, TLS, and prepared-statement controls. No actual Neon connection/migration tested. |

### OAuth and Blob

| Claim | Evidence and verdict |
| --- | --- |
| Arctic Google authorization-code + PKCE works as described | [Versioned official Google guide](https://github.com/pilcrowonpaper/arctic/blob/v3.7.0/docs/pages/providers/google.md) documents `Google`, scopes, PKCE exchange, and decoded ID claims. Published `arctic@3.7.0` source confirms `decodeIdToken` only decodes JWTs. [Google OIDC docs](https://developers.google.com/identity/openid-connect/openid-connect) explain trusted direct confidential-server exchange, issuer/audience/expiry validation, and stable `sub`. [Arctic official site](https://arcticjs.dev/) now states deprecation in July 2026: maintainer decision, not a silent library substitution. |
| Private client-direct upload is supported from Blob 2.3 | [Private storage](https://vercel.com/docs/vercel-blob/private-storage), [client upload](https://vercel.com/docs/vercel-blob/client-upload), and [SDK reference](https://vercel.com/docs/vercel-blob/using-blob-sdk) document private access, `upload`, `handleUpload`, token constraints, and localhost callback limitations. Published 2.3.0 client declarations support custom token-request headers. `access` belongs to `upload`, not `handleUpload`. `handleUpload` uses the static read/write token; an OIDC-only flow would require a different SDK contract. |
| Signed GET is supported, but not guaranteed by `>=2.3` alone | [Official signed URLs](https://vercel.com/docs/vercel-blob/vercel-signed-urls) documents `issueSignedToken` and `presignUrl`, scoped operations/pathnames/expiry. Compared official npm tarball declarations from [package metadata](https://registry.npmjs.org/@vercel/blob): neither export exists in 2.3.0; both exist in current 2.8.2. No claim about the first signed-URL release is made. A `downloadUrl` is a disposition URL, not a signed capability. |
| Proxy streaming/large files require more than a size threshold | [Function limits](https://vercel.com/docs/functions/limitations) document a 4.5 MB request/response payload limit. [Streaming docs](https://vercel.com/docs/functions/streaming-functions) describe Node streaming and duration constraints. Private Blob docs show `get()` streaming and authenticated browser revalidation. Do not generalize the non-streaming cap into a claim that all streaming fails above 4.5 MB; do not generalize streaming support into unlimited file delivery. Test selected adapter/runtime and signed media delivery. |

Some public doc URLs returned 403/404; official repository sources/versioned docs were used where available (not third-party tutorials). No Vercel deployment, Google login, actual private store, signed URL fetch, range request, or DB extension/migration was tested.

## Risk assessment

### Critical handoff risks

1. Divergent private-item/guest/share policies and undefined asset-link identity can expose content across projects or create grants on the wrong object.
2. Registration by arbitrary pathname and linking an unreadable asset can turn private storage into an ownership/access bypass; exact server-owned upload binding is mandatory.
3. Stale notification/search/autocomplete projections can leak private ids, text, or vocabulary after revocation, even if detail routes are correct.
4. Session/admin/bootstrap races and unverified client-provided identity claims can bypass access controls; claims must stay inside the trusted code-exchange boundary.
5. Preview or concurrent builds running migrations against production can damage live data; deployment setup is not a harmless build detail.

### Feasibility/operational risks

1. Deprecated Arctic and deprecated legacy Hono adapter require version-aware choices; “latest” snippets cannot be assumed compatible with fixed/minimum packages.
2. Large proxy responses, missing Range behavior, SVG attachment bypass on signed URLs, and long bearer lifetimes can defeat file-security/preview expectations.
3. Best-effort blob deletion plus missing abandoned-upload lifecycle can accumulate unrecoverable objects and costs. MIME metadata does not prove safe content; SVG/markdown remain untrusted.
4. Polymorphic shares, unspecified FK actions, alias-sensitive SQL filters, and independent migration journals can silently diverge without a frozen contract/integrator.
5. The 200-row cap, undefined DTOs/query semantics, and deferred audit retrofit leave consumer agents guessing; “done” requires integration tests, not matching local types alone.

## Conditional parallelization proposal

### Approval and contract freeze first

Current authorized order remains **01 → 02 → 03 → 04 → 05 → 06 → 07 → 08 → 09**. If the maintainer approves parallel feature work, first merge and verify 01–04, resolve D01–D04 plus each affected feature decision, and freeze these five contract areas in a reviewed base commit:

1. **Shared validation/HTTP:** feature subpath exports; exact request/response Zod schemas; role-dependent DTOs; enum ownership; date/nullability semantics; error/SDK exceptions; HTTP methods/statuses; limits and sort order. `shared` must remain browser-safe. Frontend and backend may run independently only after their DTOs are final.
2. **Authz:** authenticated user shape, SQL aliases/predicate signatures, retained task-03 exports, client and asset helpers, complete project/item action truth table, parent-access policy, per-link share identity, and mutation/visibility/share capabilities. A failing cross-feature matrix blocks every consumer.
3. **DB/migrations:** FK/enum ownership, creator/visibility fields, per-link/pending-upload schema, index/constraint names, audit schema/helper, settings keys. A single integrator owns `drizzle/`, the journal/snapshots, and schema aggregate exports; sequential Drizzle numbering is allocated centrally on the actual merge base. Feature agents submit schema changes/migration intent, not independently numbered generated SQL/journals. Never renumber/edit an already applied migration to solve a merge conflict.
4. **Integration seams:** one owner for root/workspace manifests, `package-lock.json`, `server/src/app.ts`, schema barrels, web router/header/project tabs/providers, i18n namespace registration, CI/config, and README. Feature modules use disjoint namespaced paths and locales; the integrator wires them into shared entry points.
5. **Infrastructure/tests:** FileStore/signing/upload-binding contract, early audit facade (or agreed task-08 retrofit ownership), notification event interfaces if needed, isolated DB fixtures and authz test factory, phase-aware env schema, and release gates. Test credentials/data are worktree-specific; no shared mutable test DB state.

### Worktree groups after freeze (proposal, not assignments)

| Group | Disjoint ownership | Dependencies and merge gate |
| --- | --- | --- |
| A — Foundation/integrator | 01–04; shared/authz contracts; all aggregate files, lockfiles, migration history | Sequential base first. Incorporate approved audit/FileStore/schema seams without claiming feature completion. Only this owner resolves cross-feature wiring. |
| B — Properties | Property service/routes/schema module, feature DTO module, property UI/components, `properties` locale, tests | Starts from verified A and D05. No edits to root exports/router/project tabs/journal. Full property privacy/suggestion matrix before merge. |
| C — Assets/settings | Asset/settings service/routes/schema modules, FileStore implementation, asset/settings UI and locales, tests | Starts from A, resolved D06, and approved Blob/upload contracts. Can run alongside B; external smoke verification remains credential-dependent. |
| D — Collaboration | Notes/tasks/notifications service/routes/schema modules, their UI/locales, tests | Starts from A and resolved D07. B/C are not logic prerequisites if shared contracts are frozen. Project-share notification hook edits belong to A, not competing authz writers. |
| E — Search/audit/deploy integration | Search/audit feature modules, authorized retrofit and release docs/config owned in coordination with A | Final backend integration depends on B/C/D schemas, predicates, and audit contracts. UI against frozen DTOs and deploy checklist drafts may start earlier, but completion/merge waits for their verified results and D08/D09. |

Within each feature, server and UI can use separate worktrees only with exclusive subdirectories and frozen DTOs; otherwise keep them as one group. Feature agents must not independently add shadcn components or dependencies into common files: request them from A. Disjoint worktrees prevent working-directory interference, not merge conflicts or security contract drift.

### Merge order and verification

1. Merge A; run clean install/typecheck/lint/test/build and authorization-contract tests. Initialize Git only as authorized task 01 work, not as part of this review.
2. Merge B, then C, then D (development may be parallel; this proposed deterministic merge order simplifies migration generation). After each merge, A generates the next migration once, wires the feature, migrates a fresh test DB, and reruns the full current matrix and standard checks.
3. Merge E search/audit retrofit; test all earlier services' audit actions, revoked-access notifications/search/suggestions/downloads, and namespace/deep-link integration. Audit foundation existing earlier does not count as completed audit coverage.
4. Merge deploy preparation last; verify clean production build/bundle and environment isolation. Maintainer separately approves/runs account actions, production migrations, and real smoke tests.

## Verification performed on this review

All target documents were read in full. Official docs/source and npm declaration checks above were fetched successfully unless explicitly marked unavailable. Documentation edits were re-read and checked for section/reference consistency, retained sequential-order language, and absence of application-file changes. Application tests/typecheck/lint/build are **not run**: this checkout contains specs/plan/instructions only, not an implementation. No claim is made that proposed security tests currently pass.
