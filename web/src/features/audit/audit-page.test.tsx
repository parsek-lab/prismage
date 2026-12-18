import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { AuditPage } from './audit-page';

const resourceId = '00000000-0000-4000-8000-000000000009';
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('lists events as stored and re-queries with the chosen date filter', async () => {
  const fetchMock = vi.fn<typeof fetch>(async (input) =>
    String(input).startsWith('/api/users')
      ? new Response(JSON.stringify({ items: [] }), { status: 200 })
      : new Response(
          JSON.stringify({
            items: [
              {
                id: '00000000-0000-4000-8000-000000000008',
                actorId: null,
                action: 'project.update',
                resourceType: 'project',
                resourceId,
                meta: { fields: ['name'] },
                createdAt: '2026-01-01T10:00:00.000Z',
              },
            ],
          }),
          { status: 200 },
        ),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={queryClient}>
      <AuditPage />
    </QueryClientProvider>,
  );
  expect(await screen.findByRole('cell', { name: 'project.update' })).toBeInTheDocument();
  expect(screen.getByText('System')).toBeInTheDocument();
  expect(screen.getByText(resourceId)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  expect(await screen.findByText(/"fields"/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-01T10:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('from='))).toBe(true),
  );
});
