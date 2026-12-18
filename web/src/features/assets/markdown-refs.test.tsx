import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Asset } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { MemoryRouter } from 'react-router';
import { fireEvent } from '@testing-library/react';
import { AssetBrowser } from './asset-browser';
import { AssetPreview } from './preview';

const base = '00000000-0000-4000-8000-0000000000';
const mk = (n: number, name: string, contentType: string): Asset => ({
  id: `${base}${String(n).padStart(2, '0')}`,
  kind: 'file',
  status: 'ready',
  name,
  blobPathname: null,
  url: null,
  contentType,
  sizeBytes: 1,
  uploader: { id: `${base}c0`, name: null, email: 'a@example.com', avatarUrl: null },
  createdAt: '2026-01-01T00:00:00.000Z',
  canDelete: false,
});
const doc = mk(1, 'handoff.md', 'text/markdown');
const svg = mk(2, '01_arch.svg', 'image/svg+xml');
const pdf = mk(3, 'spec.pdf', 'application/pdf');
const projectA = `${base}a1`;
const projectB = `${base}b1`;
const link = (asset: Asset, projectId: string) => ({
  id: `${base}f${asset.id.slice(-1)}`,
  projectId,
  projectName: 'P',
  asset,
  createdBy: `${base}c0`,
  createdAt: asset.createdAt,
  tags: [],
  canUnlink: false,
  canRemove: false,
  taskOwned: false,
  task: null,
  teamOverride: false,
  teams: [],
});
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
function open(markdown: string, projects: Record<string, Asset[] | number>, projectId = projectA) {
  fetcher = vi.fn(async (path) => {
    const p = String(path);
    if (p === `/api/assets/${doc.id}/download`) return new Response(markdown);
    const match = /^\/api\/projects\/([^/?]+)\/assets/.exec(p);
    const items = match && projects[match[1]!];
    if (typeof items === 'number') return new Response('{}', { status: items });
    if (items)
      return new Response(JSON.stringify({ items: items.map((a) => link(a, match![1]!)) }), {
        headers: { 'Content-Type': 'application/json' },
      });
    throw new Error(`Unexpected request ${p}`);
  });
  vi.stubGlobal('fetch', fetcher);
  return render(
    <QueryClientProvider client={queryClient}>
      <AssetPreview asset={doc} projectId={projectId} close={() => {}} />
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('renders resolved SVG as an authorized img and other files as download links', async () => {
  open('![Arch](diagrams/01_arch.svg)\n\n[Spec](docs/spec.pdf)', { [projectA]: [doc, svg, pdf] });
  const img = await screen.findByRole('img', { name: 'Arch' });
  expect(img).toHaveAttribute('src', `/api/assets/${svg.id}/download`);
  expect(
    document.querySelector('[data-slot="dialog-content"] .md-preview svg, object, iframe'),
  ).toBeNull();
  const spec = screen.getByRole('link', { name: 'Spec' });
  expect(spec).toHaveAttribute('href', `/api/assets/${pdf.id}/download`);
  expect(spec).toHaveAttribute('rel', expect.stringContaining('noopener'));
});
it('resolves only against the explicit preview project', async () => {
  open('![Arch](01_arch.svg)', { [projectA]: [doc], [projectB]: [svg] });
  expect(await screen.findByText('Referenced file unavailable: Arch')).toBeInTheDocument();
  expect(screen.queryByRole('img')).toBeNull();
  expect(fetcher.mock.calls.map(([u]) => String(u)).some((u) => u.includes(projectB))).toBe(false);
});
it('falls back for duplicates, missing files, unsafe paths and a denied listing', async () => {
  const dup = { ...svg, id: `${base}09` };
  open('![A](01_arch.svg) ![B](gone.svg) ![C](../01_arch.svg) [D](x/y.pdf)', {
    [projectA]: [svg, dup],
  });
  expect(await screen.findByText('Referenced file unavailable: A')).toBeInTheDocument();
  expect(screen.getByText('Referenced file unavailable: B')).toBeInTheDocument();
  expect(screen.getByText('Referenced file unavailable: C')).toBeInTheDocument();
  expect(screen.getByText('D').closest('a')).toBeNull();
  cleanup();
  queryClient.clear();
  open('![A](01_arch.svg)', { [projectA]: 403 });
  expect(await screen.findByText('Referenced file unavailable: A')).toBeInTheDocument();
});
it('replaces a failed or denied image download with a localized fallback', async () => {
  open('![Arch](01_arch.svg)', { [projectA]: [doc, svg] });
  fireEvent.error(await screen.findByRole('img', { name: 'Arch' }));
  expect(await screen.findByText('Referenced file unavailable: Arch')).toBeInTheDocument();
  expect(screen.queryByRole('img', { name: 'Arch' })).toBeNull();
});
it('never resolves against placeholder rows from the previous project during navigation', async () => {
  const view = open('![Arch](01_arch.svg)', { [projectA]: [doc, svg] });
  await screen.findByRole('img', { name: 'Arch' });
  let resolveListing!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    resolveListing = resolve;
  });
  fetcher.mockImplementationOnce(() => pending);
  view.rerender(
    <QueryClientProvider client={queryClient}>
      <AssetPreview asset={doc} projectId={projectB} close={() => {}} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(`/api/projects/${projectB}/assets`, expect.anything()),
  );
  expect(screen.queryByRole('img', { name: 'Arch' })).toBeNull();
  const other = { ...svg, id: `${base}08` };
  await act(async () => {
    resolveListing(new Response(JSON.stringify({ items: [link(other, projectB)] })));
  });
  expect(await screen.findByRole('img', { name: 'Arch' })).toHaveAttribute(
    'src',
    `/api/assets/${other.id}/download`,
  );
});
it('does not reuse cached project assets when a refetch is denied', async () => {
  open('![Arch](01_arch.svg)', { [projectA]: [doc, svg] });
  await screen.findByRole('img', { name: 'Arch' });
  fetcher.mockImplementationOnce(async () => new Response('{}', { status: 403 }));
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: ['project-assets', projectA] });
  });
  expect(await screen.findByText('Referenced file unavailable: Arch')).toBeInTheDocument();
  expect(screen.queryByRole('img', { name: 'Arch' })).toBeNull();
});
it('keeps external images and links and the safe Markdown policy', async () => {
  open(
    '![Ext](https://example.com/a.png) [ok](https://example.com) [bad](javascript:alert(1)) <b>raw</b> ![Net](//evil.test/a.png)',
    { [projectA]: [doc, svg] },
  );
  expect(await screen.findByRole('img', { name: 'Ext' })).toHaveAttribute(
    'src',
    'https://example.com/a.png',
  );
  expect(screen.getByRole('link', { name: 'ok' })).toHaveAttribute('href', 'https://example.com');
  expect(screen.getByText('bad').closest('a')?.getAttribute('href') ?? '').not.toMatch(
    /javascript:/,
  );
  await waitFor(() => expect(document.querySelector('b')).toBeNull());
});
it('follows the clicked row project, not the browser project, including child projects', async () => {
  open('![Arch](01_arch.svg)', { [projectA]: [svg], [projectB]: [doc] });
  cleanup();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AssetBrowser rows={[link(doc, projectB)]} projectId={projectA} canWrite={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open preview of handoff.md' }));
  expect(await screen.findByText('Referenced file unavailable: Arch')).toBeInTheDocument();
  const urls = fetcher.mock.calls.map(([u]) => String(u));
  expect(urls.some((u) => u.startsWith(`/api/projects/${projectB}/assets`))).toBe(true);
  expect(urls.some((u) => u.includes(projectA))).toBe(false);
});
