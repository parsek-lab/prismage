# Prismage design system (proposal)

Status: **approved** on 2026-11-06 (without Geist Mono), then revised the same day by the maintainer review below. The review overrides any older rule in this file; task 03c applies it.

## Maintainer direction (review, 2026-11-06)

Prismage is a professional work tool: precise, direct, no frills. Every visual choice follows from that.

1. **No rounded corners.** `--radius: 0`. Every surface and control is square: buttons, inputs, selects, checkboxes, cards, dialogs, popovers, menus, tooltips, toasts, badges, tabs, cover images. Only exceptions: avatars and the status dot stay round. Vendored shadcn classes that bypass `--radius` (`rounded-full`, `rounded-[…]`) are changed to square too.
2. **Flat.** Surfaces are separated by 1 px borders and background steps, not by shadows. No glow, no blur, no decorative gradients, no illustrations.
3. **Color identifies state and location.** Primary marks the main action and links; the ring marks focus; status and destructive tokens mark state. Muted area/section colours identify location through a border and a faint background tint of the same colour (task 13, 2026-11-06; tint added 2026-11-07); text stays neutral. Colour never replaces a label.
4. **Direct.** Short, literal labels; one primary action per view; no ornamental icons, taglines or empty-state art. Show data, not chrome.
5. **Precise.** Consistent alignment on the 4 px grid, numbers right-aligned in tables with `tabular-nums`, exact dates and values rather than vague ones.
6. **The brand lives in the logo.** The spectrum appears only in the logo, the mark and chart series. The logo and the mark keep their square navy tile (no rounded corners), so the neon colors read in both themes; the logo's own inner glow is part of the mark and stays.
7. **Density.** Default control height 32 px (`h-8`, the shadcn default); no larger default controls.
8. **Motion.** Very short: at most 150 ms, opacity and color only (no zoom, slide or bounce), none when `prefers-reduced-motion: reduce`.
9. **Monospace for IDs and values.** IDs, codes, property values, token prefixes, hashes and URLs use `font-mono` (system mono stack, no new package). Labels, prose and table numbers stay in Geist (`tabular-nums` for numbers).
10. **Covers are small.** A project cover is a thumbnail, not a hero: on the dashboard each project is a compact row card with a 16:9 cover of 96 x 54 px beside the text. The project detail header shows it at most 160 x 90 px.

Files in this folder:

| File | Purpose |
|---|---|
| `logo-source.png` | Original raster logo (input). |
| `logo.svg` | Vector redraw, horizontal, on its own square navy tile. |
| `logo-mark.svg` | Square mark (favicon, avatar, header). Simplified for 16–32 px. |
| `tokens.css` | Proposed `:root` and `.dark` blocks for `web/src/index.css`, plus `@theme inline` additions. |
| `preview.html` | Self-contained preview: logo, palette, both themes side by side, typography, sample components. Open it in a browser. |
| `UI-REVIEW.md` | UI review (phase 1): principles with sources, findings per screen, prioritised layout changes. |

## Principles and aesthetic direction

The logo tells the product story: one beam of white light (incoming work) enters a prism and leaves as an ordered spectrum (projects, each with its own state). The UI follows from that.

1. **Calm surfaces, vivid accents.** Surfaces are cool, navy-tinted neutrals. Saturated color is reserved for actions, focus, status and the brand. Most of the screen is text on neutral surfaces.
2. **Dark is home.** The brand lives on deep navy; the dark theme uses the logo's navy as its background. Dark is also the app's fallback theme (spec 03b).
3. **The prism is the accent, not the wallpaper.** The dark primary is ray blue (`#4b8fff`, task 13); the light primary stays indigo (dark enough for white text). Gradients remain confined to the logo.
4. **Meaning never by color alone.** Every status badge has a text label; color only speeds up scanning.
5. **shadcn first.** All tokens map to the CSS variable names the vendored shadcn components already use, so the switch is a token swap, not a component rewrite.

## Brand palette (sampled from `logo-source.png`)

Sampled by decoding the PNG and reading the brightest pixel of each element.

| Name | Hex | OKLCH | Where in the logo |
|---|---|---|---|
| Navy | `#041329` | `oklch(0.188 0.050 256.6)` | background |
| Beam | `#05ffff` | `oklch(0.906 0.154 194.8)` | incoming light (white core on top) |
| Ray orange | `#ffbb08` | `oklch(0.833 0.171 81.9)` | ray 1 (top) |
| Ray green | `#06fc83` | `oklch(0.868 0.228 151.9)` | ray 2 |
| Ray cyan | `#02e9f8` | `oklch(0.851 0.145 203.1)` | ray 3 |
| Ray blue | `#3590fb` | `oklch(0.654 0.180 255.0)` | ray 4 |
| Ray violet | `#c65cf3` | `oklch(0.667 0.228 314.4)` | ray 5 (bottom) |
| Edge cyan | `#01d6fd` | `oklch(0.808 0.144 217.3)` | prism edge, apex |
| Edge blue | `#3c7bfa` | `oklch(0.612 0.201 262.3)` | prism edge, bottom left |
| Edge indigo | `#675efb` | `oklch(0.583 0.226 279.3)` | prism edge, bottom middle |
| Edge purple | `#894cfb` | `oklch(0.586 0.243 293.4)` | prism edge, bottom middle |
| Edge magenta | `#cd42f9` | `oklch(0.654 0.267 316.5)` | prism edge, bottom right |

Brand colors are used as-is only in the logo and the two gradients. UI colors are the semantic tokens below, derived from these (same hues, lightness adjusted for contrast):

- Neutrals: hue 258 (the navy), very low chroma.
- Light `primary`: edge indigo darkened (`#4636ce`). Dark `primary` and `sidebar-primary`: ray blue (`#4b8fff`) with dark navy foreground (white does not pass AA). The existing cyan focus ring remains AA.
- `ring`: ray blue. `accent`: a cyan tint (light) or indigo-navy (dark).
- Charts: the five rays, in logo order.
- Status: ray blue, green, orange, violet, plus neutral slate.
- `destructive` is the only color not in the logo (a red is needed; orange is taken by "on hold").

## Semantic tokens

Same names as `web/src/index.css`. All values are in the sRGB gamut, so the hex is exact.

| Token | Light | Dark |
|---|---|---|
| `--background` | `oklch(0.985 0.004 258)` #f8fafd | `oklch(0.18 0.045 258)` #051125 |
| `--foreground` | `oklch(0.21 0.045 262)` #0d182d | `oklch(0.96 0.01 250)` #edf2f8 |
| `--card` | `oklch(1 0 0)` #ffffff | `oklch(0.22 0.045 260)` #0e1a2f |
| `--card-foreground` | `oklch(0.21 0.045 262)` #0d182d | `oklch(0.96 0.01 250)` #edf2f8 |
| `--popover` | `oklch(1 0 0)` #ffffff | `oklch(0.24 0.045 260)` #121f34 |
| `--popover-foreground` | `oklch(0.21 0.045 262)` #0d182d | `oklch(0.96 0.01 250)` #edf2f8 |
| `--primary` | `oklch(0.46 0.22 278)` #4636ce | `#4b8fff` |
| `--primary-foreground` | `oklch(0.985 0.004 258)` #f8fafd | `oklch(0.18 0.045 258)` #051125 |
| `--secondary` | `oklch(0.955 0.012 258)` #ebf1f8 | `oklch(0.28 0.045 262)` #1c293f |
| `--secondary-foreground` | `oklch(0.26 0.05 262)` #16243c | `oklch(0.96 0.01 250)` #edf2f8 |
| `--muted` | `oklch(0.955 0.012 258)` #ebf1f8 | `oklch(0.27 0.04 262)` #1c263a |
| `--muted-foreground` | `oklch(0.5 0.03 258)` #596475 | `oklch(0.73 0.03 255)` #9ba9bb |
| `--accent` | `oklch(0.95 0.03 215)` #d9f4fb | `oklch(0.3 0.06 265)` #1f2d4c |
| `--accent-foreground` | `oklch(0.26 0.05 250)` #0f253b | `oklch(0.96 0.01 250)` #edf2f8 |
| `--destructive` | `oklch(0.53 0.2 25)` #c51d28 | `oklch(0.7 0.19 22)` #ff6367 |
| `--border` | `oklch(0.91 0.012 258)` #dce2e9 | `oklch(0.3 0.04 262)` #232e42 |
| `--input` | `oklch(0.65 0.025 258)` #86909f | `oklch(0.52 0.045 262)` #5b6983 |
| `--ring` | `oklch(0.58 0.18 255)` #1779e1 | `oklch(0.75 0.14 225)` #11bff0 |
| `--chart-1` | `oklch(0.67 0.15 62)` #d57c11 | `oklch(0.83 0.16 80)` #fdba2f |
| `--chart-2` | `oklch(0.64 0.16 152)` #1da758 | `oklch(0.8 0.19 152)` #3ddf7d |
| `--chart-3` | `oklch(0.62 0.105 212)` #1296ab | `oklch(0.84 0.14 205)` #1ee4f6 |
| `--chart-4` | `oklch(0.56 0.2 258)` #0e6ee6 | `oklch(0.68 0.17 255)` #4699fe |
| `--chart-5` | `oklch(0.56 0.24 308)` #9c35dd | `oklch(0.7 0.21 314)` #cc6ef8 |
| `--sidebar` | `oklch(0.97 0.008 258)` #f2f5fb | `oklch(0.2 0.045 259)` #09162a |
| `--sidebar-foreground` | `oklch(0.21 0.045 262)` #0d182d | `oklch(0.96 0.01 250)` #edf2f8 |
| `--sidebar-primary` | `oklch(0.46 0.22 278)` #4636ce | `#4b8fff` |
| `--sidebar-primary-foreground` | `oklch(0.985 0.004 258)` #f8fafd | `oklch(0.18 0.045 258)` #051125 |
| `--sidebar-accent` | `oklch(0.93 0.03 215)` #d2edf4 | `oklch(0.3 0.06 265)` #1f2d4c |
| `--sidebar-accent-foreground` | `oklch(0.26 0.05 250)` #0f253b | `oklch(0.96 0.01 250)` #edf2f8 |
| `--sidebar-border` | `oklch(0.91 0.012 258)` #dce2e9 | `oklch(0.3 0.04 262)` #232e42 |
| `--sidebar-ring` | `oklch(0.58 0.18 255)` #1779e1 | `oklch(0.75 0.14 225)` #11bff0 |

| Status | Light text / background | Dark text / background |
|---|---|---|
| `planned` | #0b58bb / #e6effe | #8cc3fc / #162e50 |
| `active` | #106c3e / #d5f9e0 | #72eaa2 / #0a3723 |
| `on_hold` | #8f520d / #fef0d8 | #fec766 / #402c12 |
| `done` | #792fb5 / #f2eafd | #dcaefe / #37214d |
| `archived` | #575e69 / #e8ebf1 | #a6afbb / #232933 |

`--radius` is `0` (maintainer review); the derived `--radius-*` scale in `web/src/index.css` multiplies it, so it is 0 too. `--spectrum` and `--prism-edge` are defined once in `:root` and are identical in both themes.

### Project status colors

Five new pairs: `--status-<s>` (text, dot) and `--status-<s>-bg` (soft badge background). `tokens.css` names the CSS variable `on-hold` (the enum value is `on_hold`). After adding the `@theme inline` lines, a badge reads e.g. `bg-status-active-bg text-status-active`.

| Status | Hue source | Why |
|---|---|---|
| `planned` | ray blue | not started, informational |
| `active` | ray green | in progress, healthy |
| `on_hold` | ray orange | needs attention |
| `done` | ray violet | finished, end of the spectrum |
| `archived` | neutral slate | out of the way |

Suggested follow-up (not done): `ProjectStatusBadge` uses these classes plus a 6 px round dot (`currentColor`) before the label, instead of the current `default/secondary/outline` mapping, where `on_hold` and `done` look identical.

## Area and section colours (task 13, tints 2026-11-07)

Location colours are muted identifiers, deliberately distinct from the saturated status,
primary and destructive palette. They appear as a **border** (the identifier) and a
**background tint** (the 2026-11-07 maintainer decision: borders alone were not visible
enough; the hues are kept). They are never used as text or as a solid fill. Labels,
headings and active-state semantics remain the non-colour cues.

- App areas: Dashboard, Projects, Clients, Tasks and Admin. `PageHeader` has a 2 px
  top border and a background tint of its area colour; the active navigation item has a
  2 px underline. Detail pages inherit their area. The admin-mode banner uses
  `--area-admin` for its 1 px border.
- Project tabs: Tasks, Properties, Assets, Notes. The tab panel has a 2 px left border and
  a section tint; the active tab has a 2 px underline and a stronger tint. Tab text stays
  neutral. Tables inside a panel keep the `card` surface.
- **Tint tokens:** `--tint` (header and panel) and `--tint-active` (active tab) are per-theme
  percentages (12% and 20% in every theme). The surface is
  `color-mix(in srgb, <location colour> <tint>, var(--background))`, so the hue tokens are
  untouched and the strength is tuned in one place.
- `tokens.css` and `web/src/index.css` define all themes; Tailwind maps each variable
  through `--color-area-*` / `--color-section-*`. `preview.html` demonstrates them.

Worst-case text contrast on the tinted surfaces, over the nine location colours
(`npx tsx scripts/check-contrast.ts`; `color-mix` is a linear blend of sRGB channels).
Every text pair is >= 4.5:1; the focus ring is >= 3:1.

| Theme | Surface | foreground | muted-foreground | primary (links) | destructive | ring |
|---|---|---:|---:|---:|---:|---:|
| Light | header / panel (12%) | 14.63 | 4.94 | 6.46 | 4.83 | 3.58 |
| Light | active tab (20%) | 13.17 | n/a | n/a | n/a | 3.22 |
| Dark | header / panel (12%) | 14.06 | 6.61 | 5.01 | 5.41 | 7.34 |
| Dark | active tab (20%) | 12.01 | n/a | n/a | n/a | 6.27 |

The active tab only carries its neutral label, so only `foreground` and the ring are measured on it.
At 18% the light panel fails `destructive` (4.46) and the dark panel fails `primary` (4.46),
which is why the panel tint stays at 12%.

Measured with `npx tsx scripts/check-contrast.ts`: exact sRGB hex for location colours,
OKLCH → sRGB for the existing surfaces, WCAG relative luminance (no rounding before
comparison). Automated tests enforce >= 3:1 against **both** surfaces, token parity and the tint contrast above.

| Light token | Hex | On background | On card |
|---|---|---:|---:|
| `--area-dashboard` | `#477b80` | 4.56:1 | 4.76:1 |
| `--area-projects` | `#706893` | 4.92:1 | 5.13:1 |
| `--area-clients` | `#8a725b` | 4.34:1 | 4.53:1 |
| `--area-tasks` | `#6b783f` | 4.59:1 | 4.79:1 |
| `--area-admin` | `#906378` | 4.74:1 | 4.95:1 |
| `--section-tasks` | `#577c9c` | 4.22:1 | 4.40:1 |
| `--section-properties` | `#836582` | 4.85:1 | 5.06:1 |
| `--section-assets` | `#577d68` | 4.43:1 | 4.63:1 |
| `--section-notes` | `#9a6b51` | 4.38:1 | 4.57:1 |

| Dark token | Hex | On background | On card |
|---|---|---:|---:|
| `--area-dashboard` | `#7dabad` | 7.44:1 | 6.86:1 |
| `--area-projects` | `#a59ac2` | 7.18:1 | 6.61:1 |
| `--area-clients` | `#baa18a` | 7.67:1 | 7.06:1 |
| `--area-tasks` | `#a2ad76` | 7.87:1 | 7.25:1 |
| `--area-admin` | `#bc94a8` | 7.12:1 | 6.56:1 |
| `--section-tasks` | `#88a6c1` | 7.42:1 | 6.83:1 |
| `--section-properties` | `#b294b1` | 6.96:1 | 6.41:1 |
| `--section-assets` | `#87ac96` | 7.51:1 | 6.91:1 |
| `--section-notes` | `#c39a7e` | 7.39:1 | 6.81:1 |

## Theme: sgajo (maintainer decision, 2026-11-07)

A selectable dark-type theme, lighter than `dark`, built on violet, cyan and yellow. Selected
with `theme = 'sgajo'` (label "Sgajo", lucide `Palette`). It resolves to the dark colour scheme:
the `dark` class and the dark Tailwind variants still apply, and `data-theme="sgajo"` on `<html>`
overrides the tokens (block `[data-theme='sgajo']` in `web/src/index.css` and `tokens.css`,
after `.dark`). The bootstrap script in `web/index.html` sets both before first paint.

- **Violet** builds surfaces and borders: `background #2b2640`, then `card`, `sidebar`, `popover`
  and `secondary` one step lighter each.
- **Cyan** marks primary actions, links and focus: `primary #2fd0e6` with a dark violet
  `primary-foreground #1a1530`; `ring #5fdcee`.
- **Yellow** is the accent for highlights and warnings: `accent-foreground #ffdc6b` (hovered and
  selected menu items, ghost and outline button hover), `status-on-hold` and `chart-1`.
- Area and section colours are retuned lighter pastels for the violet base, all distinct.
- The vendored translucent destructive button/badge fill is replaced in this theme by an opaque
  10% (12% on hover) mix of `destructive` over `card`, because the 20% fill fails AA on the
  lighter surfaces.

### Final palette

| Token | Hex | Token | Hex |
|---|---|---|---|
| `--background` | `#2b2640` | `--destructive` | `#ff8a9c` |
| `--foreground` | `#f1edfa` | `--border` | `#4d4575` |
| `--card` | `#352f4d` | `--input` | `#8076ae` |
| `--popover` | `#3b3558` | `--ring` | `#5fdcee` |
| `--primary` | `#2fd0e6` | `--sidebar` | `#322c49` |
| `--primary-foreground` | `#1a1530` | `--sidebar-accent` | `#463f6d` |
| `--secondary` | `#40395f` | `--accent` | `#463f6d` |
| `--muted` | `#38324f` | `--accent-foreground` | `#ffdc6b` |
| `--muted-foreground` | `#bdb5d6` | `--chart-1 … 5` | `#ffd23f #5fe0a0 #3cd6ec #7a9cff #c58cf5` |

Status pairs reuse the dark values, except `status-on-hold` `#ffd23f` and `status-archived`
(violet-grey). Area and section colours are listed with their ratios below. `--tint` and
`--tint-active` are 12% and 20%, as in the other themes.

### Measured contrast (`npx tsx scripts/check-contrast.ts`)

| Pair | Ratio | Target | Result |
|---|---:|---:|---|
| `foreground` on `background` | 12.54:1 | 4.5:1 | pass |
| `card-foreground` on `card` | 10.95:1 | 4.5:1 | pass |
| `popover-foreground` on `popover` | 9.93:1 | 4.5:1 | pass |
| `primary-foreground` on `primary` (button) | 9.45:1 | 4.5:1 | pass |
| `primary-foreground` on `primary/90` over `background` (hover) | 7.99:1 | 4.5:1 | pass |
| `secondary-foreground` on `secondary` | 9.26:1 | 4.5:1 | pass |
| `muted-foreground` on `muted` | 6.18:1 | 4.5:1 | pass |
| `muted-foreground` on `background` | 7.39:1 | 4.5:1 | pass |
| `muted-foreground` on `card` | 6.45:1 | 4.5:1 | pass |
| `accent-foreground` on `accent` | 7.16:1 | 4.5:1 | pass |
| `primary` (links) on `background` | 7.76:1 | 4.5:1 | pass |
| `primary` (links) on `card` | 6.78:1 | 4.5:1 | pass |
| `destructive` on `background` | 6.44:1 | 4.5:1 | pass |
| `destructive` on `card` | 5.63:1 | 4.5:1 | pass |
| `destructive` on opaque 10% fill over `card` (button) | 4.72:1 | 4.5:1 | pass |
| `destructive` on opaque 12% fill over `card` (button hover) | 4.55:1 | 4.5:1 | pass |
| `sidebar-foreground` on `sidebar` | 11.45:1 | 4.5:1 | pass |
| `muted-foreground` on `sidebar` | 6.75:1 | 4.5:1 | pass |
| `sidebar-primary-foreground` on `sidebar-primary` | 9.45:1 | 4.5:1 | pass |
| `sidebar-accent-foreground` on `sidebar-accent` | 7.16:1 | 4.5:1 | pass |
| `status-planned` on `status-planned-bg` | 7.37:1 | 4.5:1 | pass |
| `status-active` on `status-active-bg` | 8.90:1 | 4.5:1 | pass |
| `status-on-hold` on `status-on-hold-bg` | 9.19:1 | 4.5:1 | pass |
| `status-done` on `status-done-bg` | 7.72:1 | 4.5:1 | pass |
| `status-archived` on `status-archived-bg` | 6.82:1 | 4.5:1 | pass |
| `foreground` on `input/30` over `background` (input fill) | 8.64:1 | 4.5:1 | pass |
| `muted-foreground` on `input/30` over `background` (placeholder) | 5.09:1 | 4.5:1 | pass |
| Text on the tinted header/panel (12%), worst of nine location colours: `foreground` / `muted-foreground` / `primary` / `destructive` | 9.80 / 5.78 / 6.07 / 5.04 | 4.5:1 | pass |
| `foreground` on the active tab tint (20%), worst case | 8.20:1 | 4.5:1 | pass |
| `ring` vs `background` / `card` (non-text) | 8.91:1 / 7.78:1 | 3:1 | pass |
| `ring` vs the tinted panel (12%) / active tab (20%), worst case | 6.97:1 / 5.83:1 | 3:1 | pass |
| `input` vs `background` / `card` (non-text) | 3.52:1 / 3.08:1 | 3:1 | pass |
| `border` vs `background` (non-text) | 1.67:1 | n/a | decorative, as in the other themes |
| `chart-1 … 5` vs `card` (non-text) | 8.73 / 7.60 / 7.22 / 4.82 / 5.07 | 3:1 | pass |

| Sgajo token | Hex | On background | On card |
|---|---|---:|---:|
| `--area-dashboard` | `#6fc9d6` | 7.57:1 | 6.61:1 |
| `--area-projects` | `#b09cf0` | 6.09:1 | 5.32:1 |
| `--area-clients` | `#d2ac7c` | 6.83:1 | 5.96:1 |
| `--area-tasks` | `#9cc05c` | 6.95:1 | 6.07:1 |
| `--area-admin` | `#e68fb5` | 6.16:1 | 5.38:1 |
| `--section-tasks` | `#74a6ee` | 5.80:1 | 5.06:1 |
| `--section-properties` | `#c487dc` | 5.40:1 | 4.71:1 |
| `--section-assets` | `#5ec394` | 6.68:1 | 5.83:1 |
| `--section-notes` | `#f0a06a` | 6.84:1 | 5.97:1 |

## Typography

| Role | Family | Source | Status |
|---|---|---|---|
| UI, headings, body | **Geist** | Google Fonts; `@fontsource-variable/geist` | already installed, no change |
| IDs, codes, property values, URLs | **System mono** | `--font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace` | no new package (maintainer review) |

Rationale: Geist is a neutral, technical grotesque with a large x-height that stays readable at 14 px in dense tables; it is already the app font, so no new dependency. Headings use the same family with weight and negative tracking, not a second display face: the logo already carries the personality. Geist Mono was not approved (new package); the system mono stack covers IDs and values, and `tabular-nums` on Geist covers numbers in tables.

Scale (Tailwind defaults, no custom sizes needed):

| Token | Size / line height | Weight | Use |
|---|---|---|---|
| `text-3xl` | 30 / 36 px | 600, tracking -0.02em | page title (rare) |
| `text-2xl` | 24 / 32 px | 600, tracking -0.02em | page heading |
| `text-xl` | 20 / 28 px | 600 | section, dialog title |
| `text-base` | 16 / 24 px | 500 | card titles, emphasis; inputs on mobile (avoids iOS zoom) |
| `text-sm` | 14 / 20 px | 400 / 500 | default UI text, tables, forms, menus |
| `text-xs` | 12 / 16 px | 500 | badges, captions, helper text |

Weights: 400 body, 500 labels and buttons, 600 headings. Avoid 700+ and light weights below 400.

## Radius, spacing, elevation

- Radius: `--radius: 0` everywhere (see "Maintainer direction"); only avatars and the status dot are `rounded-full`. Do not add other `rounded-*` classes in feature code.
- Spacing: Tailwind 4 px grid. Page gutter 16 px on phones, 24 px from `md`. Card padding 16 px (existing `--card-spacing`), 12 px for small cards. Stack gaps: 8 px inside a control group, 16 px between fields, 24–32 px between sections.
- Content width: keep `max-w-6xl` (existing layout).
- Elevation: none. Cards use a 1 px `border`. Popovers, menus, dialogs and toasts use a 1 px `border` and the `popover` surface; at most `shadow-sm` in the light theme where a floating layer would otherwise merge with the page. No glow, in either theme.
- Hover and selection: a background step (`accent` / `muted`), never movement, scaling or glow.

## Layout and composition

Binding rules from [`UI-REVIEW.md`](UI-REVIEW.md) (sources and rationale there). They decide where things go; the rules above decide how they look.

1. **Spacing steps only:** `1` (4 px) inside badges and tag lists, `2` (8) label to control and inside control groups, `3` (12) section heading to content and compact rows, `4` (16) between fields, card and dialog padding, `6` (24) between field groups and from page header to content, `8` (32) between page sections. No other steps or arbitrary values. Space inside a group is always smaller than space between groups.
2. **Parents own spacing:** `flex`/`grid` with `gap-*` on the container; no outer margins on children.
3. **Page template:** every page is `Page` → `PageHeader` → content `Section`s. `PageHeader`: breadcrumb (detail pages) above; `h1` title and actions on one row, primary action last (rightmost); meta line and description under the title; filter bar (`FilterBar`) last. No "back to" links, no actions on their own row.
4. **Type roles:** page title `text-2xl font-semibold` (one per page); section `text-base font-semibold`; group and legend `text-sm font-medium`; body `text-sm`; meta, helper and table headers `text-xs text-muted-foreground`.
5. **Actions:** one primary (`default`) per view; secondary `outline`; row and inline actions `ghost` `sm`; at most two inline row actions, the rest (and anything destructive) in a `MoreHorizontal` menu. Destructive buttons appear only inside a confirmation.
6. **Destructive confirmation:** always `ConfirmDialog` (shadcn `AlertDialog`): title naming the object, one-line consequence, `Cancel` + a verb button ("Delete note"). Never `window.confirm`, never "OK"/"Confirm".
7. **Tables:** identifier first, status second, columns by importance, actions last and right-aligned; header `text-xs` muted; 40 px rows (`sm` controls); numbers right-aligned `tabular-nums`; one date format per column; sticky header on long tables.
8. **Lists** (tasks, notes, linked records): shadcn `Item` rows in one bordered `divide-y` container; media (status) → content (title + `text-xs` meta line) → actions.
9. **Forms and dialogs:** shadcn `Field` (visible label above the control, error under it); fields `gap-4`, groups `gap-6`; `DialogHeader` → body → `DialogFooter` with `Cancel` then the primary verb, right-aligned (stacked on phones). Form dialogs `sm:max-w-lg`, confirmations `sm:max-w-sm`.
10. **States:** every data region has loading (`Skeleton` shaped like the content), empty (`EmptyState`: title, one line, at most one action; no art), error (`Alert` with icon and text, inside the page template) and populated states.
11. **Shared details:** dates in Geist `tabular-nums` (mono is for IDs and values); only items with a team override carry an access marker (`Lock` + "Restricted"); overdue dates in `destructive` with the word "Overdue".
12. **Responsive:** gutter 16 px, 24 px from `md`; no horizontal page scroll at 320 px (WCAG 1.4.10); tables scroll inside their container and hide secondary columns below `md`; header links collapse into a `Sheet` below `md`; filter controls go full width below `sm`; page actions wrap under the title.

## Iconography

- `lucide-react` only (already installed). Default size 16 px (`size-4`, shadcn default), 14 px in small buttons and badges, 20 px in empty states, 28–32 px for placeholders (cover).
- Default stroke width 2; 1.5 for icons at 24 px and above.
- Icons inherit `currentColor`. Do not color icons with brand or status colors, except the status dot and success/error icons in toasts.
- Icon-only buttons need an accessible label (`aria-label` via i18n).

## Spectrum and prism gradients: usage rules

Use:

- The logo and the mark.
- Charts: the five rays as `chart-1..5`, in logo order (solid colors, not gradients).

Nothing else. The maintainer review removed the header hairline, the login hero gradient and the gradient cover placeholder: the login page shows the logo on `background`, and a project without a cover shows a flat `muted` area with a lucide `Image` icon.

Do not use:

- On text (gradient text fails contrast checks and hurts readability).
- On buttons, inputs, badges, focus rings or table rows.
- As a large page or card background behind content.
- To convey meaning (status, errors): use the status and `destructive` tokens.
- Anywhere in the app chrome (header, sidebar, login page, empty states, covers).

## Accessibility

Targets: WCAG 2.2 AA. Text 4.5:1 (all proposed text pairs also meet it at 14 px regular). Non-text UI (focus ring, input borders, chart marks) 3:1 (SC 1.4.11).

Method: OKLCH → sRGB (OKLab reference matrices), WCAG relative luminance. Task 13 adds the reproducible `scripts/check-contrast.ts` check for primary and location tokens. Semi-transparent fills used by the vendored shadcn components (`bg-destructive/10`, `dark:bg-input/30`, `hover:bg-primary/80`) are composited in sRGB over `background` before measuring. Original semantic measurements predate the committed script; primary and location values below are rechecked by it.

Summary: **every text pair passes AA** in both themes (lowest: light destructive button 4.77:1, light primary hover 4.82:1). Focus ring, input borders and all chart colors reach 3:1. Only `border` is below 3:1, by design: it marks decorative dividers and card edges, not the boundary of an interactive control (inputs use `input`, which passes).

### Light theme

| Pair | Ratio | Target | Result |
|---|---:|---:|---|
| `foreground` on `background` | 17.01:1 | 4.5:1 | pass |
| `card-foreground` on `card` | 17.76:1 | 4.5:1 | pass |
| `popover-foreground` on `popover` | 17.76:1 | 4.5:1 | pass |
| `primary-foreground` on `primary` | 7.51:1 | 4.5:1 | pass |
| `secondary-foreground` on `secondary` | 13.67:1 | 4.5:1 | pass |
| `muted-foreground` on `muted` | 5.26:1 | 4.5:1 | pass |
| `muted-foreground` on `background` | 5.74:1 | 4.5:1 | pass |
| `muted-foreground` on `card` | 5.99:1 | 4.5:1 | pass |
| `accent-foreground` on `accent` | 13.52:1 | 4.5:1 | pass |
| `primary` on `background` | 7.51:1 | 4.5:1 | pass |
| `primary` on `card` | 7.84:1 | 4.5:1 | pass |
| `destructive` on `background` | 5.61:1 | 4.5:1 | pass |
| `destructive` on `card` | 5.86:1 | 4.5:1 | pass |
| `sidebar-foreground` on `sidebar` | 16.29:1 | 4.5:1 | pass |
| `muted-foreground` on `sidebar` | 5.50:1 | 4.5:1 | pass |
| `sidebar-primary-foreground` on `sidebar-primary` | 7.51:1 | 4.5:1 | pass |
| `sidebar-accent-foreground` on `sidebar-accent` | 12.73:1 | 4.5:1 | pass |
| `status-planned` on `status-planned-bg` | 5.79:1 | 4.5:1 | pass |
| `status-active` on `status-active-bg` | 5.69:1 | 4.5:1 | pass |
| `status-on-hold` on `status-on-hold-bg` | 5.51:1 | 4.5:1 | pass |
| `status-done` on `status-done-bg` | 6.25:1 | 4.5:1 | pass |
| `status-archived` on `status-archived-bg` | 5.48:1 | 4.5:1 | pass |
| `destructive` on `destructive/10` over `background` (destructive button) | 4.77:1 | 4.5:1 | pass |
| `primary-foreground` on `primary/80` over `background` (primary hover) | 4.82:1 | 4.5:1 | pass |
| `ring` vs `background` (non-text) | 4.16:1 | 3.0:1 | pass |
| `ring` vs `card` (non-text) | 4.34:1 | 3.0:1 | pass |
| `input` vs `background` (non-text) | 3.10:1 | 3.0:1 | pass |
| `input` vs `card` (non-text) | 3.23:1 | 3.0:1 | pass |
| `border` vs `background` (non-text) | 1.25:1 | 3.0:1 | below 3:1 (decorative, see summary) |
| `chart-1` vs `card` (non-text) | 3.11:1 | 3.0:1 | pass |
| `chart-2` vs `card` (non-text) | 3.14:1 | 3.0:1 | pass |
| `chart-3` vs `card` (non-text) | 3.50:1 | 3.0:1 | pass |
| `chart-4` vs `card` (non-text) | 4.79:1 | 3.0:1 | pass |
| `chart-5` vs `card` (non-text) | 5.29:1 | 3.0:1 | pass |

### Dark theme

| Pair | Ratio | Target | Result |
|---|---:|---:|---|
| `foreground` on `background` | 16.78:1 | 4.5:1 | pass |
| `card-foreground` on `card` | 15.45:1 | 4.5:1 | pass |
| `popover-foreground` on `popover` | 14.68:1 | 4.5:1 | pass |
| `primary-foreground` on `primary` | 5.98:1 | 4.5:1 | pass |
| `secondary-foreground` on `secondary` | 13.03:1 | 4.5:1 | pass |
| `muted-foreground` on `muted` | 6.32:1 | 4.5:1 | pass |
| `muted-foreground` on `background` | 7.89:1 | 4.5:1 | pass |
| `muted-foreground` on `card` | 7.26:1 | 4.5:1 | pass |
| `accent-foreground` on `accent` | 12.22:1 | 4.5:1 | pass |
| `primary` on `background` | 5.98:1 | 4.5:1 | pass |
| `primary` on `card` | 5.51:1 | 4.5:1 | pass |
| `destructive` on `background` | 6.46:1 | 4.5:1 | pass |
| `destructive` on `card` | 5.95:1 | 4.5:1 | pass |
| `sidebar-foreground` on `sidebar` | 16.16:1 | 4.5:1 | pass |
| `muted-foreground` on `sidebar` | 7.59:1 | 4.5:1 | pass |
| `sidebar-primary-foreground` on `sidebar-primary` | 5.98:1 | 4.5:1 | pass |
| `sidebar-accent-foreground` on `sidebar-accent` | 12.22:1 | 4.5:1 | pass |
| `status-planned` on `status-planned-bg` | 7.37:1 | 4.5:1 | pass |
| `status-active` on `status-active-bg` | 8.90:1 | 4.5:1 | pass |
| `status-on-hold` on `status-on-hold-bg` | 8.58:1 | 4.5:1 | pass |
| `status-done` on `status-done-bg` | 7.72:1 | 4.5:1 | pass |
| `status-archived` on `status-archived-bg` | 6.56:1 | 4.5:1 | pass |
| `destructive` on `destructive/20` over `background` (destructive button) | 5.03:1 | 4.5:1 | pass |
| `primary-foreground` on `primary/90` over `background` (dark primary hover) | 5.06:1 | 4.5:1 | pass |
| `foreground` on `input/30` over `background` (input fill) | 12.55:1 | 4.5:1 | pass |
| `muted-foreground` on `input/30` over `background` (placeholder) | 5.90:1 | 4.5:1 | pass |
| `ring` vs `background` (non-text) | 8.76:1 | 3.0:1 | pass |
| `ring` vs `card` (non-text) | 8.06:1 | 3.0:1 | pass |
| `input` vs `background` (non-text) | 3.42:1 | 3.0:1 | pass |
| `input` vs `card` (non-text) | 3.15:1 | 3.0:1 | pass |
| `border` vs `background` (non-text) | 1.38:1 | 3.0:1 | below 3:1 (decorative, see summary) |
| `chart-1` vs `card` (non-text) | 10.11:1 | 3.0:1 | pass |
| `chart-2` vs `card` (non-text) | 9.97:1 | 3.0:1 | pass |
| `chart-3` vs `card` (non-text) | 11.14:1 | 3.0:1 | pass |
| `chart-4` vs `card` (non-text) | 5.98:1 | 3.0:1 | pass |
| `chart-5` vs `card` (non-text) | 5.90:1 | 3.0:1 | pass |

Dark primary hover uses 90% blue over background (5.06:1); the old 80% yields
4.24:1 and fails. An unlayered override targets default buttons without editing
vendored shadcn components. White text on `#4b8fff` is 3.15:1 and fails; navy passes.
The ring is unchanged (8.76:1 against background, 8.06:1 against card).

Not measured: text over real cover images (covers carry no text in the proposal; if titles are ever overlaid, add a scrim) and the native `<select>` dropdown list, which the browser renders.

## Applying the proposal (after approval)

1. Replace the `:root` and `.dark` blocks in `web/src/index.css` with those in `tokens.css`; add the `@theme inline` lines to the existing `@theme inline` block.
2. Copy `logo-mark.svg` to `web/public/` and reference it as the favicon in `web/index.html`; use it next to the app name in the header.
3. Update `ProjectStatusBadge` to the status tokens.
4. Set `--font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;` in the `@theme inline` block (no new package).
5. Recheck both themes on existing pages (spec 03b checklist).
