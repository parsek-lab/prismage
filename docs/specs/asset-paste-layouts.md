# Asset paste: layout variants

Four layout options for adding two functions to the project Assets tab
(`web/src/features/assets/upload.tsx`, `assets-tab.tsx`):

- **Paste text**: save pasted text to blob as a text file, format `.md` (default), `.txt` or `.csv`.
- **Paste image**: save an image pasted from the clipboard as a `.png` file.

Reference screenshot of the current UI: asset `assets-ui.png`
(`7fde94a9-7692-4d95-bfb8-2090bd38b813`), project `Prismage`
(`3f786acf-9399-47cf-a79b-32cf03b6f87c`).

Mockups below use the app's dark theme tokens (`.dark` in `web/src/index.css`).
Interactive canvas (sgajo theme): https://claude.ai/artifact/XwbGRjaXXoUzqNScWV6DSM (private).

All variants keep the current style: dashed-border panel, square corners, primary
`Upload file` button, outline secondary buttons, mono muted hints.

## A · Tabs in one panel

One dashed panel with three tabs. Each source has its own pane.

![Variant A, Paste text tab](asset-paste-layouts/a-tabs-paste-text.png)

![Variant A, Paste image tab](asset-paste-layouts/a-tabs-paste-image.png)

- **Upload file** tab: the current content, unchanged.
- **Paste text** tab: file name, format select, textarea, `Save as file` / `Clear`.
- **Paste image** tab: focusable area ("Press Ctrl+V to paste an image"), a
  `Paste from clipboard` button, file name with fixed `.png` suffix, `Save image`.
- Pros: every function is visible and labelled; panes have room to grow.
- Cons: taller panel; one more click to reach paste; new tab state to manage.

## B · Single drop-or-paste zone

The current panel stays as is and also accepts Ctrl+V. The pasted type is detected
and a draft appears below the hints, in the place of today's upload preview.

![Variant B, single drop-or-paste zone](asset-paste-layouts/b-single-zone.png)

- Text: editable textarea, file name, segmented format control.
- Image: the existing `UploadPreview` is reused; no format choice, always PNG.
- Pros: smallest footprint when idle; pasted content becomes a `File`, so the
  existing validation, preview and `uploadAsset` flow are reused.
- Cons: paste is discoverable only through the hint; needs a paste listener scoped
  so it does not hijack pastes into other inputs; no way to type text from scratch
  without pasting first.

## C · Action toolbar + dialog

The panel collapses to one row of actions; the tab becomes the drop target. Each
paste function opens a dialog, like the existing `AddLinkDialog`.

![Variant C, action toolbar with the Paste text dialog](asset-paste-layouts/c-toolbar-dialog.png)

- Pros: most compact page; consistent with the other dialogs; focus is trapped in
  the dialog, so Ctrl+V has an unambiguous target.
- Cons: five buttons in a row wrap on narrow screens; the drop zone loses its
  visible boundary; the upload preview/progress needs a new home.

## D · Two columns: file | paste

Two dashed panels side by side: files on the left, clipboard on the right.

![Variant D, file and clipboard columns](asset-paste-layouts/d-two-columns.png)

- One text box accepts both: pasted text stays in it; a pasted image replaces it
  with a preview and locks the format to PNG.
- Pros: both sources always visible, no mode switch; paste target is explicit.
- Cons: tallest layout; columns must stack on mobile and in the narrow task sheet.

## Comparison

| Variant | Idle height | Paste discoverability | Reuse of current upload flow | New UI state |
| ------- | ----------- | --------------------- | ---------------------------- | ------------ |
| A       | Medium      | High                  | Partial                      | Tabs         |
| B       | Low         | Low (hint only)       | Full                         | None         |
| C       | Lowest      | High                  | Partial                      | Dialogs      |
| D       | High        | High                  | Partial                      | None         |

Not covered by the mockups: error and progress states, mobile viewport, the task
Assets tab.
