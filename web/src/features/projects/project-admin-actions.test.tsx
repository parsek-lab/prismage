/* eslint-disable i18next/no-literal-string -- Test-only navigation controls. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me, ProjectDetail } from 'shared';
import '@/i18n';
import { ProjectDetailPage } from './project-detail-page';
import { ProjectAdminActions } from './project-admin-actions';
import { ADMIN_MODE_KEY } from '@/features/auth/admin-mode';
import { uploadAsset } from '@/features/assets/upload-utils';
import { reply, uid } from '@/test/http';
vi.mock('@/features/assets/upload-utils', async (original) => ({
  ...(await original<typeof import('@/features/assets/upload-utils')>()),
  uploadAsset: vi.fn(),
}));
const date = '2026-01-01T00:00:00.000Z';
const project: ProjectDetail = {
  id: uid(1),
  name: 'Project',
  description: null,
  status: 'active',
  cover: null,
  parent: null,
  todoCount: 0,
  childCount: 0,
  myLevel: 'write',
  createdAt: date,
  updatedAt: date,
};
const me: Me = {
  id: uid(4),
  name: 'Manager',
  email: 'manager@example.com',
  avatarUrl: null,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
};
const people = [me, { ...me, id: uid(5), name: 'Reader', email: 'reader@example.com' }];
const managers = { id: uid(10), name: 'Managers' };
const readers = { id: uid(11), name: 'Readers' };
const current = [{ ...managers, level: 'write' }];
const asset = {
  id: uid(8),
  kind: 'file',
  name: 'Cover.png',
  url: null,
  contentType: 'image/png',
  sizeBytes: 100,
  status: 'ready',
  blobPathname: 'assets/cover',
  canDelete: true,
  createdAt: date,
  uploader: { id: me.id, name: me.name, email: me.email, avatarUrl: null },
};
const image = {
  id: uid(7),
  projectId: project.id,
  projectName: project.name,
  asset,
  createdBy: me.id,
  tags: [],
  canUnlink: true,
  canRemove: true,
  taskOwned: false,
  task: null,
  teamOverride: false,
  teams: [],
  createdAt: date,
};
// Deletion previews first (asset contract); an empty inventory keeps the bodyless DELETE.
const emptyPreview = {
  fingerprint: `v1:${'0'.repeat(64)}`,
  freeAssets: [],
  taskLinkedAssets: [],
};
function Location() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="location">
        {location.pathname}
        {location.search}
      </output>
      <button onClick={() => void navigate(-1)}>Back</button>
      <button onClick={() => void navigate(1)}>Forward</button>
    </>
  );
}
function mount({
  isAdmin = false,
  adminMode = false,
  level = 'write',
  failTeams = false,
  failPatch = false,
  failDelete = false,
  search = '',
  cover = false,
}: {
  isAdmin?: boolean;
  adminMode?: boolean;
  level?: 'read' | 'write';
  failTeams?: boolean;
  failPatch?: boolean;
  failDelete?: boolean;
  search?: string;
  cover?: boolean;
} = {}) {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  localStorage.setItem(ADMIN_MODE_KEY, String(adminMode));
  cache.setQueryData(['me'], { ...me, isAdmin });
  let data = {
    ...project,
    myLevel: level,
    cover: cover ? { linkId: image.id, assetId: asset.id } : null,
  };
  cache.setQueryData(['project', project.id], data);
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === 'DELETE')
      return failDelete ? reply({ error: { code: 'FORBIDDEN' } }, 403) : reply(null, 204);
    if (url === `/api/projects/${project.id}/deletion-preview`) return reply(emptyPreview);
    if (url === '/api/teams') return reply({ items: [managers, readers] });
    if (url === `/api/projects/${project.id}/teams`)
      return init?.method === 'PUT' && failTeams
        ? reply({ error: { code: 'FORBIDDEN' } }, 403)
        : reply({ items: current });
    if (url === `/api/projects/${project.id}`) {
      if (init?.method === 'PATCH') {
        if (failPatch) return reply({ error: { code: 'FORBIDDEN' } }, 403);
        const input = JSON.parse(init.body as string);
        data = {
          ...data,
          ...input,
          cover:
            input.coverLinkId === image.id
              ? { linkId: image.id, assetId: asset.id }
              : input.coverLinkId === null
                ? null
                : data.cover,
        };
        delete (data as Record<string, unknown>).coverLinkId;
      }
      return reply(data);
    }
    if (url === '/api/users')
      return reply({
        items: people.map(({ id, name, email, avatarUrl, isAdmin: admin }) =>
          isAdmin
            ? {
                ...me,
                id,
                name,
                email,
                avatarUrl,
                isAdmin: admin,
                googleSub: null,
                status: 'active',
                createdAt: date,
                updatedAt: date,
                lastLoginAt: date,
              }
            : { id, name, email, avatarUrl, isAdmin: admin },
        ),
      });
    if (url === '/api/settings/upload')
      return reply({ maxBytes: 1000, allowedTypes: ['image/png'] });
    if (url === `/api/projects/${project.id}/assets`) return reply({ items: [image] });
    return reply({ items: [] });
  });
  vi.stubGlobal('fetch', fetcher);
  render(
    <QueryClientProvider client={cache}>
      <MemoryRouter initialEntries={[`/projects/${project.id}${search}`]}>
        <Location />
        <Routes>
          <Route path="/projects/:id" element={<ProjectDetailPage />} />
          <Route path="/projects" element={<p>Project list destination</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { cache, fetcher };
}
async function edit() {
  fireEvent.click(await screen.findByRole('button', { name: 'Edit project Project' }));
  const dialog = screen.getByRole('dialog');
  await waitFor(() =>
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled(),
  );
  return dialog;
}
async function openDelete() {
  fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
  // The confirmation is enabled once the read-only preview has answered.
  await waitFor(() =>
    expect(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete project' }),
    ).toBeEnabled(),
  );
}
const revoked: string[] = [];
let created = 0;
beforeEach(() => {
  revoked.length = 0;
  created = 0;
  URL.createObjectURL = vi.fn(() => `blob:edit/${created++}`);
  URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});
it.each([
  [false, false, 'write', true, false],
  [false, true, 'write', true, false],
  [false, true, 'read', false, false],
  [true, false, 'write', true, false],
  [true, false, 'read', false, false],
  [true, true, 'write', true, true],
  [true, true, 'read', false, true],
] as const)(
  'admin=%s mode=%s level=%s: Edit=%s Delete=%s',
  async (isAdmin, adminMode, level, canEdit, canDelete) => {
    mount({ isAdmin, adminMode, level });
    expect(
      screen.getByText(`Your access: ${level === 'write' ? 'Can edit' : 'Read only'}`),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Project');
    expect(!!screen.queryByRole('button', { name: 'Edit project Project' })).toBe(canEdit);
    expect(screen.queryByRole('button', { name: 'Copy ID' })).not.toBeInTheDocument();
    expect(!!screen.queryByRole('button', { name: 'Delete project' })).toBe(canDelete);
    expect(screen.queryByText('Access', { selector: 'h2' })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'No cover' })).not.toBeInTheDocument();
    expect(!!screen.queryByRole('combobox', { name: 'Status' })).toBe(canEdit);
    expect(document.querySelectorAll('[data-status]')).toHaveLength(1);
    const heading = screen.getByRole('heading', { level: 1 });
    const leftArea = heading.parentElement!;
    const status = leftArea.querySelector('[data-status]')!;
    expect(status).toHaveAttribute('data-status', 'active');
    const controls = status.parentElement!;
    expect(controls).toHaveClass('flex', 'items-center', 'gap-2');
    const editButton = screen.queryByRole('button', { name: 'Edit project Project' });
    const deleteButton = screen.queryByRole('button', { name: 'Delete project' });
    expect(Array.from(controls.children)).toEqual(
      [editButton, deleteButton, status].filter(Boolean),
    );
    for (const button of [editButton, deleteButton].filter((button) => button !== null)) {
      expect(button).toHaveClass('max-sm:size-11');
      expect(leftArea).toContainElement(button);
    }
  },
);
it('keeps the ?edit=1 header deep link for writers', async () => {
  mount({ search: '?edit=1' });
  expect(await screen.findByRole('dialog', { name: 'Edit project' })).toBeInTheDocument();
  expect(screen.getByTestId('location')).toHaveTextContent('?edit=1');
});
it('orders tabs, defaults to Tasks, preserves URL parameters and supports history', async () => {
  mount({ search: '?assignee=all' });
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
    'Tasks',
    'Properties',
    'Assets',
    'Notes',
  ]);
  expect(screen.getByRole('tab', { name: 'Tasks' })).toHaveAttribute('aria-selected', 'true');
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Properties' }), {
    button: 0,
    ctrlKey: false,
  });
  expect(screen.getByTestId('location')).toHaveTextContent('?assignee=all&tab=properties');
  expect(screen.getByRole('tab', { name: 'Properties' })).toHaveClass(
    'data-[state=active]:border-section-properties',
  );
  expect(screen.getByRole('tabpanel')).toHaveClass('border-l-2', 'border-section-properties');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  await waitFor(() =>
    expect(screen.getByRole('tab', { name: 'Tasks' })).toHaveAttribute('aria-selected', 'true'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
  await waitFor(() =>
    expect(screen.getByRole('tab', { name: 'Properties' })).toHaveAttribute(
      'aria-selected',
      'true',
    ),
  );
});
it.each(['notes', 'assets', 'properties', 'tasks'])('opens ?tab=%s directly', (tab) => {
  mount({ search: `?tab=${tab}` });
  expect(
    screen.getAllByRole('tab').find((item) => item.getAttribute('aria-selected') === 'true'),
  ).toHaveTextContent(new RegExp(tab, 'i'));
});
it('falls back to Tasks for an unknown tab', () => {
  mount({ search: '?tab=invalid' });
  expect(screen.getByRole('tab', { name: 'Tasks' })).toHaveAttribute('aria-selected', 'true');
});
it('updates status only from the header', async () => {
  const { fetcher } = mount();
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Status' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('option', { name: 'Done' }));
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true),
  );
  expect(
    JSON.parse(fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')![1]!.body as string),
  ).toEqual({ status: 'done' });
});
it('stages all fields and access until Save changes, with no status in the modal', async () => {
  const { fetcher } = mount();
  const dialog = await edit();
  expect(within(dialog).queryByRole('combobox', { name: 'Status' })).not.toBeInTheDocument();
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Renamed' } });
  fireEvent.change(within(dialog).getByLabelText('Description'), {
    target: { value: 'Updated description' },
  });
  expect(within(dialog).queryByText('Clients')).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Readers' }));
  fireEvent.keyDown(within(dialog).getByRole('combobox', { name: 'Access for Readers' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('option', { name: 'Read only' }));
  fireEvent.keyDown(within(dialog).getByRole('combobox', { name: 'Set cover' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('option', { name: 'Cover.png' }));
  expect(fetcher.mock.calls.some(([, init]) => ['PATCH', 'PUT'].includes(init?.method ?? ''))).toBe(
    false,
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const writes = fetcher.mock.calls.filter(([, init]) =>
    ['PATCH', 'PUT'].includes(init?.method ?? ''),
  );
  expect(writes.map(([, init]) => init?.method)).toEqual(['PATCH', 'PUT']);
  expect(JSON.parse(writes[0]![1]!.body as string)).toEqual({
    name: 'Renamed',
    description: 'Updated description',
    coverLinkId: image.id,
  });
  expect(JSON.parse(writes[1]![1]!.body as string)).toEqual({
    teams: [
      { teamId: managers.id, level: 'write' },
      { teamId: readers.id, level: 'read' },
    ],
  });
});
it('saves teams without a redundant project PATCH and requires at least one', async () => {
  const { fetcher } = mount();
  const dialog = await edit();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Managers' }));
  expect(within(dialog).getByText('Select at least one team.')).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Readers' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  const request = fetcher.mock.calls.find(([, init]) => init?.method === 'PUT');
  expect(JSON.parse(request![1]!.body as string)).toEqual({
    teams: [{ teamId: readers.id, level: 'write' }],
  });
});

it('cancels drafts without requests and resets them when reopened', async () => {
  const { fetcher } = mount();
  const dialog = await edit();
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Discard' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  const reopened = await edit();
  expect(within(reopened).getByLabelText('Name')).toHaveValue('Project');
  expect(fetcher.mock.calls.some(([, init]) => ['PATCH', 'PUT'].includes(init?.method ?? ''))).toBe(
    false,
  );
});
it('reports a partial access failure and retries access without repeating saved fields', async () => {
  const { fetcher } = mount({ failTeams: true });
  const dialog = await edit();
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Saved name' } });
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Readers' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
  expect(
    await screen.findByText(/Project fields were saved, but access was not saved/),
  ).toBeInTheDocument();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
  await waitFor(() =>
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(2),
  );
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
});
it('does not save access when project fields fail', async () => {
  const { fetcher } = mount({ failPatch: true });
  const dialog = await edit();
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Rejected' } });
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Readers' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission');
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
});
it('removes an existing cover on Save changes only', async () => {
  const { fetcher } = mount({ cover: true });
  const dialog = await edit();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove cover' }));
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(
    JSON.parse(fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')![1]!.body as string)
      .coverLinkId,
  ).toBeNull();
});
it('uploads a staged cover only on save and reports it when PATCH fails', async () => {
  vi.mocked(uploadAsset).mockResolvedValue(image as Awaited<ReturnType<typeof uploadAsset>>);
  const { fetcher } = mount({ failPatch: true });
  const dialog = await edit();
  const file = new File(['image'], 'new.png', { type: 'image/png' });
  fireEvent.change(within(dialog).getByLabelText('Upload cover', { selector: 'input' }), {
    target: { files: [file] },
  });
  expect(uploadAsset).not.toHaveBeenCalled();
  expect(await within(dialog).findByAltText('new.png')).toHaveAttribute('src', 'blob:edit/0');
  expect(fetcher.mock.calls.some(([, init]) => init?.method && init.method !== 'GET')).toBe(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/The image was uploaded to Assets/)).toBeInTheDocument();
  expect(uploadAsset).toHaveBeenCalledWith(project.id, file, {
    maxBytes: 1000,
    allowedTypes: ['image/png'],
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
  await waitFor(() =>
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(2),
  );
  expect(uploadAsset).toHaveBeenCalledTimes(1);
});
it('confirms deletion, removes detail cache and navigates away', async () => {
  const { cache, fetcher } = mount({ isAdmin: true, adminMode: true });
  await openDelete();
  expect(screen.getByRole('alertdialog')).toHaveTextContent('This cannot be undone.');
  expect(screen.getByRole('alertdialog')).toHaveTextContent('It has no assets.');
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
  expect(await screen.findByText('Project list destination')).toBeInTheDocument();
  expect(cache.getQueryData(['project', project.id])).toBeUndefined();
  const deletes = fetcher.mock.calls.filter(([, init]) => init?.method === 'DELETE');
  expect(deletes).toHaveLength(1);
  expect(deletes[0]![1]!.body).toBeUndefined();
});
it('keeps deletion open with translated errors', async () => {
  mount({ isAdmin: true, adminMode: true, failDelete: true });
  await openDelete();
  fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission');
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
});

it.each([false, true])('defensively gates standalone actions for admin=%s', async (isAdmin) => {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  cache.setQueryData(['me'], { ...me, isAdmin });
  localStorage.setItem(ADMIN_MODE_KEY, 'true');
  const fetcher = vi.fn<typeof fetch>(async () => reply(emptyPreview));
  vi.stubGlobal('fetch', fetcher);
  render(
    <QueryClientProvider client={cache}>
      <MemoryRouter>
        <ProjectAdminActions project={project} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  if (!isAdmin) {
    expect(screen.queryByRole('button', { name: 'Delete project' })).not.toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
    return;
  }
  fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  const staleConfirm = screen.getByRole('button', { name: 'Delete project' });
  // The only request so far is the read-only preview started by opening, as an admin.
  await waitFor(() => expect(staleConfirm).toBeEnabled());
  expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])).toEqual([
    [`/api/projects/${project.id}/deletion-preview`, 'GET'],
  ]);
  const before = fetcher.mock.calls.length;
  act(() => {
    localStorage.setItem(ADMIN_MODE_KEY, 'false');
    window.dispatchEvent(new Event('storage'));
  });
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Delete project' })).not.toBeInTheDocument();
  // The stale confirmation is unmounted: React's root listener can never see its click.
  expect(staleConfirm.isConnected).toBe(false);
  fireEvent.click(staleConfirm);
  expect(fetcher).toHaveBeenCalledTimes(before);
  act(() => {
    localStorage.setItem(ADMIN_MODE_KEY, 'true');
    window.dispatchEvent(new Event('storage'));
  });
  expect(screen.getByRole('button', { name: 'Delete project' })).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  // A fresh preview round-trip completes after the stale click, still with no deletion.
  fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
  await waitFor(() =>
    expect(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete project' }),
    ).toBeEnabled(),
  );
  expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])).toEqual([
    [`/api/projects/${project.id}/deletion-preview`, 'GET'],
    [`/api/projects/${project.id}/deletion-preview`, 'GET'],
  ]);
});

it('previews a staged cover locally, replaces it, and drops it on remove, cancel and reopen', async () => {
  const { fetcher } = mount({ cover: true });
  const dialog = await edit();
  const input = () => within(dialog).getByLabelText('Upload cover', { selector: 'input' });
  fireEvent.change(input(), {
    target: { files: [new File(['a'], 'same.png', { type: 'image/png' })] },
  });
  expect(await within(dialog).findByAltText('same.png')).toHaveAttribute('src', 'blob:edit/0');
  fireEvent.change(input(), {
    target: { files: [new File(['b'], 'same.png', { type: 'image/png' })] },
  });
  await waitFor(() =>
    expect(within(dialog).getByAltText('same.png')).toHaveAttribute('src', 'blob:edit/1'),
  );
  expect(revoked).toEqual(['blob:edit/0']);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove cover' }));
  await waitFor(() => expect(within(dialog).queryByAltText('same.png')).not.toBeInTheDocument());
  expect(revoked).toEqual(['blob:edit/0', 'blob:edit/1']);
  fireEvent.change(input(), {
    target: { files: [new File(['c'], 'last.png', { type: 'image/png' })] },
  });
  await within(dialog).findByAltText('last.png');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(revoked).toContain('blob:edit/2'));
  const reopened = await edit();
  expect(within(reopened).queryByAltText('last.png')).not.toBeInTheDocument();
  expect(within(reopened).getByAltText('Project')).toHaveAttribute(
    'src',
    expect.stringContaining('/download'),
  );
  expect(uploadAsset).not.toHaveBeenCalled();
  expect(
    fetcher.mock.calls.some(([, init]) => ['PATCH', 'PUT', 'POST'].includes(init?.method ?? '')),
  ).toBe(false);
});
