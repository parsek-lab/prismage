import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { Notification } from 'shared';
import '@/i18n';
import { ApiClientError, queryClient } from '@/lib/api';
import { useNote } from '@/features/notes/use-notes';
import { SelectedContext } from './selected-context';

vi.mock('@/features/notes/use-notes', () => ({ useNote: vi.fn(), useNotes: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = { id: id(4), name: 'Writer', email: 'writer@example.com', avatarUrl: null };
const notification = (type: string) =>
  ({
    id: id(5),
    type,
    resourceType: 'note',
    resourceId: id(9),
    projectId: id(1),
    actor: person,
    context: { projectName: 'P', taskTitle: 'Snapshot title' },
    payload: null,
    readAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  }) as unknown as Notification;

const show = (state: object, type = 'task_note_added') => {
  vi.mocked(useNote).mockReturnValue({
    data: undefined,
    isPending: false,
    error: null,
    ...state,
  } as unknown as ReturnType<typeof useNote>);
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SelectedContext
          notification={notification(type)}
          task={{ data: undefined, isPending: false, error: null } as never}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

afterEach(() => {
  cleanup();
  queryClient.clear();
});

it('shows the exact note body of a note mention, with no task title or card', () => {
  show(
    { data: { body: 'Exact body', task: { id: id(2), title: 'Owner task' } } },
    'note_mentioned',
  );
  expect(screen.getByText('Exact body')).toBeInTheDocument();
  expect(screen.queryByText('Owner task')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { level: 4 })).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(useNote).toHaveBeenCalledWith(id(1), id(9));
});

it('shows the note body of a note added event, like a note mention', () => {
  show(
    { data: { body: 'Added body', task: { id: id(2), title: 'Owner task' } } },
    'task_note_added',
  );
  expect(screen.getByText('Added body')).toBeInTheDocument();
  expect(screen.queryByText('Owner task')).not.toBeInTheDocument();
  expect(useNote).toHaveBeenCalledWith(id(1), id(9));
});

it('shows nothing, not even an empty region, for a status change', () => {
  const { container } = show({ data: { body: 'Unrelated', task: null } }, 'task_status_changed');
  expect(container).toBeEmptyDOMElement();
});

it('shows only the loading line while the note is pending', () => {
  show({ isPending: true }, 'note_mentioned');
  expect(screen.getByRole('region', { name: 'Selected notification' })).toHaveTextContent(
    'Loading…',
  );
  expect(screen.queryByText('Snapshot title')).not.toBeInTheDocument();
});

it('shows no region for an empty note body', () => {
  const { container } = show({ data: { body: '', task: null } }, 'note_mentioned');
  expect(container).toBeEmptyDOMElement();
});

it('hides a stale cached body after a failed refetch', () => {
  show(
    {
      data: { body: 'Stale body', task: { id: id(2), title: 'Stale title' } },
      error: new ApiClientError('NOT_FOUND', 404),
    },
    'note_mentioned',
  );
  expect(screen.queryByText('Stale title')).not.toBeInTheDocument();
  expect(screen.queryByText('Stale body')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toBeInTheDocument();
});
