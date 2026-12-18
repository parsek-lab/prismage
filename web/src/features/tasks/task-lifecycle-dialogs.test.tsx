import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleAsset, Me, Task } from 'shared';
import '@/i18n';
import { TasksTab } from './tasks-tab';
import { uid } from '@/test/http';

vi.mock('./task-sheet', () => ({ TaskSheet: () => null }));

const member: Me = {
  id: uid(1),
  name: 'Member',
  email: 'member@example.com',
  avatarUrl: null,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
};
const person = { id: member.id, name: member.name, email: member.email, avatarUrl: null };
const projectId = uid(10);
const betaId = uid(11);
const gammaId = uid(12);
const taskId = uid(20);
const task: Task = {
  id: taskId,
  projectId,
  projectName: 'Alpha',
  title: 'Release checklist',
  description: null,
  tags: [],
  status: 'todo',
  teamOverride: false,
  teams: [],
  assignee: person,
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 0, ownIgnored: false },
  parent: null,
  noteCount: 0,
  assetCount: 1,
  canWrite: true,
  createdBy: person,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const fingerprint = (n: number) => `v1:${String(n).repeat(64).slice(0, 64)}`;
const FP1 = fingerprint(1);
const FP2 = fingerprint(2);
const HOSTILE = ['<img src=x onerror=alert(1)>', '‮gnp.exe', 'tab\tand\u0007bell'];
/** 260 full names: hostile ones first, then 255-character names that must never be cut. */
const inventory = (count = 260, prefix = 'a'): LifecycleAsset[] =>
  Array.from({ length: count }, (_, index) => ({
    id: uid(1000 + index),
    kind: index % 2 ? 'link' : 'file',
    name:
      index < HOSTILE.length
        ? HOSTILE[index]!
        : `${prefix}${String(index).padStart(4, '0')}`.padEnd(255, 'x'),
  }));

type Reply = { status: number; body?: unknown };
type Call = { method: string; path: string; body: unknown };
let calls: Call[];
let handlers: Map<string, () => Reply | Promise<Reply>>;
const on = (key: string, reply: () => Reply | Promise<Reply>) => handlers.set(key, reply);
/** A response held until the test releases it. */
function held() {
  let release!: (reply: Reply) => void;
  const promise = new Promise<Reply>((resolve) => (release = resolve));
  return { promise, release };
}
const writes = () => calls.filter((call) => call.method !== 'GET');
/** Active `pointerdown` listeners on the document; Radix adds one per open dismissable layer. */
const pointerDownListeners = new Set<EventListenerOrEventListenerObject>();
// Radix DismissableLayer's outside-press listener (other primitives add unrelated pointer ones).
const layerListeners = () =>
  [...pointerDownListeners].filter(
    (listener) => typeof listener === 'function' && listener.name === 'handlePointerDown',
  ).length;
const previews = (kind: string) => calls.filter((call) => call.path.includes(kind));

beforeEach(() => {
  calls = [];
  handlers = new Map();
  pointerDownListeners.clear();
  const { addEventListener, removeEventListener } = document;
  vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
    if (type === 'pointerdown' && listener) pointerDownListeners.add(listener);
    addEventListener.call(document, type, listener, options);
  });
  vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (type === 'pointerdown' && listener) pointerDownListeners.delete(listener);
    removeEventListener.call(document, type, listener, options);
  });
  for (const key of ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture'])
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      value: key === 'hasPointerCapture' ? () => false : vi.fn(),
    });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input), 'http://localhost');
      const method = init?.method ?? 'GET';
      const path = `${url.pathname}${url.search}`;
      calls.push({
        method,
        path,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
      });
      const json = (body: unknown, status = 200) =>
        new Response(status === 204 ? null : JSON.stringify(body), { status });
      const handler =
        handlers.get(`${method} ${path}`) ?? handlers.get(`${method} ${url.pathname}`);
      if (handler) {
        const reply = await handler();
        return json(reply.body, reply.status);
      }
      if (url.pathname === '/api/tasks/filter-options')
        return json({ projects: [], assignees: [person] });
      if (url.pathname === `/api/projects/${projectId}/tasks/assignees`)
        return json({ items: [person] });
      if (url.pathname === `/api/projects/${projectId}/tasks`) return json({ items: [task] });
      if (url.pathname === '/api/projects')
        return json({
          items: [
            { id: projectId, name: 'Alpha' },
            { id: betaId, name: 'Beta' },
            { id: gammaId, name: 'Gamma' },
          ].map((project) => ({
            ...project,
            description: null,
            status: 'active',
            cover: null,
            parent: null,
            todoCount: 0,
            createdAt: task.createdAt,
            updatedAt: task.createdAt,
          })),
        });
      if (method !== 'GET') throw new Error(`Unexpected test write: ${method} ${path}`);
      return json({ items: [] });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const key of [
    'scrollIntoView',
    'hasPointerCapture',
    'setPointerCapture',
    'releasePointerCapture',
  ])
    Reflect.deleteProperty(HTMLElement.prototype, key);
});

async function renderTab() {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  cache.setQueryData(['me'], member);
  render(
    <QueryClientProvider client={cache}>
      <MemoryRouter initialEntries={[`/projects/${projectId}`]}>
        <TasksTab projectId={projectId} canWrite />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: task.title });
  expect(layerListeners()).toBe(0);
}
async function openMenu() {
  fireEvent.keyDown(screen.getByRole('button', { name: `Actions for ${task.title}` }), {
    key: 'ArrowDown',
  });
}
async function openDelete() {
  await openMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  return screen.findByRole('alertdialog', { name: 'Delete this task?' });
}
const ERRORS = {
  FORBIDDEN: 'You do not have permission for this action.',
  CONFLICT: 'This change conflicts with an existing record.',
  ASSET_ASSOCIATION_CONFLICT: 'This file has another association. Resolve it before retrying.',
  ASSETS_CONFIRMATION_REQUIRED: 'This action affects files and needs a confirmation.',
  LIFECYCLE_STALE: 'The files changed meanwhile. Review them and try again; nothing was changed.',
} as const;
const errorText = (code: string) => ERRORS[code as keyof typeof ERRORS];
const overlay = () => document.querySelector<HTMLElement>('[data-slot="alert-dialog-overlay"]')!;
const escape = () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
/**
 * Radix registers the dialog's outside-press listener a macrotask after it mounts, then dismisses
 * synchronously on the outside click. Waiting for that registration makes every press count.
 */
const outsideReady = () => waitFor(() => expect(layerListeners()).toBe(1));
const pressOutside = async () => {
  await outsideReady();
  const target = document.querySelector('[data-slot="dialog-overlay"]')!;
  fireEvent.pointerDown(target);
  fireEvent.click(target);
};
const deletePreview = `GET /api/tasks/${taskId}/deletion-preview`;
const DELETE = `DELETE /api/tasks/${taskId}`;

describe('task deletion', () => {
  it('previews on open; without assets it confirms explicitly and sends no body', async () => {
    const preview = held();
    on(deletePreview, () => preview.promise);
    on(DELETE, () => ({ status: 204 }));
    await renderTab();
    const dialog = await openDelete();
    const action = within(dialog).getByRole('button', { name: 'Delete task' });
    expect(action).toBeDisabled();
    expect(dialog).toHaveTextContent("Checking the task's assets…");
    await act(async () => preview.release({ status: 200, body: { fingerprint: FP1, assets: [] } }));
    await waitFor(() => expect(action).toBeEnabled());
    expect(dialog).toHaveTextContent('It has no assets.');
    // The empty-inventory copy never claims that assets or stored files are deleted.
    expect(dialog).not.toHaveTextContent(/assets are deleted|stored file/i);
    expect(writes()).toEqual([]);
    fireEvent.click(action);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(writes()).toEqual([{ method: 'DELETE', path: `/api/tasks/${taskId}`, body: undefined }]);
    expect(previews('deletion-preview')).toHaveLength(1);
  });

  it.each([
    ['Delete associated assets', 'delete'],
    ['Leave them in the project', 'leave'],
  ])('lists every full name and %s sends the %s choice', async (label, choice) => {
    const assets = inventory();
    on(deletePreview, () => ({ status: 200, body: { fingerprint: FP1, assets } }));
    on(DELETE, () => ({ status: 204 }));
    await renderTab();
    const dialog = await openDelete();
    const list = await within(dialog).findByRole('list', { name: 'Assets of this task' });
    expect(list).toHaveClass('overflow-y-auto', 'max-h-40');
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(assets.map((asset) => asset.name));
    expect(items.map((item) => item.getAttribute('title'))).toEqual(
      assets.map((asset) => asset.name),
    );
    expect(dialog.querySelector('img')).toBeNull();
    expect(dialog).toHaveTextContent('Choose what happens to its 260 assets.');
    expect(
      within(dialog).getByRole('button', { name: 'Delete associated assets' }),
    ).toHaveAttribute('data-variant', 'destructive');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(writes()).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: label }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(writes()).toEqual([
      {
        method: 'DELETE',
        path: `/api/tasks/${taskId}`,
        body: { assets: choice, fingerprint: FP1 },
      },
    ]);
  });

  it.each(['cancel', 'escape', 'outside'] as const)(
    '%s closes without any mutation',
    async (how) => {
      on(deletePreview, () => ({ status: 200, body: { fingerprint: FP1, assets: inventory(3) } }));
      await renderTab();
      const dialog = await openDelete();
      await within(dialog).findByRole('button', { name: 'Leave them in the project' });
      if (how === 'cancel') fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      if (how === 'escape') escape();
      if (how === 'outside') fireEvent.click(overlay());
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(writes()).toEqual([]);
    },
  );

  it('sends one request while pending, locks dismissal, and releases the guard on an error', async () => {
    on(deletePreview, () => ({ status: 200, body: { fingerprint: FP1, assets: inventory(2) } }));
    const first = held();
    on(DELETE, () => first.promise);
    await renderTab();
    const dialog = await openDelete();
    const action = await within(dialog).findByRole('button', { name: 'Delete associated assets' });
    // Every attempt happens before React renders the pending state.
    fireEvent.click(action);
    fireEvent.click(action);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave them in the project' }));
    escape();
    fireEvent.click(overlay());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(action).toBeDisabled());
    expect(writes()).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    // Escape and the overlay click are handled synchronously: a dismissal would already show.
    escape();
    fireEvent.click(overlay());
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    expect(writes()).toHaveLength(1);
    await act(async () => first.release({ status: 409, body: { error: { code: 'CONFLICT' } } }));
    expect(await within(dialog).findByText(ERRORS.CONFLICT)).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    // No automatic resend; an explicit retry is a new, single request.
    expect(writes()).toHaveLength(1);
    on(DELETE, () => ({ status: 204 }));
    await waitFor(() => expect(action).toBeEnabled());
    fireEvent.click(action);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(writes()).toHaveLength(2);
  });

  it.each(['LIFECYCLE_STALE', 'ASSETS_CONFIRMATION_REQUIRED', 'ASSET_ASSOCIATION_CONFLICT'])(
    '%s stays open, blocks the old fingerprint and needs an explicit new check',
    async (code) => {
      let round = 1;
      on(deletePreview, () =>
        round === 1
          ? { status: 200, body: { fingerprint: FP1, assets: inventory(2, 'old') } }
          : { status: 200, body: { fingerprint: FP2, assets: inventory(4, 'new') } },
      );
      on(DELETE, () => ({ status: 409, body: { error: { code } } }));
      await renderTab();
      const dialog = await openDelete();
      fireEvent.click(
        await within(dialog).findByRole('button', { name: 'Delete associated assets' }),
      );
      expect(await within(dialog).findByText(errorText(code))).toBeInTheDocument();
      expect(dialog).toHaveTextContent("Nothing was deleted. Check the task's assets again");
      expect(within(dialog).queryByRole('list')).toBeNull();
      expect(within(dialog).getByRole('button', { name: 'Delete task' })).toBeDisabled();
      expect(
        within(dialog).queryByRole('button', { name: 'Leave them in the project' }),
      ).toBeNull();
      expect(writes()).toHaveLength(1);
      expect(previews('deletion-preview')).toHaveLength(1);
      round = 2;
      fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
      await waitFor(() => expect(within(dialog).queryByText(errorText(code))).toBeNull());
      const list = await within(dialog).findByRole('list', { name: 'Assets of this task' });
      expect(within(list).getAllByRole('listitem')).toHaveLength(4);
      on(DELETE, () => ({ status: 204 }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Leave them in the project' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(writes().map((call) => call.body)).toEqual([
        { assets: 'delete', fingerprint: FP1 },
        { assets: 'leave', fingerprint: FP2 },
      ]);
    },
  );

  it('keeps a forbidden confirmation open with the error and no resend', async () => {
    on(deletePreview, () => ({ status: 200, body: { fingerprint: FP1, assets: inventory(2) } }));
    on(DELETE, () => ({ status: 403, body: { error: { code: 'FORBIDDEN' } } }));
    await renderTab();
    const dialog = await openDelete();
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Leave them in the project' }),
    );
    expect(await within(dialog).findByText(ERRORS.FORBIDDEN)).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    expect(writes()).toHaveLength(1);
    // An explicit new check completes after any automatic resend would have been sent.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    await within(dialog).findByRole('list', { name: 'Assets of this task' });
    expect(within(dialog).queryByText(ERRORS.FORBIDDEN)).toBeNull();
    expect(previews('deletion-preview')).toHaveLength(2);
    expect(writes()).toHaveLength(1);
  });

  it('refuses a hidden inventory generically: no names, ids or counts, nothing to confirm', async () => {
    on(deletePreview, () => ({ status: 403, body: { error: { code: 'FORBIDDEN' } } }));
    await renderTab();
    const dialog = await openDelete();
    expect(await within(dialog).findByText(ERRORS.FORBIDDEN)).toBeInTheDocument();
    expect(within(dialog).queryByRole('list')).toBeNull();
    expect(dialog.textContent).not.toMatch(/\d/);
    expect(within(dialog).getByRole('button', { name: 'Delete task' })).toBeDisabled();
    expect(writes()).toEqual([]);
  });

  it('ignores a preview that answers after the dialog was closed and opened again', async () => {
    const late = held();
    let round = 0;
    on(deletePreview, () =>
      ++round === 1
        ? late.promise
        : { status: 200, body: { fingerprint: FP2, assets: inventory(1, 'fresh') } },
    );
    on(DELETE, () => ({ status: 204 }));
    await renderTab();
    let dialog = await openDelete();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    dialog = await openDelete();
    await within(dialog).findByRole('list');
    await act(async () =>
      late.release({ status: 200, body: { fingerprint: FP1, assets: inventory(5, 'late') } }),
    );
    expect(within(within(dialog).getByRole('list')).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete associated assets' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toEqual({ assets: 'delete', fingerprint: FP2 });
  });

  it('offers no lifecycle entry while a row update is pending', async () => {
    const patch = held();
    on(`PATCH /api/tasks/${taskId}`, () => patch.promise);
    await renderTab();
    fireEvent.keyDown(screen.getByRole('combobox', { name: `Status for ${task.title}` }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('option', { name: 'Doing' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    await openMenu();
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toHaveAttribute(
      'data-disabled',
    );
    expect(screen.getByRole('menuitem', { name: 'Move to…' })).toHaveAttribute('data-disabled');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await act(async () => patch.release({ status: 200, body: { ...task, status: 'doing' } }));
  });
});

const movePreview = (dest: string) =>
  `GET /api/tasks/${taskId}/move-preview?${new URLSearchParams({ projectId: dest })}`;
const MOVE = `POST /api/tasks/${taskId}/move`;
async function openMove() {
  await openMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to…' }));
  return screen.findByRole('dialog', { name: `Move ${task.title} to another project` });
}
async function choose(dialog: HTMLElement, name: string) {
  fireEvent.keyDown(within(dialog).getByRole('combobox', { name: 'Destination project' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('option', { name }));
}

describe('task move', () => {
  it('previews only after a destination is chosen; without assets it posts only projectId', async () => {
    on(movePreview(betaId), () => ({ status: 200, body: { fingerprint: FP1, assets: [] } }));
    on(MOVE, () => ({ status: 200, body: task }));
    await renderTab();
    const dialog = await openMove();
    expect(previews('move-preview')).toEqual([]);
    const move = within(dialog).getByRole('button', { name: 'Move' });
    expect(move).toBeDisabled();
    await choose(dialog, 'Beta');
    expect(await within(dialog).findByText('No assets move with it.')).toBeInTheDocument();
    expect(previews('move-preview')).toHaveLength(1);
    expect(writes()).toEqual([]);
    expect(screen.queryByRole('option', { name: 'Alpha' })).toBeNull();
    fireEvent.click(move);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(writes()).toEqual([
      { method: 'POST', path: `/api/tasks/${taskId}/move`, body: { projectId: betaId } },
    ]);
  });

  it('confirms every moving asset with the permission warning and sends the fingerprint', async () => {
    const assets = inventory();
    on(movePreview(betaId), () => ({ status: 200, body: { fingerprint: FP1, assets } }));
    on(MOVE, () => ({ status: 200, body: task }));
    await renderTab();
    const dialog = await openMove();
    await choose(dialog, 'Beta');
    expect(
      await within(dialog).findByText(
        'Move task and assets to Beta? Assets will inherit its permissions.',
      ),
    ).toBeInTheDocument();
    const list = within(dialog).getByRole('list', { name: 'Assets that move with the task' });
    expect(list).toHaveClass('overflow-y-auto');
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(assets.map((asset) => asset.name));
    expect(writes()).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(writes()).toEqual([
      {
        method: 'POST',
        path: `/api/tasks/${taskId}/move`,
        body: { projectId: betaId, fingerprint: FP1 },
      },
    ]);
  });

  it.each(['cancel', 'escape', 'outside'] as const)('%s closes without moving', async (how) => {
    on(movePreview(betaId), () => ({
      status: 200,
      body: { fingerprint: FP1, assets: inventory(2) },
    }));
    await renderTab();
    const dialog = await openMove();
    await choose(dialog, 'Beta');
    await within(dialog).findByRole('list');
    if (how === 'cancel') fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    if (how === 'escape') escape();
    if (how === 'outside') await pressOutside();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(writes()).toEqual([]);
  });

  it('a new destination discards the old preview at once and a late answer cannot restore it', async () => {
    const beta = held();
    on(movePreview(betaId), () => beta.promise);
    on(movePreview(gammaId), () => ({ status: 200, body: { fingerprint: FP2, assets: [] } }));
    on(MOVE, () => ({ status: 200, body: task }));
    await renderTab();
    const dialog = await openMove();
    await choose(dialog, 'Beta');
    await choose(dialog, 'Gamma');
    expect(await within(dialog).findByText('No assets move with it.')).toBeInTheDocument();
    await act(async () =>
      beta.release({ status: 200, body: { fingerprint: FP1, assets: inventory(3) } }),
    );
    expect(within(dialog).queryByRole('list')).toBeNull();
    expect(within(dialog).queryByText(/Move task and assets/)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toEqual({ projectId: gammaId });
  });

  it('clears the shown inventory synchronously when the destination changes', async () => {
    on(movePreview(betaId), () => ({
      status: 200,
      body: { fingerprint: FP1, assets: inventory(2) },
    }));
    const gamma = held();
    on(movePreview(gammaId), () => gamma.promise);
    await renderTab();
    const dialog = await openMove();
    await choose(dialog, 'Beta');
    await within(dialog).findByRole('list');
    await choose(dialog, 'Gamma');
    expect(within(dialog).queryByRole('list')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Move' })).toBeDisabled();
    expect(within(dialog).getByText('Checking which assets move with the task…')).toBeVisible();
    await act(async () => gamma.release({ status: 200, body: { fingerprint: FP2, assets: [] } }));
    expect(writes()).toEqual([]);
  });

  it('moves once while pending, locks dismissal, and a stale refusal needs a new check', async () => {
    let round = 1;
    on(movePreview(betaId), () =>
      round === 1
        ? { status: 200, body: { fingerprint: FP1, assets: inventory(2) } }
        : { status: 200, body: { fingerprint: FP2, assets: inventory(3) } },
    );
    const first = held();
    on(MOVE, () => first.promise);
    await renderTab();
    const dialog = await openMove();
    await choose(dialog, 'Beta');
    await within(dialog).findByRole('list');
    await outsideReady();
    const move = within(dialog).getByRole('button', { name: 'Move' });
    fireEvent.click(move);
    fireEvent.click(move);
    escape();
    const outside = document.querySelector('[data-slot="dialog-overlay"]')!;
    fireEvent.pointerDown(outside);
    fireEvent.click(outside);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(move).toBeDisabled());
    expect(writes()).toHaveLength(1);
    escape();
    await pressOutside();
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(writes()).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(within(dialog).getByRole('combobox', { name: 'Destination project' })).toBeDisabled();
    await act(async () =>
      first.release({ status: 409, body: { error: { code: 'LIFECYCLE_STALE' } } }),
    );
    expect(await within(dialog).findByText(ERRORS.LIFECYCLE_STALE)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(move).toBeDisabled();
    expect(within(dialog).queryByRole('list')).toBeNull();
    expect(writes()).toHaveLength(1);
    round = 2;
    on(MOVE, () => ({ status: 200, body: task }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    const list = await within(dialog).findByRole('list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    fireEvent.click(move);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(writes().map((call) => call.body)).toEqual([
      { projectId: betaId, fingerprint: FP1 },
      { projectId: betaId, fingerprint: FP2 },
    ]);
  });

  it('refuses a hidden inventory generically and cannot move', async () => {
    on(movePreview(betaId), () => ({ status: 403, body: { error: { code: 'FORBIDDEN' } } }));
    await renderTab();
    const dialog = await openMove();
    await choose(dialog, 'Beta');
    expect(await within(dialog).findByText(ERRORS.FORBIDDEN)).toBeInTheDocument();
    expect(within(dialog).queryByRole('list')).toBeNull();
    expect(within(dialog).queryByText(/Move task and assets/)).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Move' })).toBeDisabled();
    expect(writes()).toEqual([]);
  });
});
