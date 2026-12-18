// Narrow-screen layout contract for the upload queue (N1). JSDOM cannot measure pixel geometry:
// these assertions cover the responsive classes, the DOM order and the interactions that the
// measured Chromium evidence in /tmp/prismage-mobile-upload-n1-evidence relies on.
import { type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_UPLOAD_SETTINGS, type ProjectAsset, type UploadSettings } from 'shared';
import '@/i18n';
import { ApiClientError, queryClient } from '@/lib/api';
import { completeAsset, setAssetTags, transferAsset } from './upload-utils';
import { AssetUpload } from './upload';

vi.mock('./upload-utils', async (original) => ({
  ...(await original<typeof import('./upload-utils')>()),
  transferAsset: vi.fn(),
  completeAsset: vi.fn(),
  setAssetTags: vi.fn(),
}));

/** 80 characters including the extension, hyphenated and unbroken. */
const HYPHENATED =
  'Quarterly-business-review-deck-with-an-extremely-long-file-name-2026-Q4-fina.pdf';
const UNBROKEN = 'averylongunbrokenfilenamewithoutanyseparatorsusedtoprobelayoutlimits01234567.csv';

type Pending = {
  args: Parameters<typeof transferAsset>;
  reject: (error: unknown) => void;
  resolve: (value: string) => void;
};

function transfers() {
  const calls: Pending[] = [];
  vi.mocked(transferAsset).mockImplementation(
    (...args) => new Promise<string>((resolve, reject) => calls.push({ args, resolve, reject })),
  );
  return calls;
}

function tree(settings: UploadSettings = DEFAULT_UPLOAD_SETTINGS, children?: ReactNode) {
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AssetUpload projectId="p1" settings={settings}>
          {children}
        </AssetUpload>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const input = () => screen.getByLabelText('Upload files', { selector: 'input' });
const trigger = () => screen.getByRole('button', { name: 'Upload files' });
const rowOf = (name: string) =>
  within(screen.getByText(name).closest('[role="listitem"]') as HTMLElement);
const pdf = (name = HYPHENATED) => new File(['x'], name, { type: 'application/pdf' });
const csv = (name = UNBROKEN) => new File(['x'], name, { type: 'text/csv' });

beforeEach(() => {
  vi.mocked(transferAsset).mockReset().mockResolvedValue('asset-1');
  vi.mocked(completeAsset)
    .mockReset()
    .mockResolvedValue({ id: 'link-1' } as ProjectAsset);
  vi.mocked(setAssetTags)
    .mockReset()
    .mockResolvedValue({ id: 'link-1' } as ProjectAsset);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('puts the row actions on their own line on phones and keeps the name and status untruncated', () => {
  render(tree());
  fireEvent.change(input(), { target: { files: [pdf(), csv()] } });

  for (const name of [HYPHENATED, UNBROKEN]) {
    const row = rowOf(name);
    // The action bar wraps to a full-width line below `sm` and returns to the row above it.
    const actions = row.getByRole('button', { name: `Preview ${name}` }).parentElement!;
    expect(actions.dataset.slot).toBe('item-actions');
    expect(actions.classList.contains('max-sm:basis-full')).toBe(true);
    expect(actions.classList.contains('flex-wrap')).toBe(true);

    // Phone tap targets stay 44px; the tighter horizontal padding only applies below `sm`.
    for (const button of within(actions).getAllByRole('button')) {
      expect(button.classList.contains('min-h-11')).toBe(true);
      expect(button.classList.contains('max-sm:px-2')).toBe(true);
      expect(button.classList.contains('sm:min-h-8')).toBe(true);
    }

    // Filename, size and status keep their own block and are never clipped or truncated.
    const content = row.getByText(name).closest<HTMLElement>('[data-slot="item-content"]')!;
    expect(content.classList.contains('min-w-0')).toBe(true);
    const spans = Array.from(content.querySelectorAll<HTMLElement>(':scope > span'));
    expect(spans.map((span) => span.textContent)).toEqual([name, '1 B', 'Queued']);
    for (const span of spans) {
      expect(span.className).not.toMatch(/truncate|line-clamp|overflow-hidden|whitespace-nowrap/);
    }
    expect(spans[0]!.classList.contains('break-all')).toBe(true);
    expect(spans[0]!.textContent).toHaveLength(80);
  }
});

it('keeps preview, retry and remove reachable with the full name for a retryable failure', async () => {
  const calls = transfers();
  render(tree());
  fireEvent.change(input(), { target: { files: [pdf(), csv()] } });
  fireEvent.click(screen.getByRole('button', { name: 'Upload all' }));
  await waitFor(() => expect(calls).toHaveLength(2));
  await act(async () => calls[0]!.reject(new ApiClientError('FORBIDDEN', 403)));
  await act(async () => calls[1]!.reject(new ApiClientError('FORBIDDEN', 403)));

  const row = rowOf(HYPHENATED);
  expect(row.getByText('Failed: You do not have permission')).toBeInTheDocument();
  const actions = row.getByRole('button', { name: `Preview ${HYPHENATED}` }).parentElement!;
  expect(actions.classList.contains('max-sm:basis-full')).toBe(true);
  for (const label of ['Preview', 'Retry', 'Remove']) {
    const button = row.getByRole('button', { name: `${label} ${HYPHENATED}` });
    expect(button).toBeVisible();
    expect(button).toBeEnabled();
    expect(button.classList.contains('min-h-11')).toBe(true);
    expect(button.classList.contains('max-sm:px-2')).toBe(true);
  }

  // Retrying restarts only the failed row, with the same file and no layout-triggered extra work.
  fireEvent.click(row.getByRole('button', { name: `Retry ${HYPHENATED}` }));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2]!.args[1].name).toBe(HYPHENATED);
  expect(rowOf(UNBROKEN).getByText(/^Failed: /)).toBeInTheDocument();
});

it('keeps the preview toggle wired and returns focus to the picker after a narrow-screen remove', async () => {
  transfers();
  render(tree());
  fireEvent.change(input(), { target: { files: [pdf()] } });

  const preview = screen.getByRole('button', { name: `Preview ${HYPHENATED}` });
  expect(preview).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(preview);
  expect(preview).toHaveAttribute('aria-expanded', 'true');
  expect(document.getElementById(preview.getAttribute('aria-controls')!)).not.toBeNull();
  fireEvent.click(preview);
  expect(preview).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(screen.getByRole('button', { name: `Remove ${HYPHENATED}` }));
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  expect(trigger()).toHaveFocus();
});
