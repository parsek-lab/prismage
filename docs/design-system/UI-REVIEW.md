# Prismage UI review, phase 1 (layout and composition)

Date: 2026-11-06. Baseline: commit `0f4dcb7`. Scope: research and spec only, no app code changed.

Goal of the maintainer: a UI that is more **organic** (a coherent, natural flow between screens; the same problem always solved the same way) and more **orderly** (clear hierarchy, alignment and rhythm), inside the existing direction of [`README.md`](README.md): square, flat, precise, no frills. Nothing here relaxes that direction; every rule below is a layout or composition rule, not a new visual style.

## 1. Method

- Dev servers on API `3002` and web `5174`, dev database `prismage`. Seed data was created through the API by three seed users (`*.review@example.invalid`: admin, member, guest): 4 clients (one archived), 7 projects in every status, properties with tags and a private value, notes (Markdown, private), tasks in every status with assignees and due dates (one overdue), two link assets, two API tokens, two notifications, and the resulting audit log. Existing rows were kept.
- Screenshots with Playwright (Chromium), both themes, at 1280 x 800 and 375 x 812, full page for pages and viewport for overlays. File name: `<id>-<screen>-<light|dark>-<1280|375>.png`, e.g. `06-project-properties-dark-375.png`. The folder is outside the repository (see the phase 1 report); the ids below are the stable reference.
- Code read for every page, dialog and shared component under `web/src`.

| Id | Screen | Id | Dialog or overlay |
|---|---|---|---|
| 01 | Login (signed out) | 30 | New project |
| 02 | CLI install (`/cli`) | 31 | New client |
| 03 | Dashboard | 32 | Edit client |
| 04 | Projects list | 33 | New property |
| 05 | Projects list, filtered to no results | 34 | Edit property |
| 06 | Project detail, Properties tab | 35 | Add link (asset) |
| 07 | Project detail, Assets tab | 36 | Delete asset |
| 08 | Project detail, Notes tab | 37 | Share (private note) |
| 09 | Project detail, Tasks tab | 38 | Delete project |
| 10 | Project without data, Properties tab | 39 | Invite user |
| 11 | Project without data, Tasks tab | 40 | Create API token |
| 12 | Clients list | 41 | Search palette (`Ctrl K`) |
| 13 | Client detail | 42 | Notifications menu |
| 14 | My tasks | 43 | User menu |
| 15 | Admin, Users | 44 | Project access, edit mode |
| 16 | Admin, Upload settings | 45 | Task due-date picker |
| 17 | Admin, Audit | | |
| 18 | API tokens | | |
| 19 | CLI device activation | | |
| 20 | Project not found (error state) | | |

## 2. Principles adopted

Each principle is binding for phase 2 and cites the source it comes from. Where a source gives a value, the value is translated to the Tailwind 4 px scale the app already uses.

| # | Principle | Source |
|---|---|---|
| P1 | **One spacing scale, a few steps.** Spacing comes only from a short list of steps (4, 8, 12, 16, 24, 32 px); no arbitrary values. Small steps (4–8) inside components, medium (12–24) between controls and fields, large (32+) between page-level blocks. | Atlassian, [Spacing](https://atlassian.design/foundations/spacing) (8 px base, small/medium/large ranges, "use space tokens in place of raw pixel values"); Carbon, [Spacing](https://carbondesignsystem.com/elements/spacing/overview/) (2–160 px scale, layout vs component use); Refactoring UI, [Layout and spacing](https://www.refactoringui.com/) ("Establish a spacing and sizing system") |
| P2 | **Proximity encodes structure.** Space inside a group is always smaller than space between groups; a label is closer to its own control than to the next field. | NN/g, [Proximity](https://www.nngroup.com/articles/gestalt-proximity/); NN/g, [Form design: white space](https://www.nngroup.com/articles/form-design-white-space/); Refactoring UI, "Avoid ambiguous spacing" |
| P3 | **Parents own spacing.** Containers set the gap between their children (`flex`/`grid` + `gap-*`); children carry no outer margin. | Carbon, [Spacing](https://carbondesignsystem.com/elements/spacing/overview/) (Stack: "let parent components handle positioning") |
| P4 | **Hierarchy through few sizes and de-emphasis.** At most three type sizes per view; secondary information is made quieter (muted color, smaller size) instead of making the primary louder. | NN/g, [Visual hierarchy](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/) ("no more than three sizes"); Refactoring UI, "Hierarchy is everything" ("De-emphasize to emphasize", "Labels are a last resort") |
| P5 | **Same function, same form, same place.** A page title, a primary action, a filter bar, a row action, a destructive confirmation or an empty state looks and sits the same on every screen; same label for the same destination. | NN/g, [10 heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) #4 ("Users should not have to wonder whether different words, situations, or actions mean the same thing"); WCAG 2.2 [SC 3.2.3](https://www.w3.org/WAI/WCAG22/Understanding/consistent-navigation.html) and [SC 3.2.4](https://www.w3.org/WAI/WCAG22/Understanding/consistent-identification.html) |
| P6 | **Page header anatomy: location, title, actions on the title row, toolbar below.** Breadcrumb above the title; actions at the end of the title row; filters in a bar under the title. | Atlassian, [Page header](https://atlassian.design/components/page-header/examples); NN/g, [Breadcrumbs](https://www.nngroup.com/articles/breadcrumbs/) (top of page, current page last and not a link) |
| P7 | **Show the work, hide the chrome.** Content that is rarely needed goes behind a disclosure or into a secondary place; the main object of a page is reachable without scrolling. | NN/g heuristic #8 ("Interfaces should not contain information that is irrelevant or rarely needed"); maintainer direction 4 in `README.md` |
| P8 | **Tables: identifier first, columns by importance, actions last, numbers right-aligned.** One or two inline row actions; more go into a menu. Header stays visible on long tables. | NN/g, [Data tables](https://www.nngroup.com/articles/data-tables/); Carbon, [Data table style](https://carbondesignsystem.com/components/data-table/style/) (row heights 24/32/40/48 px); `README.md` direction 5 |
| P9 | **Narrow screens: reflow the page, scroll only the data.** No horizontal page scroll at 320 CSS px; a data table may scroll inside its own container, everything around it reflows. Reduce columns on phones. | WCAG 2.2 [SC 1.4.10 Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html) (data tables excepted, surrounding content not); NN/g, [Mobile tables](https://www.nngroup.com/articles/mobile-tables/); Android/Material [window size classes](https://developer.android.com/develop/ui/compose/layouts/adaptive/use-window-size-classes) (compact < 600 dp) |
| P10 | **Header navigation collapses into a menu on narrow widths.** Global utilities (search, notifications, profile) stay; product links move to a panel. | Carbon, [UI shell header](https://carbondesignsystem.com/components/UI-shell-header/usage/) (links "move to the side menu in narrow screen widths") |
| P11 | **Forms: visible labels above fields, errors next to their source, actions in a footer.** Placeholders never replace labels. | NN/g, [Placeholders](https://www.nngroup.com/articles/form-design-placeholders/); NN/g, [Form white space](https://www.nngroup.com/articles/form-design-white-space/); NN/g, [Error messages](https://www.nngroup.com/articles/error-message-guidelines/); WCAG 2.2 [SC 3.3.2](https://www.w3.org/WAI/WCAG22/Understanding/labels-or-instructions.html); shadcn [Dialog](https://ui.shadcn.com/docs/components/dialog) and [Field](https://ui.shadcn.com/docs/components/field) anatomy |
| P12 | **Confirm only destructive, irreversible actions, with a verb that names the result.** No `OK`/`Confirm`/`Yes`; no browser `confirm()`. | NN/g, [Confirmation dialogs](https://www.nngroup.com/articles/confirmation-dialog/) |
| P13 | **Every data region has four states: loading, empty, error, populated.** Empty states say what is missing and offer the next step; the main call to action stays where it is when the area is populated. Errors are not shown by color alone. | NN/g, [Empty states](https://www.nngroup.com/articles/empty-state-interface-design/); Carbon, [Empty states](https://carbondesignsystem.com/patterns/empty-states-pattern/) (short title and copy, primary action "positioned underneath the copy"); NN/g, [Error messages](https://www.nngroup.com/articles/error-message-guidelines/) |
| P14 | **Loading: nothing under 1 s, skeleton for a page or region from 1 to 10 s.** Skeletons mirror the final layout; overlays (dialogs, menus) are never skeletonized. | NN/g, [Skeleton screens](https://www.nngroup.com/articles/skeleton-screens/); Carbon, [Loading pattern](https://carbondesignsystem.com/patterns/loading-pattern/) |
| P15 | **Targets and focus.** Interactive targets at least 24 x 24 CSS px (our 28–32 px controls pass); focus is never hidden by sticky elements. | WCAG 2.2 [SC 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html), [SC 2.4.11](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html) |
| P16 | **shadcn first.** Layout primitives come from shadcn where one exists (`Field`, `Empty`, `Item`, `Breadcrumb`, `Sheet`, `AlertDialog`, `Alert`); the app adds only thin compositions (`PageHeader`, `Section`). | `AGENTS.md`; shadcn [Empty](https://ui.shadcn.com/docs/components/empty), [Field](https://ui.shadcn.com/docs/components/field), [Item](https://ui.shadcn.com/docs/components/item) |

## 3. Findings

### 3.1 Cross-cutting

| # | Finding | Evidence | Principle |
|---|---|---|---|
| X1 | **The header does not fit at 375 px and the whole page scrolls sideways.** Seven nav links and five utilities sit in one non-wrapping row; the page is ~730 px wide on a 375 px viewport, the logo is pushed off-screen and tables are clipped. | `04-projects-light-375`, `06-project-properties-dark-375`, `14-my-tasks-light-375`, every `*-375` page | P9, P10 |
| X2 | **The header is crowded at 1280 px too.** "Upload settings" and "3 due soon" wrap onto two lines; admin destinations sit in the main nav and "Users" is also in the user menu; the nav label "Admin" opens a page titled "Users". | `03-dashboard-light-1280`, `43-user-menu-*` | P5, P7 |
| X3 | **No page template.** Every page builds its own header: list pages put the primary action at top right (Projects, Clients) or on its own row below the title (Users, API tokens); detail pages put actions inline after the title; vertical rhythm varies (`space-y-4`, `-6`, `-8`). | `04`, `12`, `15`, `18`, `13`, `06` | P5, P6 |
| X4 | **Page gutter is 16 px at every width.** `README.md` asks for 24 px from `md`; `AppLayout` uses `px-4` only. | `app-layout.tsx` | P1 |
| X5 | **Four different empty-state treatments**: dashed box (`border border-dashed p-6`), bare muted text (Assets, Audit, Dashboard), muted text with link (Dashboard), wrong copy (project Tasks tab says "No tasks assigned to you.", the My tasks string). | `05`, `07`, `10`, `11`, `17` | P5, P13 |
| X6 | **Loading is a bare `Loading…` paragraph** in 20 places, sometimes muted, sometimes not; the `Skeleton` component is unused outside the old home page. | code: `common:loading` | P14 |
| X7 | **Errors are red text only.** `ApiErrorMessage` renders a red `<p>`; a missing project renders only that line, without title, back link or layout. | `20-not-found-project-*` | P13 |
| X8 | **Three ways to confirm a deletion, two ways not to.** Project and asset use a `Dialog` (project: one full-width "Confirm" button, no Cancel; asset: Cancel + "Delete asset", correct); properties and API tokens use `window.confirm`; notes and tasks delete immediately with no confirmation. | `38`, `36`, `properties-tab.tsx`, `tokens-page.tsx`, `notes-tab.tsx`, `tasks-tab.tsx` | P12 |
| X9 | **Dialog footers are inconsistent.** Most dialogs put a single left-aligned submit button at the end of the form, no Cancel; Delete asset uses a right-aligned footer; Share puts "Add user" and "Save" side by side as equals. `DialogFooter` is never used. | `30`–`40` | P11 |
| X10 | **Form spacing does not group.** Several forms stack `Label` and control as siblings in `space-y-4`, so label→field (16 px) equals field→next label (16 px). The property dialog wraps each field in `space-y-2` and reads correctly. | `30`, `31`, `39`, `40` vs `33` | P2, P11 |
| X11 | **Row actions vary in size and emphasis**: outline default (`h-8`) in Users and Tokens, outline `sm` in Clients and Properties, ghost `sm` for Delete, default-size outline Share next to ghost `sm` Edit/Delete in Notes and Tasks. | `08`, `09`, `12`, `15`, `18` | P5, P8 |
| X12 | **Visibility is shown three ways**: a lock/people icon (properties), an outline badge "Private"/"Project" on every row (notes, tasks), a select or plain text (assets). | `06`, `07`, `08`, `09` | P5 |
| X13 | **Dates switch font.** Dates are Geist `tabular-nums` in tables but `font-mono` in My tasks, notifications and the due-soon badge. `README.md` reserves mono for IDs, codes and values. | `14`, `42` | P5 |
| X14 | **Markdown renders without structure.** Headings and lists in notes and task descriptions lose their styles (Tailwind preflight), so `## Kickoff` and bullets look like plain lines. | `08-project-notes-dark-1280` | P4 |
| X15 | **Filter controls are ambiguous.** Status and client selects both read "All"; their label is only in `aria-label`. Audit uses visible labels and a different layout. | `04`, `17` | P5, P11 |

### 3.2 Per screen

**01 Login.** Logo image (320 px) and card (384 px) have different widths and are not aligned; otherwise correct and quiet. Fix: same width column, logo then card with 32 px gap.

**02 CLI install.** Public page outside the app shell with its own width (`max-w-3xl`), no logo, primary-colored underlined links unlike the rest of the app, and seven loose blocks at 24 px with no headings. Fix: a minimal public layout (logo row + same content width as login) and the `Section` pattern with headings ("Install", "Sign in", "Security").

**03 Dashboard.** Card rows are well built (cover, title, clients, updated). Issues: long titles truncate without a tooltip/`title`; the empty state is a sentence with an inline link; there is no hint of what the dashboard shows (only active projects). Fix: `PageHeader` with description "Active projects", `Empty` with "View all projects" action.

**04 Projects.** Closest to the target pattern (title + primary action, filter bar, table). Issues: filter selects both read "All"; table header has the same weight as body text; at 375 px only the Name column is visible and the rest is clipped (X1). Fix: filter values "All statuses" / "All clients", muted header, phone columns: Name + Status, Clients and Updated hidden below `md`.

**05 Projects, no results.** Dashed-box text, no way to clear filters. Fix: `Empty` "No projects match these filters" + "Clear filters".

**06–09 Project detail.** The most important screen, and the least orderly.
- The tabs, i.e. the actual work, start at y ≈ 880 px at 1280 (y ≈ 1000 at 375). Above them: back link, title + badge + red "Delete project", ID, a 160 x 90 placeholder, cover controls, description (glued to the cover controls with no gap), a `dl` with "Your access" and "Updated", a bordered Access panel, a separator, a Status select (duplicating the badge), a Clients editor. Seven blocks, five different spacings, two heading styles (`text-base` in Access, `text-sm` elsewhere).
- "Delete project" is the first action after the title, styled destructive, at the same level as the status badge.
- Assets (07): the table is wider than the page at 1280 (page scrolls to 1376 px); Name cell stacks name, ID and URL; Visibility mixes a select, plain text and a "Link ID" copy; Actions wraps three to four buttons in two lines; links show "Not applicable" under Size.
- Notes (08): composer always open; Markdown unstyled (X14); "Share" (outline, default) next to "Edit"/"Delete" (ghost, sm).
- Tasks (09): each task is a 2-line card with a status select although tasks are already grouped by status; overdue task (Nov 5) is not marked; "Set due date" and assignee select look like content; the due date has no label.

**10–11 Project without data.** Properties empty text in a dashed box; Tasks shows "No tasks assigned to you." (wrong string, X5); the tag filter bar shows a lone "All" button.

**12 Clients.** Same header pattern as Projects (good). Actions column holds an "Edit client" button per row; Notes column shows "—" for missing values (fine) but is unbounded in width.

**13 Client detail.** Actions ("Edit client", "Archive") sit inline after the title as small outline buttons, unlike project detail (destructive) and list pages (top right, default size). Linked projects use bordered cards with 8 px gaps, a third list style.

**14 My tasks.** Project shown as an 8-character ID prefix instead of the project name; the same tasks appear twice ("Due soon" and "Assigned to me"); overdue not marked; at 375 px titles wrap one word per line because status, ID, date and copy button keep their width.

**15 Users.** Primary action on its own row under the title; role select and "Disable" button make rows 50 px tall; the copy-ID icon is top-aligned while the button is centered; "Disable" has no confirmation.

**16 Upload settings.** Good single-column form (`max-w-xl`). Nav label "Upload settings" vs. user menu not listing it; saving feedback is a plain "Saved" paragraph instead of the toast used elsewhere.

**17 Audit.** Filter labels are misaligned (select labels sit 4 px higher than date labels); Details column overflows and the table scrolls horizontally at 1280; actor shown as email while other screens show names.

**18 API tokens.** Same "action under title" pattern as Users; eight columns, four of them dates with time, where "Last used" and "Revoked" are mostly "—"; "Revoke" uses `window.confirm`.

**19 CLI activate.** Form fields stacked without grouping (X10); description list (`dl`) renders `dt` and `dd` with the same style; Approve/Deny are left-aligned without a footer.

**20 Not found.** Only a red sentence (X7).

**Dialogs (30–40).** All use `sm:max-w-sm` (384 px), which forces the New project dialog's access selects to truncate "Full control". Labels and fields are not grouped (X10). Submit is left-aligned, without Cancel (X9). The delete-project dialog's only button is a full-width soft-red "Confirm" (X8). The search palette (41), notifications (42) and menus (43) are consistent and need no change apart from X13.

## 4. Change list

Priorities: **P0** fixes a broken or misleading result (overflow, wrong copy, data loss without confirmation); **P1** establishes the shared patterns; **P2** applies them to the remaining screens. Each change lists the rule, the files and the components. New shadcn components are added with the shadcn CLI conventions (`radix-ui` umbrella package, `cn`, square radius); none of them adds an npm dependency.

### 4.1 Tokens and rules (apply in every change)

**Spacing steps** (Tailwind classes; the only values allowed in feature code):

| Step | px | Use |
|---|---|---|
| `1` | 4 | icon to text in a badge; between tags |
| `2` | 8 | label to control; inside a control group (button row, filter bar); between list-row meta items |
| `3` | 12 | section heading to its content; padding of compact rows and small cards (`Card size="sm"`) |
| `4` | 16 | between fields in a form; card and dialog padding; page header to toolbar |
| `6` | 24 | between groups of fields (fieldsets); page header block to page content; page gutter from `md` |
| `8` | 32 | between page sections |

- No `5`, `7`, `10+` or arbitrary values for layout spacing. Fixed sizes (cover 96 x 54 and 160 x 90, icon sizes) are not spacing and stay as specified in `README.md`.
- Use `flex`/`grid` with `gap-*` on the parent; do not use `mt-*`/`mb-*` on children; replace `space-y-*` with `flex flex-col gap-*` when touching a file (P3).

**Type roles** (no new sizes; maps `README.md` scale to roles):

| Role | Classes |
|---|---|
| Page title (`h1`, one per page) | `text-2xl font-semibold tracking-tight` |
| Section title (`h2`) | `text-base font-semibold` |
| Group or sub-section title (`h3`, fieldset legend) | `text-sm font-medium` |
| Body, table cell, control | `text-sm` |
| Meta, caption, helper, table header | `text-xs text-muted-foreground` (table header also `font-medium`) |

**Control sizes.** Page-level controls: default (`h-8`). Controls inside table rows and list rows: `size="sm"` (`h-7`) for buttons and `size="sm"` for `SelectTrigger`, giving a 40 px row (Carbon "medium"). Icon-only: `icon-sm` everywhere in rows.

**Emphasis of actions.** Per view: one `default` (primary) button. Secondary: `outline`. Row and inline actions: `ghost`. Destructive: `destructive` variant only inside the confirmation dialog or as a `DropdownMenuItem variant="destructive"`; never as a top-level page button.

### 4.2 P0

1. **Responsive app shell (X1, X2, X4).**
   - Primary nav: Dashboard, Projects, Clients, Tasks. Admin pages (Users, Upload settings, Audit) move into one "Admin" `DropdownMenu` in the nav for admins, and the duplicate "Users" item leaves the user menu. Nav labels equal page titles ("Users", "Upload settings", "Audit").
   - Below `md` (768 px): nav links collapse into a `Sheet` (side `left`) opened by an `icon-sm` menu button left of the logo; the header keeps logo mark, search (icon only), notifications, user avatar; theme switcher moves into the user menu at that width.
   - All header items `whitespace-nowrap`; `DueSoonBadge` uses Geist `tabular-nums`, not mono, and becomes an icon + count below `lg`.
   - `main`: `px-4 md:px-6 py-6 md:py-8`, `max-w-6xl` unchanged; add `min-w-0` to flex children so tables cannot widen the page.
   - Acceptance: no horizontal page scroll at 320, 375, 768, 1280 px in both themes (Playwright `document.documentElement.scrollWidth <= innerWidth`).
   - Files: `web/src/components/app-layout.tsx`, `features/auth/user-menu.tsx`, `features/tasks/due-soon-badge.tsx`, `features/theme/theme-switcher.tsx`; add `components/ui/sheet.tsx` (shadcn).

2. **Tables never widen the page (X1, P9).**
   - Rule: every `Table` lives in its container's width; long text cells get `max-w-* truncate` with `title`; free-text columns (`Notes`, `Details`) use `whitespace-normal`.
   - Below `md`: list tables keep the identifier and one status column; other columns get `max-md:hidden`. Projects: Name, Status. Clients: Name, actions. Users: Name, Role. Tokens: Name, Expires, actions. Audit: Time, Action, Resource (Details opens in a `Popover`).
   - Assets: rebuild rows (see 4.4 item 12); until then hide Uploader, Created and Visibility below `lg`.
   - Files: `features/projects/projects-page.tsx`, `clients/clients-page.tsx`, `users/users-page.tsx`, `cli/tokens-page.tsx`, `audit/audit-page.tsx`, `assets/assets-tab.tsx`.

3. **Destructive actions: one `ConfirmDialog` (X8, P12).**
   - Add shadcn `AlertDialog` (`components/ui/alert-dialog.tsx`) and a thin `components/confirm-dialog.tsx`: title naming the object ("Delete note?"), one-sentence consequence, footer `Cancel` (outline, receives focus) + action button with the verb (`Delete note`, `Revoke token`, `Disable user`, `Delete project`), `destructive` variant, pending state disables both.
   - Use it for: delete project, delete/unlink asset (replace `RemoveAssetDialog` body), delete property, revoke token, delete note, delete task, disable user. Remove every `window.confirm`.
   - Files: `features/projects/project-admin-actions.tsx`, `assets/asset-dialogs.tsx`, `properties/properties-tab.tsx`, `cli/tokens-page.tsx`, `notes/notes-tab.tsx`, `tasks/tasks-tab.tsx`, `users/users-page.tsx`; i18n keys per verb in each namespace.

4. **Wrong empty copy on the project Tasks tab (X5).** New key `tasks:emptyProject` ("No tasks in this project yet."); `tasks:empty` stays for My tasks. File: `features/tasks/tasks-tab.tsx`, `i18n/locales/*/tasks.json`.

### 4.3 P1: shared layout components

5. **`PageHeader`** (`web/src/components/page-header.tsx`, new; composes shadcn `Breadcrumb`).
   ```tsx
   <PageHeader
     breadcrumb={[{ label: t('projects:title'), to: '/projects' }]} // optional; current page is the title
     title={data.name}
     meta={<>badge · clients · updated · <CopyId id={data.id} /></>}  // optional, text-xs muted, wraps
     actions={<>secondary… primary</>}                                // optional, end of title row
     toolbar={<FilterBar>…</FilterBar>}                                // optional, under the title row
   />
   ```
   - Layout: `flex flex-col gap-4`; breadcrumb row `text-xs`; title row `flex flex-wrap items-start justify-between gap-x-4 gap-y-2`; `h1` per type roles, `min-w-0 break-words`; actions `flex items-center gap-2 shrink-0`, primary last (rightmost). Below `sm` actions wrap under the title, left-aligned.
   - Breadcrumb replaces "Back to projects/clients" links (P6): `Projects / Customer portal redesign` with the current page as the `h1`, not repeated in the trail.
   - Add `components/ui/breadcrumb.tsx` (shadcn).

6. **`Page` and `Section`** (`web/src/components/page.tsx`, new, ~20 lines).
   - `Page`: `flex flex-col gap-6` (header → content 24 px); content sections separated by `gap-8`.
   - `Section`: `<section aria-labelledby>` with optional header row (`h2` + actions at the end, `flex items-center justify-between gap-2`), then content at `gap-3`. Optional `description` (`text-sm text-muted-foreground`). No border by default; a bordered `Card` only when the section is a distinct object (e.g. a settings group), never a border around a whole page.

7. **`FilterBar`** (inside `page-header.tsx` or `components/filter-bar.tsx`).
   - `flex flex-wrap items-end gap-2`; search `Input` first, `w-full sm:w-64`; selects `w-full sm:w-44`; toggles last; a "Clear filters" `ghost sm` button appears only when a filter is active.
   - Selects show self-describing values ("All statuses", "All clients", "Any actor"); visible labels only where the value cannot describe itself (date range in Audit), and then on every control of that bar so labels align.
   - Apply-on-change everywhere (Projects, Clients already do); Audit keeps "Apply" because it queries the server with ranges, placed last.

8. **States** (`web/src/components/states.tsx`, new; composes shadcn `Empty`, `Alert`, `Skeleton`).
   - `EmptyState`: shadcn `Empty`, square, `border border-dashed`, `py-8`; optional 20 px lucide icon (`EmptyMedia variant="icon"`), `EmptyTitle` (text-sm font-medium), `EmptyDescription` (text-sm muted), `EmptyContent` with at most one action. Variants by copy, not by style: *first use* ("No properties yet" + "Add property" if the user can write), *no results* ("No projects match these filters" + "Clear filters"), *nothing to do* ("Nothing is due within two days", no action). The page-level primary action stays in the `PageHeader` as well (P13).
   - `LoadingState`: `aria-busy` region with `Skeleton` rows shaped like the target (table: 5 rows of `h-10`; list: 3 rows; detail header: title bar + meta bar) and an `sr-only` "Loading…". Shown only after 300 ms to avoid flashes (P14).
   - `ErrorState` and `ApiErrorMessage`: shadcn `Alert variant="destructive"` with `CircleAlert` icon (text + icon, not color alone); page-level errors render inside the page template (breadcrumb + title "Project not found" + description + link back to the list). Inline errors stay next to the control or form that failed.
   - Add `components/ui/empty.tsx`, `components/ui/alert.tsx` (shadcn).

9. **Forms and dialogs** (P11).
   - Add shadcn `Field` (`components/ui/field.tsx`). Every form: `FieldGroup` (fields at `gap-4`) → `Field` (label → control `gap-2`, then `FieldDescription`/`FieldError`). Groups of fields: `FieldSet` + `FieldLegend` at `gap-6`. Validation errors under the field that failed; form-level API errors as `Alert` just above the footer.
   - Dialog anatomy: `DialogHeader` (title + optional description) → body → `DialogFooter` (right-aligned on `sm+`, stacked full width below; `Cancel` outline via `DialogClose`, then the primary button with the verb: "Create project", "Save changes", "Invite user", "Create token").
   - Widths: confirmation `sm:max-w-sm` (default); forms `sm:max-w-lg`; dialogs with lists (access, share) `sm:max-w-lg` with the list scrolling inside (`max-h-72 overflow-y-auto`), footer always visible.
   - Inputs: `w-full` in dialogs; selects in forms `w-full` too (no fixed `w-40` next to full-width inputs).
   - Files: `features/projects/create-project-dialog.tsx`, `clients/client-form-dialog.tsx`, `properties/property-dialog.tsx`, `assets/asset-dialogs.tsx`, `shares/share-dialog.tsx`, `users/users-page.tsx` (invite), `cli/tokens-page.tsx` (create), `cli/activate-page.tsx`, `settings/settings-page.tsx`, `projects/project-members.tsx`.

10. **Tables** (P8), applied in `components/ui/table.tsx` only where it is a vendored default we own, otherwise per page:
    - Header cells: `text-xs font-medium text-muted-foreground` (P4).
    - Row height 40 px: controls in rows are `sm`; `TableCell` stays `p-2`.
    - Order: identifier (link, `font-medium`) first, status second, then columns by importance; actions last, right-aligned, header text `sr-only` ("Actions").
    - Row actions: at most two inline (`ghost sm`, label text); a third or a destructive action goes into a `DropdownMenu` on an `icon-sm` `MoreHorizontal` button (`aria-label` "Actions for <name>"). Copy-ID moves into that menu ("Copy ID") in tables; the visible ID stays on detail pages only.
    - Numbers right-aligned `tabular-nums`; dates left-aligned `tabular-nums`, one format per column (`dateStyle: 'medium'`; time only where order within a day matters: Audit, token "Last used").
    - Long tables (Audit, > 25 rows): sticky header (`sticky top-0 bg-background`).

11. **Lists** (records with free text: tasks, notes, linked projects, my tasks), using shadcn `Item` (`components/ui/item.tsx`).
    - One container style: `ItemGroup` inside a bordered box with `divide-y` (the pattern Properties already uses), not separate cards with gaps.
    - Row anatomy: `ItemMedia` (status badge or icon, fixed width so titles align) → `ItemContent` (`ItemTitle` text-sm, `ItemDescription` text-xs muted meta line: assignee · due · author · date · visibility) → `ItemActions` (ghost `sm`, max two + menu, as tables).
    - Below `sm` actions move under the content (`flex-wrap`, actions `w-full justify-end`), titles never shrink below 60 % of the row.

12. **Shared conventions for repeated details** (X12, X13):
    - Visibility: show only the exception. Team/project visibility shows nothing; private shows a `Lock` icon + text "Private" (`text-xs muted`), identical in properties, notes, tasks, assets. Changing visibility happens in the edit dialog, not inline in rows.
    - Dates: Geist `tabular-nums` everywhere; mono only for IDs, codes, values, prefixes.
    - Overdue: due dates before today render `text-destructive` with the word "Overdue" (not color alone); due within two days `text-foreground font-medium`.
    - Markdown: one `.markdown` class in `web/src/index.css` restoring `h1–h3` (text-base/sm, semibold), `ul`/`ol` (list markers, `pl-5`), `p + p` spacing (`gap` of 8 px), `code` (mono, `bg-muted px-1`), links (primary, underline). Used by notes and task descriptions. No typography plugin.

### 4.4 P2: screens

13. **Project detail restructure** (`features/projects/project-detail-page.tsx`, `project-cover.tsx`, `project-members.tsx`, `project-admin-actions.tsx`).
    - `PageHeader`: breadcrumb `Projects`; title; `meta`: status badge · client badges (links) · "Updated <date>" · "Your access: Full control" · `CopyId show`; cover thumbnail 160 x 90 left of the title block from `md` (hidden below, still in the edit dialog).
    - `actions`: "Edit project" (outline) opening one dialog with name, description, status, clients, cover (the PATCH endpoint already accepts all five); `MoreHorizontal` menu with "Copy ID" and, for admins, "Delete project" (destructive item → `ConfirmDialog`).
    - Description: `text-sm text-muted-foreground max-w-prose` under the title row, inside the header.
    - Tabs directly after the header: Properties, Assets, Notes, Tasks, **Access** (the Access panel becomes a tab). Remove the separate Status select, Clients editor, `dl` and `Separator`. Tabs are in the URL (`?tab=notes`) so notifications and back/forward land on the right tab.
    - Each tab starts with a toolbar row (`flex items-center justify-between gap-2`): filters left, the tab's primary action right ("Add property", "Upload file", "Add note", "Add task"). Same position in every tab.
    - Acceptance: at 1280 x 800 the tab bar is above y = 320 px.

14. **Tabs content** (`assets-tab.tsx`, `upload.tsx`, `notes-tab.tsx`, `tasks-tab.tsx`, `properties-tab.tsx`).
    - Assets: toolbar actions "Upload file" (primary), "Add link", "Link existing asset" (outline) right; the drop zone becomes a compact `border-dashed` strip (one line: "Drop files here · max 100 MB · allowed types" with the type list in a tooltip) or the whole table area as drop target. Table columns: Name (icon + name, URL as `title`), Size (right; empty for links, not "Not applicable"), Added (date · uploader in one cell), actions (Open, Preview inline; Share, Unlink, Delete, Copy IDs in the menu).
    - Notes: composer collapsed to a single "Add note" action that expands an inline form (textarea + preview tab + footer Cancel/Add note); note rows as list items (author · date · private marker in the meta line; Edit inline, Share/Delete in the menu).
    - Tasks: quick-add input stays (it is the primary action, full width, `Add task` button right). Group headings stay; the status select stays but as a compact `SelectTrigger size="sm"` with fixed width in `ItemMedia`, so titles align across groups; assignee and due date go to the meta line as `ghost sm` triggers with visible text ("Unassigned", "No due date"); the description renders under the title with the `.markdown` styles.
    - Properties: keep the grouped layout (it reads well); actions per value: Edit inline (`ghost sm`), Delete and Copy ID in the menu; tag filter uses `ToggleGroup` (already vendored) instead of ad-hoc buttons.

15. **List pages** (`projects-page.tsx`, `clients-page.tsx`, `users/users-page.tsx`, `cli/tokens-page.tsx`, `audit/audit-page.tsx`): `Page` + `PageHeader` (title, primary action at the end of the title row, `FilterBar` toolbar) + table + states. Users and Tokens move their primary action into the header. Clients: "Edit client" becomes a ghost row action. Tokens: merge "Revoked" into a status column (Active / Expired / Revoked badge) and drop "Revoked at" from the default columns. Audit: show names with email in `title`; Details in a popover.

16. **Detail pages** (`clients/client-detail-page.tsx`): same header as project detail: breadcrumb `Clients`, title, meta (archived badge, ID), actions "Edit client" (outline) + menu (Archive/Restore). Linked projects as a `Section` with the shared list or a table (Name, Status, Updated).

17. **My tasks** (`tasks/tasks-page.tsx`; needs the project name in the task list response, `server/src/services/tasks.ts` + `shared/src/tasks.ts`): one table "Assigned to me" (Status, Title, Project name link, Due right-aligned with Overdue marker), sorted by due date, with a `ToggleGroup` filter "All / Due soon" in the toolbar. No duplicated rows.

18. **Dashboard** (`dashboard/dashboard-page.tsx`): `PageHeader` with description "Active projects you can access"; `title` attribute on truncated names; `EmptyState` with "View all projects".

19. **Settings, activate, install, login** (`settings/settings-page.tsx`, `cli/activate-page.tsx`, `cli/install-page.tsx`, `auth/login-page.tsx`): `Page` + `Section` + `Field`; save feedback via toast like other mutations; install page uses a public layout (logo row, `max-w-xl` column like login, sections with `h2`); `dl` rendered as label/value rows (`dt` text-xs muted).

### 4.5 Components summary

| Component | Kind | Path | Used by |
|---|---|---|---|
| `Sheet` | shadcn, add | `components/ui/sheet.tsx` | mobile nav |
| `Breadcrumb` | shadcn, add | `components/ui/breadcrumb.tsx` | `PageHeader` |
| `AlertDialog` | shadcn, add | `components/ui/alert-dialog.tsx` | `ConfirmDialog` |
| `Alert` | shadcn, add | `components/ui/alert.tsx` | `ApiErrorMessage`, `ErrorState` |
| `Empty` | shadcn, add | `components/ui/empty.tsx` | `EmptyState` |
| `Field` | shadcn, add | `components/ui/field.tsx` | all forms |
| `Item` | shadcn, add | `components/ui/item.tsx` | tasks, notes, linked projects |
| `PageHeader` (+ `FilterBar`) | app | `components/page-header.tsx` | every page |
| `Page`, `Section` | app | `components/page.tsx` | every page |
| `EmptyState`, `LoadingState`, `ErrorState` | app | `components/states.tsx` | every data region |
| `ConfirmDialog` | app | `components/confirm-dialog.tsx` | all destructive actions |

All shadcn additions must be squared after `shadcn add` (replace `rounded-*` other than avatar and status dot; zoom and slide animations are already neutralized globally in `index.css`) and keep the `cn` import used by the vendored components. None needs a new npm package: `Sheet` and `AlertDialog` use primitives from the installed `radix-ui` package; the others are markup + `class-variance-authority`.

### 4.6 Verification for phase 2

- Rerun the screenshot set (same ids) in both themes at 375 and 1280; add 768.
- Automated: a Playwright check per route for no horizontal scroll at 320 px; existing unit and e2e tests updated where labels change (e.g. `e2e/clients-projects.spec.ts` uses "Save" and "Create project").
- Lint rule candidates (optional, phase 2 decision): forbid `window.confirm`; forbid `space-y-5|7` and arbitrary `[..px]` spacing in `web/src/features`.

## 5. Open questions for the maintainer

1. **Admin navigation:** an "Admin" dropdown in the main nav (proposed) or admin pages only in the user menu?
2. **Project detail editing:** status and clients move into an "Edit project" dialog (fewer controls on the page) — or is changing status inline frequent enough to keep a status select in the header?
3. **Project name and description editing:** the API already accepts them; the proposed "Edit project" dialog would expose them in the UI for the first time. OK?
4. **Access as a tab:** move the access panel into a fifth tab, or keep it on the page (e.g. a narrow right column from `lg`)?
5. **Visibility marker:** show only "Private" (team/project implied), or keep a marker on every row?
6. **My tasks:** merge "Due soon" and "Assigned to me" into one table with a filter? This needs the project name in the tasks API response.
7. **Confirmation scope:** confirm note and task deletion too (proposed), or add undo via toast instead for those two?
8. **Mobile tables:** hide secondary columns (proposed) vs. switching list pages to the `Item` list below `md`.

## 6. Phase 2a status

Implemented: 4.1 (tokens and rules), 4.2 items 1–4 (P0), 4.3 items 5–12 (P1), the open questions answered with the proposals (Admin as nav `DropdownMenu`; mark only private items; `ConfirmDialog` for deletes; secondary table columns hidden below `md`), and the lint rule that forbids `window.confirm`.

Applied to existing screens where a P0/P1 item reaches them: app shell, Projects/Clients/Users/API tokens/Audit tables and filters, all dialogs and forms listed in item 9, notes/tasks/properties/assets rows (confirmations, states, markers, `Item` lists, Overdue), My tasks and client detail lists, `PageError` for a missing project or client.

Deferred to phase 2b (4.4, items 13–19, waiting for the maintainer answers): project detail restructure and Edit dialog, Access as a tab, tab toolbars and assets row rebuild, `?tab=` URLs, `PageHeader`/`Page` adoption on every screen (the components exist and `PageHeader` renders the page-level error state), My tasks merge with project names, dashboard, settings/activate/install/login page templates, collapsed note composer, tag `ToggleGroup`.
