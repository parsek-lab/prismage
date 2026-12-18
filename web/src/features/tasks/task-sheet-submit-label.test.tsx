import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_UPLOAD_SETTINGS, type Task } from 'shared';
import i18n from '@/i18n';
import { queryClient } from '@/lib/api';
import { TaskSheet } from './task-sheet';
import { reply } from '@/test/http';

const projectId = '00000000-0000-4000-8000-000000000001';
const taskId = '00000000-0000-4000-8000-000000000002';
const person = {
  id: '00000000-0000-4000-8000-000000000003',
  name: 'Project member',
  email: 'member@example.com',
  avatarUrl: null,
};
const task: Task = {
  id: taskId,
  projectId,
  projectName: 'Task features',
  title: 'Release checklist',
  description: null,
  status: 'todo',
  assignee: null,
  dueDate: null,
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 1, ownIgnored: false },
  tags: [],
  parent: null,
  noteCount: 0,
  assetCount: 0,
  canWrite: true,
  teamOverride: false,
  teams: [],
  createdBy: person,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
const writes = () => fetcher.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');

function mount(draft: { projectId: string; title: string; assigneeId: string | null } | null) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/projects/${projectId}?tab=tasks&task=${taskId}`]}>
        <TaskSheet id={draft ? null : taskId} close={() => {}} draft={draft} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queryClient.setQueryData(['me'], { ...person, isAdmin: false, locale: 'en', theme: 'system' });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  for (const [key, value] of [
    ['scrollIntoView', vi.fn()],
    ['hasPointerCapture', () => false],
    ['setPointerCapture', vi.fn()],
    ['releasePointerCapture', vi.fn()],
  ] as const)
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value });
  fetcher = vi.fn(async (path, init) => {
    const url = String(path);
    const method = init?.method ?? 'GET';
    if (url === `/api/tasks/${taskId}`) return reply(task);
    if (url === `/api/projects/${projectId}`)
      return reply({
        id: projectId,
        name: 'Release project',
        description: null,
        status: 'active',
        cover: null,
        parent: null,
        todoCount: 0,
        childCount: 0,
        myLevel: 'write',
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      });
    if (url === '/api/settings/upload') return reply(DEFAULT_UPLOAD_SETTINGS);
    if (url === `/api/tasks/${taskId}/schedule`)
      return reply({
        effortMinutes: 0,
        criticalPathMinutes: 0,
        unestimated: 0,
        ignoredOwn: 0,
        effectiveDue: null,
        limitedBy: null,
        latestStart: null,
      });
    if (method === 'GET') return reply({ items: [] });
    return reply(null, 204);
  });
  vi.stubGlobal('fetch', fetcher);
});

afterEach(async () => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  for (const key of [
    'scrollIntoView',
    'hasPointerCapture',
    'setPointerCapture',
    'releasePointerCapture',
  ])
    Reflect.deleteProperty(HTMLElement.prototype, key);
  await i18n.changeLanguage('en');
});

it.each([
  ['en', 'Create task', 'Save changes', 'Title'],
  ['it', 'Crea attività', 'Salva modifiche', 'Titolo'],
] as const)(
  '%s create draft submits with %s',
  async (locale, createLabel, saveLabel, titleLabel) => {
    await i18n.changeLanguage(locale);
    mount({ projectId, title: 'Draft title', assigneeId: null });
    const sheet = within(await screen.findByRole('dialog'));
    expect(await sheet.findByLabelText(titleLabel)).toHaveValue('Draft title');
    expect(sheet.queryByRole('button', { name: saveLabel })).not.toBeInTheDocument();
    fireEvent.click(sheet.getByRole('button', { name: createLabel }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]![0]).toBe(`/api/projects/${projectId}/tasks`);
    expect(writes()[0]![1]?.method).toBe('POST');
    expect(JSON.parse(String(writes()[0]![1]?.body))).toMatchObject({ title: 'Draft title' });
  },
);

it.each([
  ['en', 'Save changes', 'Create task', 'Title'],
  ['it', 'Salva modifiche', 'Crea attività', 'Titolo'],
] as const)(
  '%s edit keeps %s and its update path',
  async (locale, saveLabel, createLabel, titleLabel) => {
    await i18n.changeLanguage(locale);
    mount(null);
    const sheet = within(await screen.findByRole('dialog'));
    const title = await sheet.findByLabelText(titleLabel);
    expect(sheet.getByRole('button', { name: saveLabel })).toBeDisabled();
    expect(sheet.queryByRole('button', { name: createLabel })).not.toBeInTheDocument();
    fireEvent.change(title, { target: { value: 'Renamed' } });
    fireEvent.click(sheet.getByRole('button', { name: saveLabel }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]![0]).toBe(`/api/tasks/${taskId}`);
    expect(writes()[0]![1]?.method).toBe('PATCH');
    expect(JSON.parse(String(writes()[0]![1]?.body))).toMatchObject({ title: 'Renamed' });
  },
);
