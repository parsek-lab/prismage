import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_UPLOAD_SETTINGS, type Task } from 'shared';
import '@/i18n';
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
let currentTask: Task;
let close: ReturnType<typeof vi.fn<() => void>>;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
const descriptionEditor = (sheet: HTMLElement) =>
  within(sheet).queryByLabelText('Description (Markdown)');
const editDescriptionButton = (sheet: HTMLElement) =>
  within(sheet).queryByRole('button', { name: 'Edit description' });
const hideDescriptionButton = (sheet: HTMLElement) =>
  within(sheet).queryByRole('button', { name: 'Hide description editor' });
const descriptionPreview = (sheet: HTMLElement) =>
  within(sheet).queryByRole('region', { name: 'Description preview' });

function mount(
  draft: { projectId: string; title: string; assigneeId: string | null } | null = null,
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/projects/${projectId}?tab=tasks&task=${taskId}`]}>
        <TaskSheet id={draft ? null : taskId} close={close} draft={draft} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const writes = () => fetcher.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');
const patches = () => writes().filter(([, init]) => init?.method === 'PATCH');
const patchBody = (index = 0) => JSON.parse(String(patches()[index]?.[1]?.body));

beforeEach(() => {
  currentTask = { ...task };
  close = vi.fn();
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
  fetcher = vi.fn(async (path, options) => {
    const url = String(path);
    const method = options?.method ?? 'GET';
    if (url === `/api/tasks/${taskId}`) {
      if (method === 'PATCH') {
        // The task schema is strict: keep the DTO shape instead of merging the raw input.
        const { assigneeId, ...input } = JSON.parse(String(options?.body));
        currentTask = {
          ...currentTask,
          ...input,
          assignee: assigneeId ? person : null,
          description: input.description ?? null,
          dueDate: input.dueDate ?? null,
        };
        return reply(currentTask);
      }
      return reply(currentTask);
    }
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
afterEach(() => {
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
});

it.each([null, '', '   \n\t '])(
  'opens an editable task with an empty description (%j) directly in its editor',
  async (description) => {
    currentTask = { ...task, description };
    mount();
    const sheet = await screen.findByRole('dialog');
    expect(await within(sheet).findByLabelText('Description (Markdown)')).toHaveValue(
      description ?? '',
    );
    expect(editDescriptionButton(sheet)).not.toBeInTheDocument();
    expect(hideDescriptionButton(sheet)).not.toBeInTheDocument();
    // The empty preview placeholder is not duplicated under the open editor.
    expect(descriptionPreview(sheet)).not.toBeInTheDocument();
    expect(writes()).toHaveLength(0);
  },
);

it('keeps typing in the textarea without an extra toggle and saves only on Save', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  const editor = await within(sheet).findByLabelText('Description (Markdown)');
  fireEvent.change(editor, { target: { value: 'H' } });
  fireEvent.change(within(sheet).getByLabelText('Description (Markdown)'), {
    target: { value: 'Hello **world**' },
  });
  const afterTyping = within(sheet).getByLabelText('Description (Markdown)');
  expect(afterTyping).toHaveValue('Hello **world**');
  expect(editDescriptionButton(sheet)).not.toBeInTheDocument();
  expect(hideDescriptionButton(sheet)).not.toBeInTheDocument();
  expect(within(sheet).getByText('world')).toHaveProperty('tagName', 'STRONG');
  expect(writes()).toHaveLength(0);
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(patchBody(0)).toMatchObject({ description: 'Hello **world**' });
  await waitFor(() => expect(close).toHaveBeenCalled());
});

it('saves a description typed into a task loaded with a whitespace description as written', async () => {
  currentTask = { ...task, description: '   ' };
  mount();
  const sheet = await screen.findByRole('dialog');
  fireEvent.change(await within(sheet).findByLabelText('Description (Markdown)'), {
    target: { value: '# Filled in' },
  });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(patchBody(0)).toMatchObject({ description: '# Filled in' });
});

it('keeps the preview and its toggle for a task that already has a description', async () => {
  currentTask = { ...task, description: '## Details' };
  mount();
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByRole('heading', { name: 'Details' })).toBeInTheDocument();
  expect(descriptionEditor(sheet)).not.toBeInTheDocument();
  const edit = within(sheet).getByRole('button', { name: 'Edit description' });
  expect(edit).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(edit);
  expect(within(sheet).getByLabelText('Description (Markdown)')).toHaveValue('## Details');
  fireEvent.click(within(sheet).getByRole('button', { name: 'Hide description editor' }));
  expect(descriptionEditor(sheet)).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('keeps an empty read-only task read-only instead of opening its editor', async () => {
  currentTask = { ...task, canWrite: false };
  mount();
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByText('No description yet.')).toBeInTheDocument();
  expect(descriptionEditor(sheet)).not.toBeInTheDocument();
  expect(editDescriptionButton(sheet)).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('keeps an empty archived task read-only and unrunnable as an edit', async () => {
  currentTask = { ...task, status: 'archived' };
  mount();
  const sheet = await screen.findByRole('dialog');
  expect(
    await within(sheet).findByText('This task is archived. Restore it to edit it.'),
  ).toBeInTheDocument();
  expect(descriptionEditor(sheet)).not.toBeInTheDocument();
  expect(editDescriptionButton(sheet)).not.toBeInTheDocument();
  expect(within(sheet).getByText('No description yet.')).toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('keeps the new-task draft editor open without a toggle', async () => {
  mount({ projectId, title: 'New task', assigneeId: null });
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByLabelText('Description (Markdown)')).toHaveValue('');
  expect(editDescriptionButton(sheet)).not.toBeInTheDocument();
  expect(hideDescriptionButton(sheet)).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});
