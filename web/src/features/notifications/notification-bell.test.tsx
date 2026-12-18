import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { Notification } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { NotificationBell } from './notification-bell';

const id = '00000000-0000-4000-8000-000000000001';
const projectId = '00000000-0000-4000-8000-000000000002';
const notification: Notification = {
  id,
  type: 'task_status_changed',
  resourceType: 'task',
  resourceId: id,
  projectId,
  actor: { id, name: 'Writer', email: 'writer@example.com', avatarUrl: null },
  context: { projectName: 'Launch project', taskTitle: 'Current checklist', projectLevel: 'read' },
  payload: {
    taskId: id,
    projectId,
    title: 'Release checklist',
    oldStatus: 'todo',
    newStatus: 'doing',
  },
  readAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};
function Location() {
  return <output aria-label="Location">{useLocation().search}</output>;
}
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});
it('shows the title and translated status transition, opens task details and marks it read', async () => {
  const fetcher = vi.fn<typeof fetch>(
    async (_path, init) =>
      new Response(
        JSON.stringify(
          init?.method === 'POST' ? { unreadCount: 0 } : { items: [notification], unreadCount: 1 },
        ),
        { status: 200 },
      ),
  );
  vi.stubGlobal('fetch', fetcher);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <NotificationBell />
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.keyDown(await screen.findByRole('button', { name: '1 unread notification' }), {
    key: 'ArrowDown',
  });
  const item = await screen.findByRole('menuitem', {
    name: /Writer changed Current checklist from To do to Doing/,
  });
  expect(item).toHaveAttribute('href', `/projects/${projectId}?tab=tasks&task=${id}`);
  fireEvent.click(item);
  expect(screen.getByLabelText('Location')).toHaveTextContent(`?tab=tasks&task=${id}`);
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some(
        ([path, init]) => path === `/api/notifications/${id}/read` && init?.method === 'POST',
      ),
    ).toBe(true),
  );
});

it('omits the task from a note event without a task title', async () => {
  renderBell([
    {
      ...notification,
      type: 'task_note_added',
      resourceType: 'note',
      payload: null,
      context: { ...notification.context, taskTitle: null },
    },
  ]);
  fireEvent.keyDown(await screen.findByRole('button', { name: '1 unread notification' }), {
    key: 'ArrowDown',
  });
  expect(
    await screen.findByRole('menuitem', { name: /Writer added a note in Launch project/ }),
  ).toBeInTheDocument();
});

it('links a task mention to the task details', async () => {
  const mention: Notification = { ...notification, type: 'task_mentioned', payload: null };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ items: [mention], unreadCount: 1 }), { status: 200 }),
    ),
  );
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.keyDown(await screen.findByRole('button', { name: '1 unread notification' }), {
    key: 'ArrowDown',
  });
  const item = await screen.findByRole('menuitem', {
    name: /Writer mentioned you in Current checklist/,
  });
  expect(item).toHaveAttribute('href', `/projects/${projectId}?tab=tasks&task=${id}`);
});

function renderBell(items: Notification[], unreadCount = 1) {
  const fetcher = vi.fn<typeof fetch>(
    async (_path, init) =>
      new Response(
        JSON.stringify(init?.method === 'POST' ? { unreadCount: 0 } : { items, unreadCount }),
        { status: 200 },
      ),
  );
  vi.stubGlobal('fetch', fetcher);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <NotificationBell />
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return fetcher;
}

it.each([
  ['task_assigned', 'task', 'Writer assigned you Current checklist', `?tab=tasks&task=${id}`],
  ['note_mentioned', 'note', 'Writer mentioned you in a note in Launch project', '?tab=notes'],
  [
    'task_note_added',
    'note',
    'Writer added a note to Current checklist in Launch project',
    '?tab=notes',
  ],
  [
    'project_shared',
    'project',
    'Writer shared Launch project with you (current access: Read only)',
    '',
  ],
] as const)(
  'identifies and navigates %s without marking it read on menu open',
  async (type, resourceType, name, search) => {
    const fetcher = renderBell([{ ...notification, type, resourceType, payload: null }]);
    fireEvent.keyDown(await screen.findByRole('button', { name: '1 unread notification' }), {
      key: 'ArrowDown',
    });
    const item = await screen.findByRole('menuitem', {
      name: new RegExp(name.replace(/[()]/g, '\\$&')),
    });
    expect(item).toHaveAttribute('href', `/projects/${projectId}${search}`);
    if (type === 'task_note_added') expect(item).toHaveClass('border-l-cyan-500');
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
    fireEvent.keyDown(item, { key: 'Enter' });
    // jsdom does not synthesize native link activation from Enter.
    fireEvent.click(item);
    expect(screen.getByLabelText('Location').textContent).toBe(search);
    await waitFor(() =>
      expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1),
    );
  },
);

it('uses current write access and the actor email fallback; read links do not mark again', async () => {
  const fetcher = renderBell(
    [
      {
        ...notification,
        type: 'project_shared',
        resourceType: 'project',
        payload: null,
        actor: { ...notification.actor!, name: null },
        createdAt: new Date().toISOString(),
        readAt: new Date().toISOString(),
        context: { ...notification.context, taskTitle: null, projectLevel: 'write' },
      },
    ],
    0,
  );
  fireEvent.keyDown(await screen.findByRole('button', { name: '0 unread notifications' }), {
    key: 'ArrowDown',
  });
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: /writer@example.com shared Launch project with you .*Can edit/,
    }),
  );
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
});

it('keeps mark-all available and sends its recipient-scoped mutation', async () => {
  const fetcher = renderBell([notification]);
  fireEvent.keyDown(await screen.findByRole('button', { name: '1 unread notification' }), {
    key: 'ArrowDown',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark all as read' }));
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some(
        ([path, init]) => path === '/api/notifications/read-all' && init?.method === 'POST',
      ),
    ).toBe(true),
  );
});

it('keeps navigation usable when marking read fails and exposes the error on reopening', async () => {
  const fetcher = renderBell([notification]);
  const trigger = await screen.findByRole('button', { name: '1 unread notification' });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const item = await screen.findByRole('menuitem', { name: /Writer changed Current checklist/ });
  fetcher.mockImplementationOnce(
    async () =>
      new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }), { status: 500 }),
  );
  fireEvent.click(item);
  expect(screen.getByLabelText('Location')).toHaveTextContent(`?tab=tasks&task=${id}`);
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true),
  );
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(
    await screen.findByRole('menuitem', { name: /Writer changed Current checklist/ }),
  ).toHaveAttribute('href', `/projects/${projectId}?tab=tasks&task=${id}`);
});

it.each([0, 1, 9, 10, 99, 100, 1000])(
  'announces the exact count %i and caps only the decorative badge',
  async (count) => {
    renderBell([], count);
    const trigger = await screen.findByRole('button', {
      name: `${count} unread notification${count === 1 ? '' : 's'}`,
    });
    expect(trigger).toHaveClass('size-11');
    const badge = trigger.querySelector('span[aria-hidden="true"]');
    if (count === 0) expect(badge).toBeNull();
    else expect(badge).toHaveTextContent(count > 99 ? '99+' : String(count));
    expect(trigger.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  },
);

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

it('shows all unread plus at most 10 read notifications from the last 7 days', async () => {
  const mk = (n: number, createdAt: string, readAt: string | null): Notification => ({
    ...notification,
    id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
    type: 'project_shared',
    resourceType: 'project',
    payload: null,
    context: { ...notification.context, taskTitle: `Item ${n}` },
    createdAt,
    readAt,
  });
  const items = [
    mk(0, ago(20), null), // old but unread: kept
    ...Array.from({ length: 12 }, (_, i) => mk(i + 1, ago(1 + i / 100), ago(0))), // 12 recent read
    mk(13, ago(8), ago(0)), // read, too old
  ];
  renderBell(items, 1);
  fireEvent.keyDown(await screen.findByRole('button', { name: '1 unread notification' }), {
    key: 'ArrowDown',
  });
  const links = await screen.findAllByRole('menuitem', { name: /shared Launch project/ });
  expect(links).toHaveLength(11);
  expect(links[0]).toHaveClass('border-l-emerald-500');
});

it('colors the border by notification type', async () => {
  renderBell([{ ...notification, readAt: null }]);
  fireEvent.keyDown(await screen.findByRole('button', { name: '1 unread notification' }), {
    key: 'ArrowDown',
  });
  expect(await screen.findByRole('menuitem', { name: /Writer changed/ })).toHaveClass(
    'border-l-4',
    'border-l-violet-500',
  );
});
