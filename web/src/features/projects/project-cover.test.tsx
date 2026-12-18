import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProjectDetail } from 'shared';
import '@/i18n';
import { CoverPicker, CoverThumb } from './project-cover';
const project: ProjectDetail = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Project',
  description: null,
  status: 'active',
  cover: null,
  parent: null,
  todoCount: 0,
  childCount: 0,
  myLevel: 'write',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const revoked: string[] = [];
let created = 0;
beforeEach(() => {
  revoked.length = 0;
  created = 0;
  URL.createObjectURL = vi.fn(() => `blob:cover/${created++}`);
  URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('renders the cover and the placeholder on the same transparent padded frame', () => {
  const view = render(<CoverThumb cover={null} name="Project" className="w-24" />);
  const placeholder = screen.getByRole('img', { name: 'No cover' });
  expect(placeholder).toHaveClass('p-1');
  expect(placeholder).not.toHaveClass('bg-zinc-600');
  expect(placeholder).not.toHaveClass('dark:bg-muted');
  expect(placeholder).not.toHaveClass('bg-muted');
  expect(placeholder).toHaveClass(
    'flex',
    'aspect-video',
    'items-center',
    'justify-center',
    'rounded-md',
    'w-24',
  );
  expect(placeholder.querySelector('svg')).toHaveClass('text-muted-foreground');
  expect(placeholder.querySelector('svg')).not.toHaveClass('text-zinc-300');
  view.rerender(<CoverThumb cover={{ assetId: project.id }} name="Project" className="w-24" />);
  const image = screen.getByAltText('Project');
  expect(image).toHaveClass('p-1', 'object-contain');
  expect(image).not.toHaveClass('bg-zinc-600');
  expect(image).not.toHaveClass('dark:bg-muted');
  expect(image).not.toHaveClass('bg-muted');
  expect(image).toHaveClass('aspect-video', 'rounded-md', 'w-24');
  expect(image).toHaveAttribute('loading', 'lazy');
  expect(image).toHaveAttribute('src', `/api/assets/${project.id}/download`);
});
it('stages files without persisting or uploading them', async () => {
  const fetcher = vi.fn(
    async (url: string) =>
      new Response(
        JSON.stringify(
          url.includes('settings')
            ? { maxBytes: 1000, allowedTypes: ['image/png'] }
            : { items: [] },
        ),
        { headers: { 'Content-Type': 'application/json' } },
      ),
  );
  vi.stubGlobal('fetch', fetcher);
  const onFile = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CoverPicker
        project={project}
        value={null}
        file={null}
        onChange={vi.fn()}
        onFile={onFile}
        disabled={false}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/No eligible images/)).toBeInTheDocument();
  const file = new File(['image'], 'cover.png', { type: 'image/png' });
  fireEvent.change(screen.getByLabelText('Upload cover', { selector: 'input' }), {
    target: { files: [file] },
  });
  expect(onFile).toHaveBeenCalledWith(file);
  expect(fetcher.mock.calls).toHaveLength(2);
});

function pickerTree(file: File | null, value: string | null = null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      Response.json(
        url.includes('settings') ? { maxBytes: 1000, allowedTypes: ['image/png'] } : { items: [] },
      ),
    ),
  );
  return (
    <QueryClientProvider client={new QueryClient()}>
      <CoverPicker
        project={project}
        value={value}
        file={file}
        onChange={vi.fn()}
        onFile={vi.fn()}
        disabled={false}
      />
    </QueryClientProvider>
  );
}
const png = (name = 'cover.png', content = 'image') =>
  new File([content], name, { type: 'image/png' });

it('previews the selected local image, replaces same-name files and cleans up', async () => {
  const view = render(pickerTree(png()));
  const first = await screen.findByAltText('cover.png');
  expect(first).toHaveAttribute('src', 'blob:cover/0');
  expect(fetch).toHaveBeenCalledTimes(2); // assets + settings only: no upload writes
  view.rerender(pickerTree(png('cover.png', 'different')));
  await waitFor(() =>
    expect(screen.getByAltText('cover.png')).toHaveAttribute('src', 'blob:cover/1'),
  );
  expect(revoked).toEqual(['blob:cover/0']);
  view.rerender(pickerTree(null));
  await waitFor(() => expect(screen.queryByAltText('cover.png')).not.toBeInTheDocument());
  expect(screen.getByRole('img', { name: 'No cover' })).toBeInTheDocument();
  expect(revoked).toEqual(['blob:cover/0', 'blob:cover/1']);
});

it('revokes the preview on unmount and never previews unsupported or oversize files', async () => {
  const view = render(pickerTree(png()));
  await screen.findByAltText('cover.png');
  view.unmount();
  expect(revoked).toEqual(['blob:cover/0']);
  created = 0;
  const bad = render(pickerTree(new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' })));
  await screen.findByText(/Selected: x\.svg/);
  expect(screen.queryByAltText('x.svg')).not.toBeInTheDocument();
  bad.rerender(pickerTree(png('big.png', 'x'.repeat(2000))));
  expect(screen.queryByAltText('big.png')).not.toBeInTheDocument();
  expect(created).toBe(0);
});
