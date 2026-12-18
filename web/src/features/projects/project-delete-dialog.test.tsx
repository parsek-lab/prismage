/* eslint-disable i18next/no-literal-string -- Test-only navigation destination. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LifecycleAsset, Me, ProjectDetail } from 'shared';
import '@/i18n';
import { ADMIN_MODE_KEY } from '@/features/auth/admin-mode';
import { ProjectAdminActions } from './project-admin-actions';
import { uid } from '@/test/http';

const date = '2026-01-01T00:00:00.000Z';
const project: ProjectDetail = {
  id: uid(1),
  name: 'Source',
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
const writable = { ...project, id: uid(2), name: 'Writable' };
const readOnly = { ...project, id: uid(3), name: 'Read only', myLevel: 'read' as const };
const admin: Me = {
  id: uid(9),
  name: 'Admin',
  email: 'admin@example.com',
  avatarUrl: null,
  isAdmin: true,
  locale: 'en',
  theme: 'system',
};
const fingerprint = (n: number) => `v1:${String(n).repeat(64).slice(0, 64)}`;
const FP1 = fingerprint(1);
const FP2 = fingerprint(2);
const assets = (count: number, prefix: string, from = 0): LifecycleAsset[] =>
  Array.from({ length: count }, (_, index) => ({
    id: uid(1000 + from + index),
    kind: 'file',
    name: `${prefix} ${String(index).padStart(3, '0')}`.padEnd(255, 'z'),
  }));
const free = assets(3, 'Free');
const linked = assets(2, 'Linked', 100);
const ERRORS = {
  FORBIDDEN: 'You do not have permission for this action.',
  CONFLICT: 'This change conflicts with an existing record.',
  ASSET_ASSOCIATION_CONFLICT: 'This file has another association. Resolve it before retrying.',
  ASSETS_CONFIRMATION_REQUIRED: 'This action affects files and needs a confirmation.',
  LIFECYCLE_STALE: 'The files changed meanwhile. Review them and try again; nothing was changed.',
} as const;
const errorText = (code: string) => ERRORS[code as keyof typeof ERRORS];

type Reply = { status: number; body?: unknown };
let calls: { method: string; path: string; body: unknown }[];
let previewReply: () => Reply | Promise<Reply>;
let deleteReply: () => Reply | Promise<Reply>;
function held() {
  let release!: (reply: Reply) => void;
  const promise = new Promise<Reply>((resolve) => (release = resolve));
  return { promise, release };
}
const deletes = () => calls.filter((call) => call.method === 'DELETE');
const previews = () => calls.filter((call) => call.path.endsWith('/deletion-preview'));
const ready = (freeAssets = free, taskLinkedAssets = linked, fp = FP1): Reply => ({
  status: 200,
  body: { fingerprint: fp, freeAssets, taskLinkedAssets },
});

beforeEach(() => {
  calls = [];
  previewReply = () => ready();
  deleteReply = () => ({ status: 204 });
  for (const key of ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture'])
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      value: key === 'hasPointerCapture' ? () => false : vi.fn(),
    });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  localStorage.setItem(ADMIN_MODE_KEY, 'true');
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      calls.push({
        method,
        path,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
      });
      const json = (reply: Reply) =>
        new Response(reply.status === 204 ? null : JSON.stringify(reply.body), {
          status: reply.status,
        });
      if (path === `/api/projects/${project.id}/deletion-preview`)
        return json(await previewReply());
      if (method === 'DELETE' && path === `/api/projects/${project.id}`)
        return json(await deleteReply());
      if (path === '/api/projects')
        return json({
          status: 200,
          body: {
            items: [project, writable, readOnly].map((detail) => ({
              id: detail.id,
              name: detail.name,
              description: detail.description,
              status: detail.status,
              cover: detail.cover,
              parent: detail.parent,
              todoCount: detail.todoCount,
              createdAt: detail.createdAt,
              updatedAt: detail.updatedAt,
            })),
          },
        });
      if (path === `/api/projects/${writable.id}`) return json({ status: 200, body: writable });
      if (path === `/api/projects/${readOnly.id}`) return json({ status: 200, body: readOnly });
      throw new Error(`Unexpected test request: ${method} ${path}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  for (const key of [
    'scrollIntoView',
    'hasPointerCapture',
    'setPointerCapture',
    'releasePointerCapture',
  ])
    Reflect.deleteProperty(HTMLElement.prototype, key);
});

function mount() {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  cache.setQueryData(['me'], admin);
  cache.setQueryData(['project', project.id], project);
  render(
    <QueryClientProvider client={cache}>
      <MemoryRouter initialEntries={[`/projects/${project.id}`]}>
        <Routes>
          <Route path="/projects/:id" element={<ProjectAdminActions project={project} />} />
          <Route path="/projects" element={<p>Project list destination</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return cache;
}
async function open() {
  fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
  return screen.findByRole('alertdialog', { name: 'Delete Source?' });
}
const overlay = () => document.querySelector<HTMLElement>('[data-slot="alert-dialog-overlay"]')!;
const escape = () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
const group = (dialog: HTMLElement, name: RegExp) => within(dialog).getByRole('group', { name });
const checked = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole('checkbox')
    .filter((box) => box.getAttribute('aria-checked') === 'true')
    .map((box) => box.closest('label')!.textContent);
async function reassign(dialog: HTMLElement) {
  fireEvent.click(
    await within(dialog).findByRole('button', { name: 'Reassign assets to another project' }),
  );
  await within(dialog).findByRole('group', { name: /^Free assets/ });
}
async function chooseDestination(dialog: HTMLElement, name: string) {
  const select = within(dialog).getByRole('combobox', { name: 'Destination project' });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.keyDown(select, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('option', { name }));
}

it('lists both groups by full name and Delete the assets too sends the delete choice', async () => {
  const cache = mount();
  const dialog = await open();
  const action = await within(dialog).findByRole('button', { name: 'Delete the assets too' });
  expect(action).toHaveAttribute('data-variant', 'destructive');
  expect(dialog).toHaveTextContent('Choose what happens to its 5 assets.');
  const freeList = within(dialog).getByRole('list', { name: 'Free assets (3)' });
  const linkedList = within(dialog).getByRole('list', { name: 'Task-linked assets (2)' });
  expect(
    within(freeList)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(free.map((asset) => asset.name));
  expect(
    within(linkedList)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(linked.map((asset) => asset.name));
  expect(deletes()).toEqual([]);
  fireEvent.click(action);
  expect(await screen.findByText('Project list destination')).toBeInTheDocument();
  expect(cache.getQueryData(['project', project.id])).toBeUndefined();
  expect(deletes()).toEqual([
    {
      method: 'DELETE',
      path: `/api/projects/${project.id}`,
      body: { assets: 'delete', fingerprint: FP1 },
    },
  ]);
});

it('reassigns with free assets checked and task-linked unchecked by default', async () => {
  mount();
  const dialog = await open();
  await reassign(dialog);
  expect(checked(dialog)).toEqual(free.map((asset) => asset.name));
  expect(dialog).toHaveTextContent('Checked assets move to the destination project.');
  expect(dialog).toHaveTextContent('Unchecked assets are deleted with the project');
  expect(dialog).toHaveTextContent('Unchecked task-linked assets are deleted too.');
  expect(dialog).toHaveTextContent('Checked ones are removed from their tasks, then transferred.');
  expect(dialog).toHaveTextContent(
    "Transferred assets inherit the destination project's permissions; their own access settings are replaced.",
  );
  const summary = within(dialog).getByRole('status');
  expect(summary).toHaveTextContent('Choose a destination project.');
  expect(summary).toHaveTextContent('3 assets are transferred');
  expect(summary).toHaveTextContent('2 assets are deleted');
  const action = within(dialog).getByRole('button', { name: 'Reassign and delete project' });
  expect(action).toBeDisabled();
  // Only writable projects other than the source are offered.
  const select = within(dialog).getByRole('combobox', { name: 'Destination project' });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.keyDown(select, { key: 'Enter' });
  await waitFor(() =>
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Writable']),
  );
  fireEvent.click(screen.getByRole('option', { name: 'Writable' }));
  expect(summary).toHaveTextContent('Destination: Writable');
  expect(action).toBeEnabled();
  expect(deletes()).toEqual([]);
  // The source detail query is never observed by the dialog.
  expect(calls.some((call) => call.path === `/api/projects/${project.id}`)).toBe(false);
  fireEvent.click(action);
  await waitFor(() => expect(deletes()).toHaveLength(1));
  expect(deletes()[0]!.body).toEqual({
    assets: 'reassign',
    fingerprint: FP1,
    projectId: writable.id,
    transferAssetIds: free.map((asset) => asset.id),
  });
});

it('toggles each group independently and sends exactly the checked ids', async () => {
  mount();
  const dialog = await open();
  await reassign(dialog);
  const summary = within(dialog).getByRole('status');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Select all task-linked assets' }));
  expect(checked(dialog)).toEqual([...free, ...linked].map((asset) => asset.name));
  expect(summary).toHaveTextContent('5 assets are transferred');
  expect(summary).toHaveTextContent('0 assets are deleted');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Deselect all free assets' }));
  expect(checked(dialog)).toEqual(linked.map((asset) => asset.name));
  expect(summary).toHaveTextContent('2 assets are transferred');
  expect(summary).toHaveTextContent('3 assets are deleted');
  fireEvent.click(within(group(dialog, /^Free assets/)).getAllByRole('checkbox')[1]!);
  fireEvent.click(within(group(dialog, /^Task-linked assets/)).getAllByRole('checkbox')[0]!);
  expect(checked(dialog)).toEqual([free[1]!.name, linked[1]!.name]);
  expect(summary).toHaveTextContent('2 assets are transferred');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Deselect all task-linked assets' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Select all free assets' }));
  expect(checked(dialog)).toEqual(free.map((asset) => asset.name));
  fireEvent.click(within(group(dialog, /^Free assets/)).getAllByRole('checkbox')[2]!);
  expect(summary).toHaveTextContent('2 assets are transferred');
  await chooseDestination(dialog, 'Writable');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Reassign and delete project' }));
  await waitFor(() => expect(deletes()).toHaveLength(1));
  expect(deletes()[0]!.body).toEqual({
    assets: 'reassign',
    fingerprint: FP1,
    projectId: writable.id,
    transferAssetIds: [free[0]!.id, free[1]!.id],
  });
});

it('renders and scrolls 260 full names in each group, with a checkbox per asset', async () => {
  const many = assets(260, 'Many');
  const manyLinked = assets(255, 'Task', 500);
  previewReply = () => ready(many, manyLinked);
  mount();
  const dialog = await open();
  await reassign(dialog);
  const freeGroup = group(dialog, /^Free assets \(260\)/);
  expect(within(freeGroup).getByRole('list')).toHaveClass('overflow-y-auto', 'max-h-40');
  expect(within(freeGroup).getAllByRole('checkbox')).toHaveLength(260);
  expect(
    within(freeGroup)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(many.map((asset) => asset.name));
  expect(
    within(group(dialog, /^Task-linked assets \(255\)/)).getAllByRole('checkbox'),
  ).toHaveLength(255);
  expect(within(dialog).getByRole('status')).toHaveTextContent('260 assets are transferred');
  expect(within(dialog).getByRole('status')).toHaveTextContent('255 assets are deleted');
});

it.each(['cancel', 'escape', 'outside'] as const)('%s sends no mutation', async (how) => {
  mount();
  const dialog = await open();
  await reassign(dialog);
  if (how === 'cancel') fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  if (how === 'escape') escape();
  if (how === 'outside') fireEvent.click(overlay());
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
});

it('without assets confirms explicitly and sends a bodyless DELETE', async () => {
  previewReply = () => ready([], []);
  mount();
  const dialog = await open();
  await within(dialog).findByText(/It has no assets\./);
  expect(within(dialog).queryByRole('button', { name: /Reassign/ })).toBeNull();
  expect(deletes()).toEqual([]);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));
  await waitFor(() => expect(deletes()).toHaveLength(1));
  expect(deletes()[0]!.body).toBeUndefined();
});

it('sends one request while pending, locks dismissal and the controls, then allows a retry', async () => {
  const first = held();
  deleteReply = () => first.promise;
  mount();
  const dialog = await open();
  await reassign(dialog);
  await chooseDestination(dialog, 'Writable');
  const action = within(dialog).getByRole('button', { name: 'Reassign and delete project' });
  fireEvent.click(action);
  fireEvent.click(action);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  escape();
  fireEvent.click(overlay());
  await waitFor(() => expect(action).toBeDisabled());
  expect(deletes()).toHaveLength(1);
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Select all free assets' })).toBeDisabled();
  expect(
    within(dialog)
      .getAllByRole('checkbox')
      .every((box) => box.hasAttribute('disabled')),
  ).toBe(true);
  // Escape and the overlay click are handled synchronously: a dismissal would already show.
  escape();
  fireEvent.click(overlay());
  expect(screen.getByRole('alertdialog')).toBe(dialog);
  await act(async () => first.release({ status: 409, body: { error: { code: 'CONFLICT' } } }));
  expect(await within(dialog).findByText(ERRORS.CONFLICT)).toBeInTheDocument();
  expect(screen.getByRole('alertdialog')).toBe(dialog);
  expect(deletes()).toHaveLength(1);
  deleteReply = () => ({ status: 204 });
  await waitFor(() => expect(action).toBeEnabled());
  fireEvent.click(action);
  expect(await screen.findByText('Project list destination')).toBeInTheDocument();
  expect(deletes()).toHaveLength(2);
  expect(deletes().map((call) => call.body)).toEqual([
    {
      assets: 'reassign',
      fingerprint: FP1,
      projectId: writable.id,
      transferAssetIds: free.map((a) => a.id),
    },
    {
      assets: 'reassign',
      fingerprint: FP1,
      projectId: writable.id,
      transferAssetIds: free.map((a) => a.id),
    },
  ]);
});

it.each(['LIFECYCLE_STALE', 'ASSETS_CONFIRMATION_REQUIRED', 'ASSET_ASSOCIATION_CONFLICT'])(
  '%s stays open; Check again clears the selection and applies only the new defaults',
  async (code) => {
    deleteReply = () => ({ status: 409, body: { error: { code } } });
    mount();
    const dialog = await open();
    await reassign(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Select all task-linked assets' }));
    await chooseDestination(dialog, 'Writable');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reassign and delete project' }));
    expect(await within(dialog).findByText(errorText(code))).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Nothing was deleted. Check the project's assets again");
    expect(within(dialog).queryAllByRole('checkbox')).toEqual([]);
    expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeDisabled();
    expect(deletes()).toHaveLength(1);
    expect(previews()).toHaveLength(1);
    // The new inventory: one old free asset left, one new free asset, one new task-linked asset.
    const next = [free[0]!, ...assets(1, 'New free', 300)];
    const nextLinked = assets(1, 'New linked', 400);
    previewReply = () => ready(next, nextLinked, FP2);
    deleteReply = () => ({ status: 204 });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(within(dialog).queryByText(errorText(code))).toBeNull());
    await reassign(dialog);
    expect(checked(dialog)).toEqual(next.map((asset) => asset.name));
    await chooseDestination(dialog, 'Writable');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reassign and delete project' }));
    await waitFor(() => expect(deletes()).toHaveLength(2));
    // Exactly the refused request and the explicit retry with the new preview: no automatic resend.
    expect(deletes().map((call) => call.body)).toEqual([
      {
        assets: 'reassign',
        fingerprint: FP1,
        projectId: writable.id,
        transferAssetIds: [...free, ...linked].map((asset) => asset.id),
      },
      {
        assets: 'reassign',
        fingerprint: FP2,
        projectId: writable.id,
        transferAssetIds: next.map((asset) => asset.id),
      },
    ]);
    expect(previews()).toHaveLength(2);
  },
);

it.each([
  ['FORBIDDEN', 403],
  ['CONFLICT', 409],
] as const)('a %s preview reveals nothing and offers no confirmation', async (code, status) => {
  previewReply = () => ({ status, body: { error: { code } } });
  mount();
  const dialog = await open();
  expect(await within(dialog).findByText(errorText(code))).toBeInTheDocument();
  expect(within(dialog).queryByRole('list')).toBeNull();
  expect(dialog.textContent).not.toMatch(/\d/);
  expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeDisabled();
  expect(within(dialog).queryByRole('button', { name: /Reassign/ })).toBeNull();
  expect(deletes()).toEqual([]);
  // An explicit new check completes after any automatic request would have been sent.
  previewReply = () => ready();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
  await within(dialog).findByRole('list', { name: 'Free assets (3)' });
  expect(previews()).toHaveLength(2);
  expect(deletes()).toEqual([]);
});

it('ignores a preview that answers after the dialog was closed and opened again', async () => {
  const late = held();
  previewReply = () => late.promise;
  mount();
  let dialog = await open();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  previewReply = () => ready(assets(1, 'Fresh', 700), [], FP2);
  dialog = await open();
  await within(dialog).findByRole('list', { name: 'Free assets (1)' });
  await act(async () => late.release(ready(free, linked, FP1)));
  expect(within(dialog).getByRole('list', { name: 'Free assets (1)' })).toBeInTheDocument();
  expect(within(dialog).queryByRole('list', { name: /Task-linked/ })).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete the assets too' }));
  await waitFor(() => expect(deletes()).toHaveLength(1));
  expect(deletes()[0]!.body).toEqual({ assets: 'delete', fingerprint: FP2 });
});
