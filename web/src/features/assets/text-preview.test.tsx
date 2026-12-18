import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Asset } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { MemoryRouter } from 'react-router';
import { previewKind } from './asset-file';
import { AssetPreview } from './preview';
import { CSV_PREVIEW_MAX_ROWS, TEXT_PREVIEW_MAX_BYTES } from './text-preview';

const id = '00000000-0000-4000-8000-000000000001';
const asset = (name: string, contentType: string): Asset => ({
  id,
  kind: 'file',
  status: 'ready',
  name,
  blobPathname: null,
  url: null,
  contentType,
  sizeBytes: 1,
  uploader: {
    id: '00000000-0000-4000-8000-0000000000c0',
    name: null,
    email: 'a@x.test',
    avatarUrl: null,
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  canDelete: false,
});
const txt = asset('notes.txt', 'text/plain');
const csv = asset('data.csv', 'text/csv');
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

function open(target: Asset, body: BodyInit | null, status = 200) {
  fetcher = vi.fn(async () => new Response(body, { status }));
  vi.stubGlobal('fetch', fetcher);
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AssetPreview asset={target} projectId="p1" close={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('previews text/plain and text/csv, with or without a charset, and nothing else textual', () => {
  expect(previewKind(txt)).toBe('text');
  expect(previewKind(csv)).toBe('csv');
  expect(previewKind({ kind: 'file', contentType: 'text/csv; charset=utf-8' })).toBe('csv');
  expect(previewKind({ kind: 'file', contentType: 'text/html' })).toBeNull();
  expect(previewKind({ kind: 'link', contentType: 'text/csv' })).toBeNull();
});

it('shows a text file as plain text in a labelled, scrollable block, never as HTML', async () => {
  const body = '<script>alert(1)</script>\n  indented   spaces\n' + 'long'.repeat(100);
  open(txt, body);
  const region = await screen.findByRole('region', { name: 'Preview notes.txt' });
  expect(region).toHaveAttribute('tabindex', '0');
  await waitFor(() => expect(region.querySelector('pre')).not.toBeNull());
  const block = region.querySelector('pre')!;
  // The text keeps its exact whitespace and markup characters.
  expect(block.textContent).toBe(body);
  expect(block).toHaveClass('font-mono', 'overflow-auto', 'whitespace-pre-wrap');
  expect(document.querySelector('script')).toBeNull();
  expect(fetcher).toHaveBeenCalledWith(`/api/assets/${id}/download`, {
    credentials: 'same-origin',
    cache: 'no-store',
  });
});

it('shows a CSV file as a table with the first row as header', async () => {
  open(csv, '﻿name,note\r\n"Doe, Jane","line one\nline two"\r\n"say ""hi""",<b>x</b>\r\n');
  const table = await screen.findByRole('table', { name: 'Preview data.csv' });
  const headers = within(table).getAllByRole('columnheader');
  expect(headers.map((header) => header.textContent)).toEqual(['name', 'note']);
  expect(headers[0]).toHaveAttribute('scope', 'col');
  const body = within(table).getAllByRole('row').slice(1);
  expect(
    body.map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ),
  ).toEqual([
    ['Doe, Jane', 'line one\nline two'],
    ['say "hi"', '<b>x</b>'],
  ]);
  expect(table.querySelector('b')).toBeNull();
  // The wrapper scrolls in both directions, so the sticky header sticks inside it.
  expect(table.closest('[data-slot="table-container"]')).toHaveClass('overflow-auto');
  expect(table.querySelector('thead')).toHaveClass('sticky');
});

it('shows a semicolon-separated CSV as a table too', async () => {
  open(csv, 'name;price;note\r\nAda;1,50;"a;b"\r\n');
  const table = await screen.findByRole('table');
  expect(
    within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent),
  ).toEqual(['name', 'price', 'note']);
  const cells = within(table).getAllByRole('row')[1]!.querySelectorAll('td');
  expect([...cells].map((cell) => cell.textContent)).toEqual(['Ada', '1,50', 'a;b']);
});

it('pads short rows so every row has every column', async () => {
  open(csv, 'a,b,c\n1\n1,2,3,4');
  const table = await screen.findByRole('table');
  const counts = within(table)
    .getAllByRole('row')
    .map((row) => row.querySelectorAll('th, td').length);
  expect(counts).toEqual([4, 4, 4]);
});

it('says so when a CSV or text file is empty', async () => {
  open(csv, '');
  expect(await screen.findByText('This file is empty.')).toBeInTheDocument();
  expect(screen.queryByRole('table')).toBeNull();
  cleanup();
  open(txt, '﻿');
  expect(await screen.findByText('This file is empty.')).toBeInTheDocument();
});

it('truncates a CSV at the row limit and points to the download', async () => {
  const lines = ['id,value', ...Array.from({ length: 700 }, (_, i) => `${i},v${i}`)];
  open(csv, lines.join('\n'));
  const table = await screen.findByRole('table');
  expect(within(table).getAllByRole('row')).toHaveLength(CSV_PREVIEW_MAX_ROWS);
  const notice = screen.getByRole('status');
  expect(notice).toHaveTextContent('showing only the first 500 rows');
  expect(notice).toHaveTextContent('Download the file');
  expect(screen.getByRole('link', { name: 'Open / download' })).toBeInTheDocument();
});

it('truncates at the byte limit, drops the cut row and says so', async () => {
  // Long rows: the byte limit is reached long before the row limit.
  const line = `${'a'.repeat(5000)},${'b'.repeat(5000)}\n`;
  open(csv, line.repeat(Math.ceil(TEXT_PREVIEW_MAX_BYTES / line.length) + 5));
  const table = await screen.findByRole('table');
  expect(screen.getByRole('status')).toHaveTextContent('showing only the first 1 MB');
  const shown = within(table).getAllByRole('row');
  expect(shown.length).toBeLessThan(CSV_PREVIEW_MAX_ROWS);
  // Every shown row is whole: the one cut by the limit is not rendered.
  for (const row of shown)
    expect([...row.querySelectorAll('th, td')].map((cell) => cell.textContent?.length)).toEqual([
      5000, 5000,
    ]);
  cleanup();
  open(txt, 'x'.repeat(TEXT_PREVIEW_MAX_BYTES + 10));
  const block = await screen.findByText(/^x+$/);
  expect(block.textContent).toHaveLength(TEXT_PREVIEW_MAX_BYTES);
  expect(screen.getByRole('status')).toHaveTextContent('Preview truncated');
});

it('shows an error and no content when the file cannot be fetched', async () => {
  open(txt, 'secret', 404);
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByText('secret')).toBeNull();
  cleanup();
  open(csv, 'a,b', 500);
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('table')).toBeNull();
});

it('shows a fallback instead of garbled text for bytes that are not UTF-8', async () => {
  open(csv, new Uint8Array([0x61, 0x2c, 0xff, 0xfe]));
  expect(await screen.findByRole('alert')).toHaveTextContent('not valid UTF-8 text');
  expect(screen.queryByRole('table')).toBeNull();
});

it('keeps the download button next to every text preview', async () => {
  open(txt, 'hello');
  await screen.findByText('hello');
  expect(screen.getByRole('link', { name: 'Open / download' })).toBeInTheDocument();
});
