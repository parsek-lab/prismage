# 03b — Light and dark themes

Runs right after task 03, in the sequential spine (before task 04).

App settings are per user and saved on the server. The theme is the first one (with the existing `locale`).

## Behavior

- Theme setting: `light`, `dark` or `system`. Default: `system`.
- `system` resolves to `light` only when `(prefers-color-scheme: light)` matches; in every other case (dark preference, no preference, `matchMedia` unavailable) it resolves to `dark`. Dark is the fallback.
- While the setting is `system`, follow live changes of the OS preference.
- Source of truth: the signed-in user's profile. Changing the theme updates the UI immediately and saves it with `PATCH /api/users/me`; on failure revert and show an error toast. After sign-in (or when `me` loads) the server value wins.
- `localStorage` key `prismage-theme` is only a cache of the last known value, used before `me` loads and on `/login` to avoid a flash. Invalid or missing value → `system`. Wrap storage access in try/catch (private mode); on failure behave as `system`.

## Server

- Migration: `users.theme` enum(`light`,`dark`,`system`) not null default `system` (enum declared in `enums.ts` and mirrored in `shared`).
- `PATCH /api/users/me` accepts `theme` (same separate self schema; still never role/status/email). `GET /api/auth/me` returns `theme`.
- Tests: self PATCH updates only the caller's theme; invalid value → 400; `me` returns it. Not audited (user preference).

## Implementation

- `web/src/features/theme/`: `ThemeProvider` + `useTheme()` returning `{ theme, resolvedTheme, setTheme }`. It toggles the `dark` class on `<html>` (the shadcn theme already defines `.dark` variables and the `dark` custom variant) and sets `style.colorScheme`.
- `next-themes` is already installed (used by the vendored `sonner`). Use it only if it can implement the fallback rule exactly; otherwise write the small provider above (no new dependency) and change the one import in `web/src/components/ui/sonner.tsx` to the new `useTheme`. This is the only allowed edit inside `components/ui/`.
- No flash of the wrong theme: a small inline script in `web/index.html`, before the app bundle, applies the same resolution rule from `localStorage` before first paint. Keep it in sync with the provider (one shared rule, covered by a test).
- Theme switcher in the header (next to the user menu, also shown on `/login`): shadcn `dropdown-menu` with Light / Dark / System and `lucide-react` icons (`Sun`, `Moon`, `Monitor`), accessible label, current choice marked.
- All labels via i18n (`common` namespace, e.g. `theme.light`, `theme.dark`, `theme.system`, `theme.toggle`).
- Check both themes for readable contrast on existing pages (home, login, admin users/groups, clients, projects).

## Tests

- Resolution rule: light preference → light; dark preference → dark; no preference → dark; `matchMedia` missing → dark; explicit light/dark override the system.
- Persistence: choice saved via `PATCH /api/users/me` and restored from `me` on another browser; cache used before `me`; invalid cached value → system; storage throwing → no crash; failed save reverts.
- Live system change updates the resolved theme only while the setting is `system`.
- Switcher renders the three options and updates the `dark` class on `<html>`.

## Acceptance criteria

- Default first visit follows the OS; with no OS preference the UI is dark.
- Choosing a theme persists across reloads and browsers for the same user, with no flash of the other theme.
- Standard checks pass; commit `feat(ui): light and dark themes`.
