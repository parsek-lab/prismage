# Asset multi-upload: layout proposals

Task: "upload multiplo assets" (`8ced998c-60ef-44b5-9727-7363c93d9e36`), project Prismage
(`3f786acf-9399-47cf-a79b-32cf03b6f87c`). Design only: nothing here is implemented or wired.

Mockups (static HTML, no dependencies, dark theme tokens from `docs/design-system/tokens.css`):
open `docs/specs/asset-multi-upload-layouts/index.html`, then `a.html` … `d.html`.
Each option shows idle, in progress (mixed states), partial failure and success on desktop, plus
progress / partial failure / success at 390 px.

## Existing capabilities (verified in code)

- Single file only: `<input type="file">` has no `multiple`; `useFileDrop` takes `files[0]`
  (`web/src/features/assets/upload.tsx`, `use-file-drop.ts`).
- Validation before upload (`isUploadable`): size ≤ `settings.maxBytes` (default 100 MB) and
  content type in `allowedTypes`; a failure shows a generic `VALIDATION_ERROR` via `AssetError`.
- One progress bar (0–100 %) driven by `onUploadProgress`; `uploadAsset` runs pathname → Vercel Blob
  upload (multipart above 4 MB) → `/assets/:id/complete`, i.e. already one independent call chain per file.
- "Cancel" only clears the selection before sending; an in-flight upload cannot be aborted. No retry.
- File name is the original name (CLI `assets upload` has `--name`); tags are edited after upload
  (`EditTagsDialog`). Preview of the selected file via `UploadPreview`.
- Task sheet reuses the same component with `taskId`.

## Proposed (all options, not authorized)

Multi-select and multi-drop; a client-side queue with bounded concurrency (suggest 3); per-file and
total progress; per-file errors with reason (too large / type not allowed / network / server);
retry failed; remove queued; abort in-flight (needs `AbortSignal` on the Blob call: NOT verified
to be supported by the current client); batch result summary.
Assumption: no API change, because each file already uses its own pathname/token/complete calls
(NOT verified for rate limits or name collisions). CLI: no change needed unless the API changes
(`assets upload` is per file; a shell loop covers batches).

## Options

| # | Layout | Review before upload | Per-file metadata | Page usable while uploading | Cost |
|---|--------|----------------------|-------------------|-----------------------------|------|
| 1 | Inline queue in the existing panel | Light | Batch tags only | Yes | Low |
| 2 | Review table (stage, edit, upload) | Full | Name + tags | Yes | Medium |
| 3 | Batch upload dialog | Light | Batch tags | No (modal) | Medium |
| 4 | Background upload tray | None | After upload (existing dialog) | Yes | High |

### 1 · Inline queue
Panel unchanged; picked files become rows below it (name, size, status, per-file bar, Cancel / Retry /
Remove). Footer: total bar, "Tags for all", `Upload all` / `Retry failed` / `Clear`. Rejected files
stay listed with the reason and cannot be uploaded. Mobile: same list, footer wraps.
Pros: smallest delta, fits the task sheet. Cons: no per-file rename/tags; long queues push content down.

### 2 · Review table
Files are staged in an editable table (name, tags, size, status). Bulk "apply to all" for tags/prefix.
One `Upload N files` button. Mobile: table becomes stacked cards.
Pros: full control before anything is created. Cons: heaviest; slow for quick drops; needs a decision
on duplicate names.

### 3 · Batch dialog
Toolbar `Upload files` (or a tab-wide drop) opens a dialog holding drop area, queue, progress and
batch tags. Closes on success with a toast; stays open while failures remain. Mobile: full-screen sheet.
Pros: focused, matches existing dialogs. Cons: modal blocks the page; closing mid-upload needs
confirmation; `useFileDrop` dialog scoping must be reworked.

### 4 · Background tray
Drop starts uploads at once; a docked, minimizable tray lists progress, failures and `Retry failed`.
No pre-upload metadata: tags use the existing per-asset dialog afterwards. Mobile: bottom sheet.
Pros: fastest, non-blocking. Cons: no review; needs an app-level upload store that outlives the page;
navigation can abort in-flight uploads; highest cost.

## Recommendation

Option 1: it extends the current panel and components (`UploadForm`, `UploadPreview`, `AssetError`),
works in the narrow task sheet and covers every required state with the least new state. If per-file
rename/tags prove necessary, add Option 2's editable rows later as an expansion of the same list.
Option 4 only if users routinely upload dozens of files while navigating.

## Open decisions for the maintainer

1. Chosen option (1–4).
2. Concurrency limit and maximum files per batch.
3. Duplicate file names inside a batch / against existing assets.
4. Whether in-flight cancel is required (needs abort support).
