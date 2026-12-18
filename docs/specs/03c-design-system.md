# 03c — Apply the design system

The maintainer approved the proposal in `docs/design-system/` (README.md, tokens.css, logo.svg, logo-mark.svg, preview.html) on 2026-11-06, without Geist Mono (no new font package). Frontend only; runs in its own git worktree in parallel with task 04 and is merged before it.

## Deliverables

1. Replace the `:root` and `.dark` blocks in `web/src/index.css` with `docs/design-system/tokens.css`, including `--status-*`, `--spectrum`, `--prism-edge`, and the lines it adds to the `@theme inline` block. Keep everything else in the file.
2. Logo: `web/src/assets/logo.svg` and `logo-mark.svg` from the design system. Header shows the mark + "Prismage" (as in the preview); the login page shows the full logo. Alt text / aria labels via i18n.
3. Favicon: `web/public/favicon.svg` from `logo-mark.svg`, linked in `web/index.html`; `<meta name="theme-color">` for light and dark (`media` attribute) using the background tokens.
4. Apply the README's "Maintainer direction" (review of 2026-11-06), which overrides older rules: no gradient in the app chrome (no header spectrum line, no login hero gradient), no glow, flat surfaces with 1 px borders.
5. Project status badge: use the status tokens (planned blue, active green, on hold orange, done violet, archived slate) with a round dot and the text label; every status visually distinct in both themes.
6. Square corners everywhere except avatars and the status dot (round): `--radius: 0` reaches most components; vendored shadcn classes that bypass it (`rounded-full`, `rounded-[…]`, e.g. in avatar, badge, checkbox, button, select, tooltip, toggle, input-group) are changed to square. This is the one allowed edit to `web/src/components/ui/`; list every changed file in the report. Other README rules (borders instead of rings/shadows, focus ring, input border strength) through tokens/classes.
7. Fonts: keep Geist as installed; set `--font-mono` to the system mono stack from the README and use `font-mono` for IDs and values already shown in the UI. Logo and favicon keep the square navy tile (no rounded corners). Animations at most 150 ms, opacity/color only, none with `prefers-reduced-motion`. Control height stays 32 px.

## Constraints

- Change only files under `web/`. Do not touch server/, shared/, cli/, docs/, auth or permission code.
- No new dependencies.
- Contrast: keep the README's AA results; if a real component needs a different pair, measure and report it.

## Tests

- Status badge renders a distinct class/token per status and the translated label.
- Logo/favicon present (render test for header and login).
- Existing tests keep passing.

## Acceptance criteria

- Screenshots of login, projects list, project detail, clients, admin users in both themes at 375 px and 1280 px, saved outside the repo and listed in the report; compared with `docs/design-system/preview.html`.
- Standard checks pass; commit `feat(ui): apply design system` on branch `feat/design-system`.
