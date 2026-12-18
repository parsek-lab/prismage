import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me, ProjectDetail } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { CreateProjectDialog } from './create-project-dialog';
import { reply } from '@/test/http';

const project: ProjectDetail = {
  id: '00000000-0000-4000-8000-000000000020',
  name: 'Prismage',
  description: null,
  status: 'active',
  cover: null,
  parent: null,
  todoCount: 0,
  childCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  myLevel: 'write',
};

const me: Me = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Creator',
  email: 'creator@example.com',
  avatarUrl: null,
  isAdmin: false,
  locale: 'en',
  theme: 'system',
};
const alpha = { id: '00000000-0000-4000-8000-000000000030', name: 'Alpha' };
const beta = { id: '00000000-0000-4000-8000-000000000031', name: 'Beta' };

beforeEach(() => {
  queryClient.setQueryData(['me'], me);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('creates a project from the dialog with a validated body, CSRF header and team access', async () => {
  const fetchMock = vi.fn<typeof fetch>(async (path, options) =>
    options?.method === 'POST'
      ? reply(project, 201)
      : path === '/api/teams?mine=true'
        ? reply({ items: [alpha] })
        : path === '/api/teams'
          ? reply({ items: [alpha, beta] })
          : Promise.reject(new Error(`Unexpected request: ${String(path)}`)),
  );
  vi.stubGlobal('fetch', fetchMock);

  render(
    <QueryClientProvider client={queryClient}>
      <CreateProjectDialog />
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByRole('button', { name: 'New project' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Prismage' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Project workspace' },
  });
  expect(screen.queryByText('Clients')).not.toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('Select at least one team.');
  expect(screen.getByRole('checkbox', { name: 'Alpha' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Beta' }));
  fireEvent.keyDown(await screen.findByRole('combobox', { name: 'Access for Beta' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('option', { name: 'Read only' }));
  fireEvent.submit(screen.getByLabelText('Name').closest('form')!);

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(true),
  );
  const call = fetchMock.mock.calls.find(([, options]) => options?.method === 'POST');
  expect(call?.[0]).toBe('/api/projects');
  expect(new Headers(call?.[1]?.headers).get('X-Requested-With')).toBe('prismage');
  expect(JSON.parse(call?.[1]?.body as string)).toEqual({
    name: 'Prismage',
    description: 'Project workspace',
    status: 'planned',
    teams: [
      { teamId: alpha.id, level: 'write' },
      { teamId: beta.id, level: 'read' },
    ],
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('does not submit an empty name', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => reply({ items: [alpha] }));
  vi.stubGlobal('fetch', fetchMock);

  render(
    <QueryClientProvider client={queryClient}>
      <CreateProjectDialog />
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByRole('button', { name: 'New project' }));
  fireEvent.submit(screen.getByLabelText('Name').closest('form')!);

  expect(await screen.findByText('Check the entered fields.')).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
});

it('replaces the create action with an explanation for a user with no team', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => reply({ items: [] })),
  );
  render(
    <QueryClientProvider client={queryClient}>
      <CreateProjectDialog />
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/You need a team to create projects/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'New project' })).not.toBeInTheDocument();
});
