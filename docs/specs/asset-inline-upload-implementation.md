# Asset multi-upload, option 1 (inline queue): implementation specification

Task: "Multi-upload inline queue: executable specification" (`b84bf999-4f43-46b0-aca2-bc4652640b63`),
child of "upload multiplo assets" (`8ced998c-60ef-44b5-9727-7363c93d9e36`), project Prismage
(`3f786acf-9399-47cf-a79b-32cf03b6f87c`). Approved layout: option 1, `1-inline-queue.png`
(asset `86191297-41e1-498d-948f-cb7672a51a35`), mockup `asset-multi-upload-layouts/a.html`.

This is the contract for the implementation subtask. Everything marked VERIFIED was checked
against this branch (base `ffc4c19`) and the installed `@vercel/blob` 2.8.2. The implementer must
not widen the scope. Ask the coordinator about anything this document leaves open; do not guess.

## 1. Verified baseline

| Topic | Fact (VERIFIED) | Where |
|---|---|---|
| Upload panel | `AssetUpload` is keyed by `${projectId}:${taskId ?? ''}` and renders `UploadForm`. It holds one `File`, a `useMutation` and one `<progress>`. It shows `UploadPreview` and uploads only after "Upload selected file". | `web/src/features/assets/upload.tsx` |
| Drop | `useFileDrop(scope, onFile)` exists. It listens on `window` and delivers `dataTransfer.files[0]` only when the drop lands in the same dialog as `scope`. Native file inputs keep their default behaviour. **The coordinator's note that this file does not exist is wrong for this branch.** | `web/src/features/assets/use-file-drop.ts` |
| Picker | `<Input type="file">` has no `multiple`. Its `accept` lists MIME types plus extensions. It is disabled while pending or when `allowedTypes` is empty. | `upload.tsx:97-109` |
| Upload chain | `uploadAsset(projectId, file, settings, onProgress?, taskId?)`: client `isUploadable`, then `POST /api/projects/:id/assets/pathname` {name}, then SDK `upload(pathname, file, {access:'private', handleUploadUrl:'/api/assets/upload-token', clientPayload:{projectId,name,taskId}, headers:{'X-Requested-With':'prismage'}, contentType, multipart: size > 4 MiB, onUploadProgress})`, then `POST /api/assets/:assetId/complete` {projectId, taskId}. `assetId` is `pathname.split('/')[1]`. | `upload-utils.ts:55-87` |
| Other callers | `usePasteSave` (paste text/image dialogs) and `edit-project-dialog.tsx:122` (cover) call `uploadAsset` without progress or abort. | grep |
| Pathname | `assets/<randomUUID>/<sanitizeFilename(name)>`. Requires project `write`. It does not touch the database. | `server/src/services/assets.ts:484` |
| Token | `onBeforeGenerateToken` → `registerPendingUpload`. It checks the pathname, project write and the task (same project, readable, not archived), then **inserts an `assets` row with `status:'pending'`**. The token allows only the current types and size limit, `allowOverwrite:false`, valid for 10 min. | `assets.ts:500-539`, `routes/assets.ts:90` |
| Complete | `requirePendingUpload` (own, pending) → `store.head` → transaction: lock project, check the task, re-check pending, `checkUpload` (type/size against the current settings) → status `ready` + link + audit. A second `complete` for the same id fails with **404 `NOT_FOUND`** because the row is no longer pending. No duplicate is created. | `assets.ts:541-584`, `authz/assets.ts:41` |
| Orphans | Pending rows and uploaded but uncompleted blobs are **never cleaned up**: `// shortcut: no cleanup job, add one if pending rows accumulate`. Pending assets are invisible, because the readable filter requires `status = 'ready'` and they have no links. | `assets.ts:511`, `authz/assets.ts:13` |
| Name collisions | No uniqueness on the asset name. Unique indexes cover only `(project_id, asset_id)`, `(task_id, asset_id)` and `blob_pathname`. Every file gets a new UUID pathname, so equal names inside a batch or against existing assets create separate assets. Single upload and the CLI already behave this way. | `server/src/db/schema/assets.ts:25,67-68` |
| Name rules | `assetNameSchema` = trimmed, 1–255 chars. It applies to `pathname` and `clientPayload`; otherwise the server returns 400 `VALIDATION_ERROR`. | `shared/src/assets.ts:9,67-73` |
| Tags | `complete` accepts no tags. Tags are set with `PATCH /api/project-assets/:linkId` {tags}, which **replaces** the tags (idempotent) and needs `write` on the link. A link in an archived task returns 409 `TASK_ARCHIVED`. `tagsSchema` normalizes, removes duplicates and allows at most 20 tags (`PROPERTY_TAGS_MAX`) of at most 50 chars. | `shared/src/assets.ts:55`, `properties.ts:22-29`, `assets.ts:317` |
| Rate limits | The app has no rate limit on asset routes. The only `RATE_LIMITED` is password login. The SDK has a client-side `BlobServiceRateLimited` error, but `@vercel/blob/client` does not export it. | `services/password-login.ts:62` |
| SDK abort | `abortSignal` is supported by `upload()` (`client.d.ts:26`). It is passed to the token `fetch` (a `DOMException` `AbortError` on abort), to the single PUT through XHR, and to every multipart part request (`BlobRequestAbortedError`). **There is no multipart "abort" action**: only `create`/`upload`/`complete` exist, so parts already uploaded stay in the store, not committed. | `dist/client.js:389-397`, `dist/chunk-XKVPKJPO.js:626,808,1029-1165` |
| SDK multipart | In a browser: 6 parallel part uploads per file, 8 MiB parts, up to `6 × 8 MiB × 2 = 96 MiB` buffered per multipart file. Non-network errors are not retried, and network or 5xx errors are retried (default 10). | `chunk-XKVPKJPO.js:1167-1169,647,808-829` |
| SDK token errors | Any non-OK token response throws `BlobError("Failed to  retrieve the client token")`. **The server status and code are lost**, so a `FORBIDDEN` or `TASK_ARCHIVED` raised during token issuance looks like a generic failure on the client. | `client.js:398-400` |
| `api()` | Passes `RequestInit` through, so `signal` works. A non-OK response becomes `ApiClientError(code, status)`; a non-JSON body becomes `INTERNAL_ERROR`. A 401 clears the session. A network failure or abort rejects with the native error. | `web/src/lib/api.ts` |
| Refresh | `useRefreshAssets()` invalidates 8 query families without awaiting them. | `use-assets.ts:76` |
| Mounting | Project page: `{value === 'assets' && <AssetsPanel/>}`, so **leaving the Assets tab unmounts the queue**. Task sheet: Assets `TabsContent` is `forceMount hidden`, so the queue survives tab switches while the sheet stays open, and drops on other sheet tabs are delivered to it (existing behaviour, kept). Changing task or project remounts through the `AssetUpload` key and `TaskSheetContent key={id}`. | `project-detail-page.tsx:252`, `task-sheet.tsx:347,488` |
| UI kit | `Item`/`ItemGroup` (`role="list"`; `Item` sets no `role`), `Button`, `Badge`, `TagInput` (no `disabled` prop, fixed label "Tags"), native `<progress>`. | `components/ui/item.tsx`, `features/properties/tag-input.tsx` |
| i18n | `i18n.test.ts` checks that every literal `t('key')` exists in en, that it has the same keys as en, and that Italian plural families have `_one/_many/_other`. | `web/src/i18n/i18n.test.ts` |
| Browser tooling | `@playwright/test` 1.65.0 in the main checkout's `node_modules`; Chromium 1254 in `~/.cache/ms-playwright`. `playwright.config.ts` **requires `DATABASE_URL_TEST` and starts the API server**. The Vite dev proxy defaults `/api` to `http://localhost:3001`, which is the production-database instance. | `playwright.config.ts`, `web/vite.config.ts:17` |

## 2. Settled decisions

1. **No API, schema, migration or CLI change.** Every file reuses pathname → token → Blob → complete, and tags reuse `PATCH /project-assets/:id`. The CLI already uploads per file (`assets upload`), so CLI alignment, the CLI version and the update banner are untouched. Adding tags to `complete` would make tagging atomic, but it would need a shared schema change, a server change, a CLI flag, a version bump and a notice. That is rejected as out of scope.
2. **Upload starts only on "Upload all" (or Retry).** Picking or dropping only adds rows.
3. **Concurrency:** at most 3 rows in a network stage (`uploading`, `completing`, `tagging`) at once, and **at most 1 multipart transfer** (file > 4 MiB in `uploading`). Reason: SDK multipart already opens 6 part requests and buffers up to 96 MiB per file, so three parallel large files could buffer about 288 MiB and open 18 connections. Small files may start ahead of a waiting large file.
4. **List cap: 50 rows** (any status, including rejected and uploaded). Files beyond the cap are not added. A persistent status message names how many were not added; nothing is dropped silently. Reason: at most about 200 requests per run (3 per file plus 1 tag request), a readable task sheet, and no server-side cap to rely on. Larger batches: clear finished rows, or use the CLI.
5. **Duplicates are allowed and not deduplicated.** The same name, or the same file picked twice, gives separate rows and separate assets, as today. The user can remove extra rows before starting.
6. **Batch tags:** one `TagInput` for the whole list. Every move to `waiting` (start or retry) takes a snapshot of the current tags into the row. The tag editor is read-only while any row is `waiting/uploading/completing/tagging`. Empty tags mean no PATCH.
7. **Truthful cancellation:** Cancel is offered only in `uploading` (pathname, token and Blob transfer). After abort, `complete` is never called for that attempt, so **no asset is created**. A pending row and any uploaded bytes or blob may remain as invisible orphans; this is the existing behaviour, with no cleanup job. `completing` and `tagging` cannot be cancelled: server work cannot be recalled, and the UI does not claim a rollback.
8. **Retry resumes at the failed stage:**
   - no `assetId` or not transferred → full chain with a new pathname;
   - transferred but not completed → `complete` again with the same `assetId` (no re-transfer, no duplicate);
   - completed but tags failed → PATCH tags again.

   `NOT_FOUND` from `complete` → reason `unconfirmed`, not retryable: the asset may already exist.
9. **Unmount (leaving the tab, sheet or destination) acts as Cancel all:** it aborts rows in `uploading` and starts nothing new. Requests already completing or tagging finish on the server; a completion that arrives after unmount still calls `refresh()`. While rows are active, a `beforeunload` prompt guards against reload or close, and a visible hint warns about leaving. In-app navigation is not blocked (no dialog, no app-level store).
10. **Previews on demand only:** a per-row "Preview" toggle with at most one open `UploadPreview` at a time, which releases the previous object URL through the existing `useObjectUrl` cleanup. Rejected rows have no preview.
11. **Refresh once per run:** `refresh()` when the queue becomes idle and at least one `complete` or tag PATCH succeeded since the last refresh, plus the post-unmount case in decision 9. No refresh per file.
12. **Error reasons are honest:** network, 5xx, Blob and token-stage failures are indistinguishable, so they share the generic reason `failed`. The mockup's "Network error" is not used.

## 3. Files and ownership

The implementer may change only these files (plus the tests listed in §8):

| File | Change |
|---|---|
| `web/src/features/assets/upload-utils.ts` | Split the chain; add abort and tagging helpers (§4.1). Keep the `uploadAsset` signature and behaviour. |
| `web/src/features/assets/upload-queue.ts` (new) | Pure types, constants, validation, reducer, scheduler, summary, error mapping (§4.2). No React. |
| `web/src/features/assets/use-upload-queue.ts` (new) | The hook that drives the reducer and network calls (§4.3). |
| `web/src/features/assets/use-file-drop.ts` | Deliver every dropped file: `onFiles(files: File[])` (§4.4). |
| `web/src/features/assets/upload.tsx` | Replace the single-file `UploadForm` body with the queue UI (§5). Keep `AssetUpload`'s props, key and no-settings branch. |
| `web/src/i18n/locales/en/assets.json`, `it/assets.json` | Keys from §7. Remove `uploadSelected`, `cancelUpload`, `uploadProgress`, `progress`, `uploaded`. |
| `docs/specs/06-assets.md` line 50 | "drag-and-drop/upload button with progress" → "multi-file drag-and-drop/upload queue with per-file and total progress". |

Unchanged (any edit needs coordinator approval): server, shared, CLI, `usePasteSave`, paste dialogs,
`AddLinkDialog`, `ExistingAssetPicker`, `edit-project-dialog.tsx`, `TagInput`, `assets-tab.tsx`,
`task-sheet.tsx`, `UploadPreview`, `useObjectUrl`, `AssetError`.

## 4. Interfaces

### 4.1 `upload-utils.ts`

```ts
/** Files above this size use the SDK multipart upload. */
export const MULTIPART_BYTES = 4 * 1024 * 1024;

/** Pathname, token and Blob transfer. Nothing is linked yet. Returns the pending asset id. */
export async function transferAsset(
  projectId: string,
  file: File,
  settings: UploadSettings,
  onProgress: (percent: number) => void = () => {},
  taskId?: string,
  signal?: AbortSignal,
): Promise<string>;

/** Links the transferred file; NOT_FOUND means it is no longer pending (maybe already completed). */
export async function completeAsset(
  projectId: string,
  assetId: string,
  taskId?: string,
): Promise<ProjectAsset>;

/** Replaces the link's tags. */
export async function setAssetTags(linkId: string, tags: string[]): Promise<ProjectAsset>;

/** Unchanged signature: transferAsset + completeAsset. */
export async function uploadAsset(/* same as today */): Promise<ProjectAsset>;
```

- `transferAsset` = today's body up to `upload(...)`, with these changes:
  - `api(..., { method:'POST', body, signal })` for the pathname call;
  - `abortSignal: signal` and `multipart: file.size > MULTIPART_BYTES` on the SDK call;
  - returns `pathname.split('/')[1]!`.

  Keep `onProgress(0)` and the `isUploadable` guard.
- `completeAsset` = today's complete call; `setAssetTags` = `projectAssetSchema.parse(await api('/project-assets/${linkId}', {method:'PATCH', body: JSON.stringify({ tags })}))`.
- Existing `upload` mock assertions in `assets.test.tsx` use `objectContaining`, so the extra `abortSignal` key keeps them passing.

### 4.2 `upload-queue.ts` (pure)

```ts
export const MAX_QUEUE_ROWS = 50;
export const MAX_PARALLEL = 3;
export const MAX_PARALLEL_MULTIPART = 1;

export type RejectReason = 'name' | 'type' | 'size';
export type FailReason =
  | 'validation'   // VALIDATION_ERROR
  | 'permission'   // FORBIDDEN, INSUFFICIENT_SCOPE, UNAUTHENTICATED
  | 'archived'     // TASK_ARCHIVED
  | 'unavailable'  // INVALID_REFERENCE; NOT_FOUND before complete
  | 'unconfirmed'  // NOT_FOUND from complete
  | 'failed';      // anything else: network, 5xx, Blob, token stage
export type RowStatus =
  | 'rejected' | 'queued' | 'waiting' | 'uploading'
  | 'completing' | 'tagging' | 'uploaded' | 'failed' | 'cancelled';
export type Stage = 'transfer' | 'complete' | 'tags';

export type QueueRow = {
  id: string;            // crypto.randomUUID(), stable for the row's life, React key
  file: File;
  status: RowStatus;
  rejectReason?: RejectReason;   // only when status === 'rejected'
  failReason?: FailReason;       // only when status === 'failed'
  progress: number;      // transfer percent 0..100
  attempt: number;       // +1 on every move to 'waiting'; stale results are ignored
  tags: string[];        // snapshot taken on the move to 'waiting'
  assetId?: string;      // set once transferred
  link?: ProjectAsset;   // set once completed
};
export type QueueState = { rows: QueueRow[]; skipped: number };

export function rejectReason(file: File, settings: UploadSettings): RejectReason | null;
export function stageOf(row: QueueRow): Stage;     // link ? 'tags' : assetId ? 'complete' : 'transfer'
export function isRetryable(row: QueueRow): boolean;
export function nextToStart(rows: QueueRow[]): string[];
export function failReason(error: unknown, stage: Stage): FailReason;
export function summarize(rows: QueueRow[]): Summary;
export function queueReducer(state: QueueState, action: QueueAction): QueueState;
```

`rejectReason` (checks in this order; the first failure wins):
1. `!assetNameSchema.safeParse(file.name).success` → `'name'`;
2. `uploadContentType(file)` not in `settings.allowedTypes` → `'type'`;
3. `file.size > settings.maxBytes` → `'size'`;
4. otherwise `null`.

`isUploadable(file, s) === (rejectReason(file, s) === null)` for every file with a valid name.

`isRetryable(row)`:
- `status === 'cancelled'` → true;
- `status === 'failed'` → true only when `failReason` is not `'unconfirmed'` or `'validation'`.

`nextToStart(rows)`:
1. `active` = rows in `uploading|completing|tagging`; `large` = rows in `uploading` with `file.size > MULTIPART_BYTES`.
2. Walk the `waiting` rows in list order.
   - A small row starts if `active < MAX_PARALLEL`.
   - Only a large row resuming the `transfer` stage also needs `large < MAX_PARALLEL_MULTIPART`; if not, skip it and keep walking. Completion/tag retries of large files do not consume a multipart slot.
3. Each started row adds to the counters.
4. Return the started ids in order.

`failReason(error, stage)`:
- `ApiClientError` by code:
  - `VALIDATION_ERROR` → `validation`;
  - `FORBIDDEN | INSUFFICIENT_SCOPE | UNAUTHENTICATED` → `permission`;
  - `TASK_ARCHIVED` → `archived`;
  - `INVALID_REFERENCE` → `unavailable`;
  - `NOT_FOUND` → `stage === 'complete' ? 'unconfirmed' : 'unavailable'`;
  - other codes → `failed`.
- Anything else → `failed`.
- Aborts never reach this function (§4.3).

`Summary`:

```ts
type Summary = {
  total: number;      // rows not rejected
  uploaded: number;   // every row with a link, including active or retried tagging
  failed: number;     // status failed
  cancelled: number;
  rejected: number;
  queued: number;     // status queued
  active: number;     // waiting|uploading|completing|tagging
  started: boolean;   // any row not queued/rejected
  percent: number;    // 0..100 integer, see below
};
```

`percent`:
- Rows counted: `waiting|uploading|completing|tagging|uploaded|failed`.
- Weight of each row: `max(file.size, 1)`.
- Fraction:
  - `uploaded|completing|tagging` → 1;
  - `uploading` → `progress / 100`;
  - `failed` → 1 when `assetId` is set, else 0;
  - `waiting` → 0.
- `percent = Math.floor(100 × Σ w·f / Σ w)`, or 0 when no row is counted.

Reducer actions:
- Every action that names `{id, attempt}` is a **no-op** in either case:
  - the row is missing;
  - `row.attempt !== attempt`.
- Every action is also a no-op when its "from" status does not match.

| Action | From | To / effect |
|---|---|---|
| `add {files, settings, ids}` | — | Append up to `MAX_QUEUE_ROWS - rows.length` files in order. Valid files become `queued`; others become `rejected` with the reason. `skipped = files.length - appended`; every `add` replaces `skipped`. `progress 0, attempt 0, tags []`. |
| `start {tags, settings}` | `queued` | Re-run `rejectReason` against the current settings: an invalid file becomes `rejected`, a valid one becomes `waiting` with `attempt+1` and `tags` snapshot. |
| `begin {id, attempt}` | `waiting` | `uploading` if `stageOf` is `transfer`, `completing` if `complete`, `tagging` if `tags`. `progress` stays as is. |
| `progress {id, attempt, percent}` | `uploading` | `progress = clamp(percent, 0, 100)` |
| `transferred {id, attempt, assetId}` | `uploading` | `completing`, `assetId`, `progress 100` |
| `completed {id, attempt, link}` | `completing` | `link`; `tagging` if `tags.length`, else `uploaded` |
| `tagged {id, attempt}` | `tagging` | `uploaded` |
| `fail {id, attempt, reason}` | `uploading|completing|tagging` | `failed`, `failReason` |
| `cancel {id}` | `uploading` | `cancelled`, `progress` kept (shown as "Cancelled") |
| `cancelAll` | `waiting` → `queued`; `uploading` → `cancelled` | |
| `remove {id}` | `queued|waiting|rejected|failed|cancelled` | Delete the row. |
| `retry {id, tags}` | `isRetryable` | `waiting`, `attempt+1`, `tags` snapshot, `failReason` cleared; `progress = assetId ? 100 : 0`. A cancelled row has no `assetId` (decision 7), so it restarts from transfer. |
| `retryFailed {tags}` | every `failed` row that is retryable (not `cancelled`) | same as `retry` |
| `clear` | only when `summarize(rows).active === 0` | `{rows: [], skipped: 0}` |

### 4.3 `use-upload-queue.ts`

```ts
export function useUploadQueue(input: {
  projectId: string;
  taskId?: string;
  settings: UploadSettings;
}): {
  rows: QueueRow[];
  skipped: number;
  summary: Summary;
  add(files: File[]): void;
  start(tags: string[]): void;
  retry(id: string, tags: string[]): void;
  retryFailed(tags: string[]): void;
  cancel(id: string): void;
  cancelAll(): void;
  remove(id: string): void;
  clear(): void;
};
```

**State and refs**
- State: `useReducer(queueReducer, {rows: [], skipped: 0})`.
- `controllers: Map<rowId, AbortController>` holds only rows in transfer.
- `launched: Set<`${id}:${attempt}`>` guards against double starts.
- `disposed` ref; `dirty` ref (a complete or PATCH succeeded since the last refresh); `latestSettings` ref.
- The lifecycle effect must set `disposed.current = false` in setup and true in cleanup. The app mounts under React `StrictMode`; its setup/cleanup/setup probe must not leave a live queue permanently disposed. Test the actual hook under `StrictMode`.
- Each run owns its controller and attempt. Delete a controller map entry only when `controllers.get(id) === thatRunController`; a late settlement of a cancelled attempt must never delete the controller of a newer retry.

**Scheduler**
- An effect on `rows` runs `nextToStart(rows)`.
- For each id not in `launched`: add it, `dispatch(begin)`, `void run(row)`.

**`run(row)`**, with `attempt = row.attempt`:
1. **Transfer stage** (`stageOf === 'transfer'`):
   1. Create a controller and store it.
   2. `assetId = await transferAsset(projectId, file, latestSettings, p => dispatch(progress), taskId, signal)`.
   3. Delete the controller.
   4. **If `signal.aborted` or `disposed`, return**: never call `complete` after abort.
   5. `dispatch(transferred)`.
2. **Complete stage** (only when this run has no existing `row.link`; a tags-only retry must never call complete again):
   1. If `disposed`, return.
   2. `link = await completeAsset(projectId, assetId, taskId)`.
   3. `dirty = true`.
   4. If `disposed`, `refresh()` and return.
   5. `dispatch(completed)`.
3. **Tags stage** (when a newly completed upload has nonempty tags, OR this is a tags-only retry with an existing `row.link`):
   1. If `disposed`, return.
   2. For a tags-only retry, PATCH even when the new tags snapshot is `[]`: an earlier failed PATCH may have committed, so retry must replace with the newly chosen empty set rather than hang or silently keep stale tags.
   3. `await setAssetTags(link.id, row.tags)`.
   4. `dirty = true`.
   5. If `disposed`, `refresh()` and return.
   6. `dispatch(tagged)`.

Keep an explicit local `stage` updated immediately before each awaited operation, so a tags failure never maps as a completion failure. Aborted transfer promises must never execute completion, including when a cancelled older attempt settles after a retry.
4. **Errors:**
   - Abort or dispose (`signal.aborted || disposed`) → no dispatch, because `cancel` or unmount already set the state.
   - Otherwise `dispatch(fail {reason: failReason(error, stage)})`.
   - When `stage === 'complete'` and the reason is `unconfirmed`, also set `dirty = true`.

**Actions**
- `cancel(id)`: `controllers.get(id)?.abort()` and `dispatch(cancel)`.
- `cancelAll()`: abort every controller and `dispatch(cancelAll)`.
- `add(files)`:
  - ignore it when `settings.allowedTypes.length === 0`;
  - ids come from `crypto.randomUUID()`.

**Idle refresh**
- An effect runs when `summary.active` becomes 0.
- If `dirty`: `refresh()` and `dirty = false`.

**`beforeunload`**
- An effect, active only while `summary.active > 0`, adds a `beforeunload` listener that calls `event.preventDefault()` and sets `event.returnValue = ''`.
- The effect cleanup removes it.

**Unmount cleanup**
- `disposed = true`, then abort every controller.
- If `dirty`, `refresh()`.
- No state updates after unmount.

### 4.4 `use-file-drop.ts`

- Signature: `useFileDrop(scope, onFiles: (files: File[]) => void)`.
- On drop: `const files = Array.from(event.dataTransfer?.files ?? [])`, delivered when `files.length` and the dialog check passes (unchanged).
- Dragover and native-input handling stay unchanged.

## 5. UI (`upload.tsx`)

The structure follows the mockup; all text comes from §7 keys (`assets` namespace):

1. **Toolbar** (unchanged layout):
   - `Button` "Upload files" (`upload`), still the first item of the `flex-wrap` toolbar, before `actions`.
   - The hidden `<Input type="file" multiple accept=…>` has `aria-label={t('upload')}`. Its `onChange`: `add(Array.from(files))`, then `event.target.value = ''`, so the same file can be chosen again.
   - Picker and drop stay **enabled while uploading**. They are disabled only when `allowedTypes` is empty.
2. **Hint line:** `dropFile` + `uploadLimit` + extensions (unchanged structure; the `<label htmlFor>` stays).
3. **Skipped notice** (`skipped > 0`): `<p role="status">` with `queue.skipped` (count, max 50).
4. **Row list** (only when `rows.length`):
   - `<ItemGroup aria-label={t('queue.title')} className="gap-0 divide-y border">`.
   - Each row is `<Item role="listitem" size="sm">` containing:
     - `ItemMedia` with `FileIcon aria-hidden`;
     - `ItemContent`:
       - name: `break-all`;
       - `formatBytes(size)`;
       - the status text (§6);
       - for `uploading`, a `<progress max=100 value>` with `aria-label=queue.fileProgress{name}`;
       - for `completing|tagging`, the same `<progress>` without `value` (indeterminate);
     - `ItemActions` with the row buttons (§6).
   - Buttons are `size="sm" variant="outline"`, with visible short text and an `aria-label` that starts with that text and adds the file name (label-in-name).
   - Under the open-preview row: `<UploadPreview key={row.id} file={row.file}/>`.
5. **Footer** (only when `rows.length`), a `flex flex-wrap items-center gap-2` row:
   - Summary `<p role="status">`, **counts only**:
     - `queue.uploadedOf {uploaded,total}`;
     - ` · queue.failedCount` if failed;
     - ` · queue.cancelledCount` if cancelled;
     - ` · queue.rejectedCount` if rejected.

     The percent is not in the live region.
   - If `summary.started`: a total `<progress max=100 value=percent aria-label=queue.totalProgress>` and visible `Intl.NumberFormat(lang,{style:'percent',maximumFractionDigits:0}).format(percent/100)` (`aria-hidden`).
   - **Batch tags:** `<fieldset>` with `<legend>` = `queue.batchTags`.
     - Idle: `TagInput id={`${id}-tags`}` (no suggestions).
     - While `summary.active > 0`: read-only `Badge` list (or `queue.noTags` when empty) and the `queue.tagsFrozen` hint.
     - `start` and retries first commit a pending draft: `normalizeTerm(draft)` if non-empty, not duplicate, < 20 tags; then clear the draft.
   - Buttons, in this order, each shown when its condition holds:

     | Button | Shown when |
     |---|---|
     | `queue.start` "Upload all" | `summary.queued > 0` (also while running; new rows join the run) |
     | `queue.cancelAll` | `summary.active > 0` |
     | `queue.retryFailed` `{n}` | retryable failed count > 0 |
     | `queue.done` | `active === 0 && rows.length > 0` and every row is `uploaded` |
     | `queue.clear` | `active === 0 && rows.length > 0` and not every row is `uploaded` |

     Done and Clear both run `clear()`.
   - `queue.keepOpen` muted hint while `summary.active > 0`.
6. **Removed:** the single preview, "Upload selected file", the single progress and "File uploaded." `AssetError` is no longer used for selection errors; row reasons replace it.
7. **Focus:** after Remove, Dismiss, Clear or Done, focus moves to the "Upload files" button. No other focus is moved programmatically.
8. **Layout:**
   - Rows wrap: `ItemContent min-w-0`, `ItemActions flex-wrap`.
   - At 390 px and in the task sheet (`sm:max-w-xl`), the actions drop under the text, with no horizontal scroll.
   - Touch targets: `min-h-11 sm:min-h-8` on row buttons.
   - The list has no internal scroll container (the cap keeps it bounded).

## 6. Row status and actions

| Status | Text | Actions |
|---|---|---|
| `queued` | `queue.status.queued` | Preview, Remove |
| `waiting` | `queue.status.waiting` | Preview, Remove |
| `uploading` | `queue.status.uploading` + per-file bar | Preview, Cancel |
| `completing` | `queue.status.completing` + indeterminate bar | Preview |
| `tagging` | `queue.status.tagging` + indeterminate bar | Preview |
| `uploaded` | `queue.status.uploaded` | Preview |
| `failed`, stage `tags` | `queue.status.tagsFailed {reason}` | Preview, Retry |
| `failed`, other | `queue.status.failed {reason}` | Preview, Retry (if retryable), Remove |
| `cancelled` | `queue.status.cancelled` | Preview, Retry, Remove |
| `rejected` | `queue.status.rejected {reason}` | Dismiss |

- `reason` text: `queue.reject.<reason>` (`size` gets `{size: formatBytes(maxBytes)}`) or `queue.fail.<reason>`.
- Use literal keys through a `Record<Reason, string>` built with `t('…')` calls, so `i18n.test.ts` checks them.
- Preview is a toggle `Button` with `aria-expanded` and `aria-controls`. Opening one closes the others. Removing a row, Clear, Done and unmount close it.

## 7. Locale keys (`assets` namespace)

English is the source locale. Italian translations belong only in
`web/src/i18n/locales/it/assets.json`, with the same keys and interpolation variables.

Changed:

| Key | English source |
|---|---|
| `upload` | Upload files |
| `dropFile` | Drop files anywhere on this tab. |

New `queue` object:

| Key | English source |
|---|---|
| `title` | Files to upload |
| `batchTags` | Tags for all files |
| `noTags` | No tags |
| `tagsFrozen` | Tags cannot change while files are uploading. |
| `start` | Upload all |
| `cancelAll` | Cancel all |
| `retryFailed` | Retry failed ({{n}}) |
| `clear` | Clear |
| `done` | Done |
| `preview` / `previewLabel` | Preview / Preview {{name}} |
| `remove` / `removeLabel` | Remove / Remove {{name}} |
| `dismiss` / `dismissLabel` | Dismiss / Dismiss {{name}} |
| `cancel` / `cancelLabel` | Cancel / Cancel {{name}} |
| `retry` / `retryLabel` | Retry / Retry {{name}} |
| `fileProgress` | Upload progress of {{name}} |
| `totalProgress` | Total upload progress |
| `uploadedOf` | {{uploaded}} of {{total}} uploaded |
| `failedCount_*` | {{count}} failed |
| `cancelledCount_*` | {{count}} cancelled |
| `rejectedCount_*` | {{count}} rejected |
| `skipped_*` | one: {{count}} file was not added: the list holds at most {{max}} files. other: {{count}} files were not added: the list holds at most {{max}} files. |
| `keepOpen` | Keep this page open until the uploads finish. Leaving it cancels transfers in progress. |
| `status.queued` | Queued |
| `status.waiting` | Waiting |
| `status.uploading` | Uploading |
| `status.completing` | Finishing |
| `status.tagging` | Applying tags |
| `status.uploaded` | Uploaded |
| `status.cancelled` | Cancelled |
| `status.failed` | Failed: {{reason}} |
| `status.tagsFailed` | Uploaded; tags not applied: {{reason}} |
| `status.rejected` | Rejected: {{reason}} |
| `reject.name` | File name must be 1–255 characters |
| `reject.type` | File type not allowed |
| `reject.size` | Exceeds the {{size}} limit |
| `fail.validation` | Not allowed by the current upload settings |
| `fail.permission` | You do not have permission |
| `fail.archived` | The task is archived |
| `fail.unavailable` | The project or task is no longer available |
| `fail.unconfirmed` | Status unknown; check the asset list before uploading it again |
| `fail.failed` | Upload failed. Try again. |

`_*` means `_one/_other` in en and `_one/_many/_other` in it. Use `{{n}}`, not `{{count}}`, in
`retryFailed`, so it is not a plural family.

## 8. Tests

The tests below are prospective: none of them exists yet. Every new test must fail on today's
code, or cover a stated regression.

### 8.1 `web/src/features/assets/upload-queue.test.ts` (new, pure; `// @vitest-environment node` if `File` is available, else jsdom)

1. `rejectReason`: valid → null; `.html` → type; `maxBytes + 1` → size; name of 256 chars or `'   '` → name; precedence name > type > size; `.md` with `text/plain` and ZIP variants accepted (agrees with `isUploadable`).
2. `add`:
   - mixed valid/invalid → queued/rejected in input order;
   - unique ids;
   - 50-row cap: 48 rows + 5 files → 2 added, `skipped 3`;
   - the next `add` resets `skipped`;
   - a full list → 0 added, all skipped.
3. `start`:
   - only `queued` rows → `waiting` with `attempt 1` and a tags snapshot;
   - rejected, uploaded and failed rows untouched;
   - a row invalid under new settings → rejected.
4. `nextToStart`:
   - 5 small waiting → first 3;
   - 2 active + 2 waiting → 1;
   - large, large, small waiting → large1 and small (large2 skipped);
   - a large uploading row blocks large rows but not small ones;
   - `completing` counts toward 3 but not toward the large limit;
   - none when 3 active.
5. Stale guard: `progress`, `transferred`, `completed`, `fail` with an old attempt or missing id → state unchanged; `transferred` after `cancel` → unchanged.
6. Transitions:
   - `completed` with tags → tagging, without → uploaded;
   - `tagged` → uploaded;
   - `fail` from each network status.
7. Retry:
   - cancelled → waiting, progress 0, no assetId;
   - failed at complete (assetId set) → waiting, `stageOf === 'complete'`;
   - failed at tags → `stageOf === 'tags'`;
   - `unconfirmed` and `validation` not retryable;
   - `retryFailed` skips cancelled and non-retryable rows;
   - retry snapshots the new tags.
8. `cancelAll`: waiting → queued, uploading → cancelled, completing/tagging untouched.
9. `remove` allowed and refused per §4.2; `clear` refused while active.
10. `failReason`: every code mapping; `NOT_FOUND` by stage; a `TypeError` or `BlobError`-like `Error` → failed.
11. `summarize`:
    - counts;
    - byte-weighted percent with mixed states;
    - zero-byte files;
    - a failed row with `assetId` counts as 1;
    - all queued → `started false`, percent 0.

### 8.2 `web/src/features/assets/upload-preview.test.tsx` (rewrite: rename to `upload.test.tsx` is NOT required; keep the file, replace the cases)

Mock `transferAsset`, `completeAsset` and `setAssetTags` (not `uploadAsset`). Use controllable promises; record the `signal`.

1. Multi pick: 3 files → 3 rows, no request until "Upload all"; then exactly 3 `transferAsset` calls with projectId/taskId (task case `t1`).
2. Drop several files on the tab → rows added; a drop inside a dialog is ignored (`fireEvent.drop` returns false; no rows).
3. Adding while running: the new row stays `Queued` until "Upload all" is clicked again.
4. Concurrency: 5 small files → 3 transfers in flight; resolving one starts the 4th. Two files of 5 MiB → second transfer starts only after the first leaves `uploading`.
5. 51 files → 50 rows and the skipped status text.
6. Rejected rows show the reason and a Dismiss button, no preview and no request; Dismiss removes the row and focuses "Upload files".
7. Preview:
   - no object URL is created on pick;
   - "Preview a.png" creates one;
   - opening b revokes a's URL;
   - Remove, Clear and unmount revoke it;
   - escaped Markdown excerpt and the video `controls` case are kept from the old tests.
8. Per-file progress `<progress>` value follows `onProgress`; total progress byte-weighted; the summary live region does not contain the percent.
9. Cancel during transfer:
   - the signal is aborted;
   - the row shows `Cancelled`;
   - `completeAsset` is **never** called, even if the mocked transfer resolves afterwards;
   - Retry restarts `transferAsset` (new call).
10. Cancel is not offered in `completing`/`tagging`; Cancel all → waiting back to `Queued`, uploading cancelled, completing untouched.
11. Partial failure:
    - one transfer rejects → `Failed: Upload failed. Try again.`, the others finish;
    - "Retry failed (1)" retries only that one.
12. Complete failure resumes:
    - `completeAsset` rejects `ApiClientError('INTERNAL_ERROR',500)`;
    - Retry calls `completeAsset` with the same assetId and **does not** call `transferAsset` again;
    - `NOT_FOUND` → unconfirmed text, no Retry.
13. Tags:
    - tags `docs, Docs ` → one PATCH per uploaded file with `['docs']`;
    - empty tags → no PATCH;
    - the tag editor is read-only during the run and editable after;
    - a PATCH failure shows `Uploaded; tags not applied`, and Retry calls only `setAssetTags`;
    - the uploaded count includes that row;
    - a pending typed draft is committed on Upload all;
    - after a tags failure, clear all common tags and retry: exactly one PATCH with `[]`, no transfer or complete call, then `uploaded` (no permanently tagging row).
14. Done/Clear:
    - all uploaded → Done removes rows;
    - with failures → Clear;
    - neither shown while active.
15. Refresh: `invalidateQueries` spy → called once after the run settles, not per file.
16. Destination isolation (keep the `it.each` project/task cases): rerender with another destination → rows gone, in-flight signal aborted, no `completeAsset` after abort, new rows use the new ids.
17. Unmount during `completing`: the request resolves after unmount → refresh called, `setAssetTags` not called, no React warnings.
18. `beforeunload`: dispatch an event while active → `defaultPrevented`; after idle → not prevented.
19. Settings with `allowedTypes: []` → picker disabled and drops ignored.
20. Mount the hook/UI under React `StrictMode`: uploads still start after the setup/cleanup/setup probe, and exactly one transfer starts per row/attempt.
21. Cancel a transfer, immediately retry, then settle the old transfer promise: the old run must not remove the new controller, complete the old asset, change the new attempt's row or prevent cancelling the new attempt.

### 8.3 Update existing tests (labels only, plus the new start step)

- `web/src/features/assets/assets.test.tsx`:
  - `'Upload file'` → `'Upload files'`;
  - "Upload selected file" → "Upload all";
  - "File uploaded." → `1 of 1 uploaded`;
  - drop text → `Drop files anywhere on this tab.`;
  - the progress test now uses `Upload progress of notes.md`;
  - "rejects disallowed types" asserts the row reason instead of `role="alert"`.
  - Keep every SDK-argument assertion (`access`, `handleUploadUrl`, headers, `clientPayload`, `contentType`) and add `abortSignal: expect.any(AbortSignal)`.
- `web/src/features/tasks/task-sheet.test.tsx` (lines ~691-790, 835, 1536): the same label updates. The task-owned upload still sends `taskId`.
- `web/src/features/projects/project-admin-actions.test.tsx`: unchanged (cover still uses `uploadAsset`).
- Paste tests: unchanged; they must still pass (shared `uploadAsset`).

### 8.4 Mocked browser check (desktop 1280×800 and mobile 390×844)

- **New file:** `e2e/batch-asset-upload.spec.ts`, following `e2e/batch-task-layout.spec.ts`.
- **Mocked routes:**
  - `page.route('**/api/**')` for `auth/me`, the project, the assets list, `settings/upload`, `pathname`, `upload-token` (`{type:'blob.generate-client-token', clientToken:'vercel_blob_client_teststore_x'}`), `complete` and the PATCH.
  - `page.route('https://vercel.com/api/blob/**')` returning a put result.
  - **Every other external request is aborted.**
  - The exact SDK request shape is NOT VERIFIED until the first run. Adjust the mocks to the requests you observe, and never contact the real Blob API.
- **Checks:**
  - pick 4 files (one oversize, one `.html`);
  - Upload all;
  - the rows' states;
  - no horizontal overflow (`document.documentElement.scrollWidth <= innerWidth`) on the project Assets tab and in the task sheet;
  - screenshots of the in-progress, partial-failure and done states.
- **Running it:**
  - The repository config requires `DATABASE_URL_TEST` and starts the API server, so the implementer must **not** run it through that config.
  - Use an uncommitted scratch config with only `webServer: npm run dev -w web`, `WEB_PORT=5174`, `API_PROXY_TARGET=http://127.0.0.1:9` (a dead port, so nothing reaches 3001), with `testDir` pointing at `e2e` and `testMatch: 'batch-asset-upload.spec.ts'`.
  - Run it with the main checkout's installed `@playwright/test` and Chromium (no install).

### 8.5 Commands (implementer)

```
npx vitest run web/src/features/assets web/src/features/tasks/task-sheet.test.tsx web/src/features/projects/project-admin-actions.test.tsx web/src/i18n
npm run typecheck -w web
npx eslint web/src/features/assets web/src/i18n
npx prettier --check web/src/features/assets web/src/i18n docs/specs/06-assets.md
git diff --check
```

Not allowed for the implementer without coordinator approval: server tests or test-database
setup, `npm run build -w web` (it regenerates the CLI tarball, which this change must not alter),
real uploads, production services or ports 3001/5173, migrations, merge, push or deploy.

## 9. Acceptance criteria

1. One or more files picked or dropped are listed. Nothing is sent before "Upload all". Rejected files show the reason and are never sent.
2. At most 3 network-stage rows and at most 1 multipart transfer run at once. The 50-row cap reports skipped files.
3. Per-file and total progress follow §4.2. The live region carries counts only.
4. Cancel aborts the transfer and never completes that attempt. Cancel is not offered after the transfer.
5. Retry resumes at the failed stage: no re-transfer after a successful transfer, and no automatic retry after `unconfirmed`.
6. Batch tags are applied once per uploaded file, cannot be edited during a run, and tag failures are retryable without re-uploading.
7. Uploaded rows stay until Done or Clear. The list refreshes once per run.
8. A destination change or unmount aborts transfers and leaks no object URL. Rows never carry over.
9. Paste text, paste image, add link, link existing and cover upload behave as before.
10. Server, shared, CLI, database and CLI version are unchanged (`git diff --stat` touches only §3 files and tests).
11. en and it locale keys are complete. All §8.5 commands pass; the §8.4 screenshots are attached for review.

## 10. Known limits (accepted, not to be fixed here)

- Orphan pending rows and Blob objects after a cancel, a failure, a closed tab or abandoned multipart parts: existing shortcut, no cleanup job. A cleanup job would be a separate server task.
- Token-stage server errors (permission, archived task) show the generic reason, because the SDK hides the status.
- Leaving the project Assets tab cancels transfers that have not finished. A background upload store is the rejected option 4.
- A file whose transfer finished just as Cancel was pressed may leave an orphan blob. No asset is created.
