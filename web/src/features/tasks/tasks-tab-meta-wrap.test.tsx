import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me, Task } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { TasksTab } from './tasks-tab';

const me: Me = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Member',
  email: 'member@example.com',
  avatarUrl: null,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
};
const person = { id: me.id, name: me.name, email: me.email, avatarUrl: null };
const projectId = '00000000-0000-4000-8000-0000000000aa';
const title = 'A very long task title that shares its cell with the metadata group';

const task: Task = {
  id: '00000000-0000-4000-8000-0000000000c1',
  projectId,
  projectName: 'Alpha',
  title,
  description: null,
  tags: [],
  status: 'archived',
  teamOverride: true,
  teams: [],
  assignee: person,
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 1, ownIgnored: false },
  parent: null,
  noteCount: 12,
  assetCount: 4,
  canWrite: true,
  createdBy: person,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  queryClient.setQueryData(['me'], me);
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (init?.method && init.method !== 'GET') throw new Error(`Unexpected write: ${pathname}`);
      if (pathname === '/api/tasks/filter-options')
        return json({ projects: [], assignees: [person] });
      if (pathname.endsWith('/tasks/assignees')) return json({ items: [person] });
      if (pathname === `/api/projects/${projectId}/tasks`) return json({ items: [task] });
      if (pathname === '/api/suggestions/tags') return json({ items: [] });
      throw new Error(`Unexpected request: ${pathname}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('keeps every metadata item and lets the group wrap and shrink on phones', async () => {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/projects/${projectId}?statuses=archived`]}>
        <TasksTab projectId={projectId} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const open = await screen.findByRole('button', { name: title });
  const meta = open.nextElementSibling as HTMLElement;

  // Nothing hidden: archived label, both counters and the Restricted marker are all present.
  for (const text of ['read-only', '12 notes', '4 assets', 'Restricted'])
    expect(meta.textContent).toContain(text);
  // jsdom has no layout: assert the classes that cap the group and let it wrap.
  expect(meta.className).toContain('flex-wrap');
  expect(meta.className).toContain('max-sm:max-w-1/2');
  // The title stays the native open button.
  expect(open.tagName).toBe('BUTTON');
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
});
