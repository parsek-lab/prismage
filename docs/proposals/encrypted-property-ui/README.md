# Encrypted property UI proposals

Task `8ea2198c-c797-4b78-ad3e-9e23122b31c3` (parent `66babd02-4c98-4945-847c-fd348f6ad2ed`). Base: `fc166a1` (CLI 0.13.2).

**Status: UI proposals only.** Static HTML mockups. No cryptography, keys, app code, API, CLI or schema change. Not a cryptographic design or audit, and nothing here (including Step 0) is approved for implementation. The protocol, library, recovery material and enrollment design are open and need expert review.

Files:
- `proposal-a-contextual.html` — Proposal A, 13 panels (`a01`–`a13`).
- `proposal-b-encryption-panel.html` — Proposal B, 13 panels (`b01`–`b13`).

Open them directly in a browser (`file://`). They use no scripts, fonts, CDNs or network. Labels: `CURRENT` (actual main/CLI behavior), `PROPOSED WEB-ONLY FIX (Step 0)` (not implemented, not approved for coding), `FUTURE` (nonfunctional, needs an approved crypto design) and `DECISION GATE`. Panels that mix them label each frame. Fixtures are synthetic; no ciphertext, key or secret appears anywhere (masked values are a fixed-length bullet string).

## Established choices (parent notes, newer than the external plan)

- Encryption is optional **per individual** property or asset; no project-wide or automatic encryption.
- Property values must be obscured in the UI even when encrypted (note of 2026-11-14). Masking is not confidentiality.
- User-held recovery material outside Prismage is a goal; Google login alone is not recovery; no server custody.
- Asset-only decisions (browser decryption with the delivered-JS trust limit, explicit confirmation per new recipient, history + future access, content-only scope) are **not** extended to properties.

## Current facts (read-only, main `fc166a1`)

| Fact | Source |
| --- | --- |
| CLI creates/reads encrypted values with local manually shared AES key files; opaque versioned envelope; no browser UI, no auto key sharing, no Google recovery. | `docs/specs/encrypted-property-values.md`, `cli/guide/encryption.md`, `cli/src/commands/properties.ts:19-24,92` |
| Server validates envelope structure only; envelope requires `encrypted: true`; update schema allows omitting `value`. | `shared/src/properties.ts:81-106`, `shared/src/property-encryption.ts` |
| Ciphertext is excluded from search. | `server/src/services/search.ts:83` |
| List renders `property.value` verbatim and passes it to `CopyValueButton`; nothing recognizes encrypted values. | `web/src/features/properties/properties-tab.tsx:181,185,189-190`, `web/src/components/copy-value-button.tsx` |
| Edit dialog preloads and shows the raw value and validates with the create schema without `encrypted: true`, so metadata-only edits of an encrypted row appear blocked (static reading, not exercised in a browser). | `web/src/features/properties/property-dialog.tsx:36,67,137` |
| Team access control exists in the edit dialog only (`ItemTeamAccess`). | `property-dialog.tsx:153` |

## Actual current capability vs Step 0

**Actual today:** the CLI encrypts and decrypts with local key files; the web app shows the raw envelope, offers a copy button, and (by static reading) cannot save metadata-only edits of an encrypted row. The browser has no key and no encryption UI.

## Step 0 — PROPOSED web-only fix, NOT implemented, not approved for coding (shared by both proposals, no browser crypto)

Recognize `prismage:e2ee:` values: show an `Encrypted · value hidden` chip, no envelope text, no link, no copy button, nothing in `title`/ARIA; edit dialog shows the value as read-only and omits it on save so key/tags/teams can change. This only fixes today's gap and is independent of any later encryption UI. See panels `a02`/`b02`.

**Ambiguity:** the note says encrypted values are obscured. Whether **ordinary** values should also be masked is not decided, and masking all values would change every property row. The mockups leave ordinary values visible and unchanged.

## The two proposals

| | A — Contextual (just-in-time) | B — Dedicated Encryption panel |
| --- | --- | --- |
| Per-item choice | Switch "Encrypt this value" in the property dialog, Off by default (`a03`, `a04`) | Radio "Ordinary / Encrypted" in the property dialog, Ordinary by default (`b03`, `b04`) |
| Persistent surface | One toolbar status chip + small popover | Toolbar "Encryption" button opening a side sheet (Status, Recovery, People, Limits) |
| Setup, unlock, import, enroll, recovery | Small dialogs opened only when needed | Sections inside the sheet |
| Recipient review | Banner → dialog | Persistent People tab |
| New UI surface | Small | Larger |
| Fit to existing patterns | Same dialogs, badges, alerts | Adds a new sheet area |
| Risk | Key management is harder to find | Invites building more than approved (people/devices) before decisions exist |

## Recommendation: A

Smaller change, per-item opt-in stays the focus, ordinary creation is visibly unchanged, and nothing about key sharing needs a permanent home until property sharing is decided. B is the natural expansion if property key sharing is later approved. Both reuse existing shadcn components (Dialog, Switch/RadioGroup, Badge, Alert, Button, Sheet, Popover) and tokens.

## States and interactions

| State | Behaviour | Panels |
| --- | --- | --- |
| Ordinary create | Unchanged; switch Off (A) or Ordinary selected (B); tags/teams as today | `a03`, `b03` |
| Encrypted create | Masked entry; Prismage does not save a draft and requests autocomplete off (browser or password-manager behavior is outside its control); risk notice; no plaintext fallback on failure | `a04`, `b04` |
| Reveal | Per value, explicit; fixed-length mask; auto-hide; no list-wide decrypt | `a05`, `b05` |
| Copy | Separate confirmed action; states the clipboard cannot be reliably cleared | `a05`, `b05` |
| First use / unlock / import / enroll | No key until the user chooses; import and enrollment are decision-gated | `a06`, `b06` |
| Recovery setup | Why → create → store outside Prismage → confirm locally; secret never typed into a property field | `a07`, `b07` |
| Lost device / lost all keys | Restore needs recovery material or another device; Google login does not decrypt; honest permanent-loss warning | `a08`, `b08` |
| Recipient confirmation | Server list shown as "not proof"; fingerprint compared out of band; gated | `a09`, `b09` |
| Row failures | Locked, key unavailable, unsupported, integrity failed, read-only/archived, no write access | `a10`, `b10` |
| Edit and canceled draft | ACTUAL blocked metadata save (static reading) vs proposed Step 0 metadata-only edit vs future replace; discard clears the masked entry | `a11`, `b11` |
| Limits notice | Browser encryption cannot protect against malicious delivered JS; key, tags, ACL stay visible | `a12`, `b12` |

## Accessibility and localization

- Every control is a native element (`button`, `input`, `a`); keyboard focus shows a 3px ring. Status uses icon + text, never color alone. Switch exposes `role="switch"` with `aria-checked`; reveal exposes `aria-pressed`.
- Masked values have a text label ("Value hidden"); no value or ciphertext in `title`, ARIA or tooltips. Dialogs have a labelled title; a future implementation would need to trap focus and restore it to the opener. The static pages do not do this and it was not tested.
- Long keys, tags and file names wrap (`overflow-wrap:anywhere`). Narrow containers stack table rows (mockup assumption; the real table's mobile behavior was not changed or measured).
- All strings must be `react-i18next` keys with English source. Mockup labels are English only. Warnings should keep "does not protect against malicious delivered code" and "does not hide key, tags, access" wording stable across locales.
- Dark and Italian rendering are not mocked.

## Decisions and gates

| Item | Status |
| --- | --- |
| Optional per-item encryption, masked values, recovery goal | Established |
| Mask ordinary values too | Not decided; not applied |
| Browser decrypt/encrypt of **properties**, and shared-property key distribution | Not approved (asset decisions are not extended) |
| Browser import of CLI AES key files | Not approved |
| Protocol, library, device enrollment, recovery material format, recipient identity verification | Not approved; need independent expert review before any build |

## Narrow implementation breakdown (after design approval; none authorized)

1. **Step 0, no crypto:** web-only masking, no copy, metadata-only edit, i18n keys (en/it), focused web tests. No API, CLI or version change.
2. **Gated on the next question and a protocol review:** browser encrypt/reveal/copy for properties, key setup/unlock, recovery, recipient review. Each needs its own spec, security review gate and, if the CLI contract changes, a CLI release.

## Open future-design gate

Browser encryption or decryption of **properties** is an explicit open gate, not a CLI-only default. The asset decisions are not extended to properties; it needs its own maintainer decision and protocol review before panels beyond Step 0 can be built. The coordinator may choose the next question.

## Verification

Executed with local Playwright/Chromium on `file://` pages with all non-file requests blocked: document and per-frame horizontal overflow at 1280, 390 and 320 px; computed outline style after programmatic `focus()` on every focusable element (this is not keyboard navigation, tab order or focus-trap testing); no external request; duplicate-id check. Results and PNGs are saved outside the repository in `/tmp/prismage-encrypted-property-ui-proposals/`. This verifies static rendering only. It is not an app behavior test, not a screen-reader test and not a cryptographic or security review.
