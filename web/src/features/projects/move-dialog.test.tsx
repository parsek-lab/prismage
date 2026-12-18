import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { MoveDialog } from './move-dialog';
import { uid } from '@/test/http';

// The generic move of notes, properties and assets keeps its single-request behaviour: no
// lifecycle preview and no fingerprint, unlike the task-specific move.
const date = '2026-01-01T00:00:00.000Z';
const summary = (id: string, name: string) => ({
  id,
  name,
  description: null,
  status: 'active',
  cover: null,
  parent: null,
  todoCount: 0,
  createdAt: date,
  updatedAt: date,
});
let calls: { method: string; path: string; body: unknown }[];
let moveStatus: number;

beforeEach(() => {
  calls = [];
  moveStatus = 200;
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
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      calls.push({
        method,
        path,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (path === '/api/projects')
        return new Response(
          JSON.stringify({ items: [summary(uid(1), 'Source'), summary(uid(2), 'Target')] }),
        );
      if (method === 'POST')
        return new Response(
          JSON.stringify(moveStatus === 200 ? {} : { error: { code: 'CONFLICT' } }),
          { status: moveStatus },
        );
      throw new Error(`Unexpected test request: ${method} ${path}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const key of [
    'scrollIntoView',
    'hasPointerCapture',
    'setPointerCapture',
    'releasePointerCapture',
  ])
    Reflect.deleteProperty(HTMLElement.prototype, key);
});

function mount(path: string, confirmDuplicateKey = false) {
  const close = vi.fn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MoveDialog
        name="Item"
        path={path}
        projectId={uid(1)}
        close={close}
        confirmDuplicateKey={confirmDuplicateKey}
      />
    </QueryClientProvider>,
  );
  return close;
}
async function chooseTarget() {
  const dialog = screen.getByRole('dialog', { name: 'Move Item to another project' });
  fireEvent.keyDown(within(dialog).getByRole('combobox', { name: 'Destination project' }), {
    key: 'Enter',
  });
  expect(await screen.findByRole('listbox')).toHaveAttribute('data-align-trigger', 'false');
  fireEvent.click(await screen.findByRole('option', { name: 'Target' }));
  return dialog;
}

it.each([`/notes/${uid(5)}/move`, `/project-assets/${uid(6)}/move`])(
  '%s posts only the destination, with no preview',
  async (path) => {
    const close = mount(path);
    const dialog = await chooseTarget();
    expect(screen.queryByRole('option', { name: 'Source' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([
      { method: 'POST', path: `/api${path}`, body: { projectId: uid(2) } },
    ]);
    expect(calls.every((call) => call.method !== 'GET' || call.path === '/api/projects')).toBe(
      true,
    );
  },
);

it('a property move still asks before repeating a key', async () => {
  moveStatus = 409;
  mount(`/properties/${uid(7)}/move`, true);
  const dialog = await chooseTarget();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
  expect(
    await within(dialog).findByText(
      'This key already exists in that project. Moving it will repeat the key there.',
    ),
  ).toBeInTheDocument();
  moveStatus = 200;
  fireEvent.click(within(dialog).getByRole('button', { name: 'Move anyway' }));
  await waitFor(() => expect(calls.filter((call) => call.method === 'POST')).toHaveLength(2));
  expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([
    { projectId: uid(2) },
    { projectId: uid(2), allowDuplicateKey: true },
  ]);
  expect(calls.some((call) => call.path.includes('preview'))).toBe(false);
});
