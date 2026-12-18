import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { ProjectDetailPage } from '@/features/projects/project-detail-page';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFailed,
  onTestFinished,
  vi,
} from 'vitest';
import {
  DEFAULT_UPLOAD_SETTINGS,
  type Note,
  type ProjectAsset,
  type ProjectAssetV2,
  type Task,
  type TaskRef,
} from 'shared';
import '@/i18n';
vi.mock('@vercel/blob/client', () => ({ upload: vi.fn() }));
import { upload } from '@vercel/blob/client';
import { toast } from 'sonner';
import { queryClient } from '@/lib/api';
import { NewTaskBar } from './new-task-bar';
import { TasksTab } from './tasks-tab';
import { TaskSheet } from './task-sheet';
import { reply } from '@/test/http';

const projectId = '00000000-0000-4000-8000-000000000001';
const taskId = '00000000-0000-4000-8000-000000000002';
const memberId = '00000000-0000-4000-8000-000000000003';
const noteId = '00000000-0000-4000-8000-000000000004';
const linkId = '00000000-0000-4000-8000-000000000005';
const assetId = '00000000-0000-4000-8000-000000000006';
const person = {
  id: memberId,
  name: 'Project member',
  email: 'member@example.com',
  avatarUrl: null,
};
const task: Task = {
  id: taskId,
  projectId,
  projectName: 'Task features',
  title: 'Release checklist',
  description: '## Details',
  status: 'todo',
  assignee: person,
  dueDate: '2020-01-01',
  durationMinutes: null,
  effort: { minutes: 0, unestimated: 1, ownIgnored: false },
  tags: [],
  parent: null,
  noteCount: 1,
  assetCount: 1,
  canWrite: true,
  teamOverride: false,
  teams: [],
  createdBy: person,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const note: Note = {
  id: noteId,
  projectId,
  projectName: 'Website',
  taskId,
  task: { id: taskId, title: task.title },
  body: 'Task discussion',
  canWrite: true,
  teamOverride: false,
  teams: [],
  createdBy: person,
  createdAt: task.createdAt,
  updatedAt: task.updatedAt,
};
const link: ProjectAsset = {
  id: linkId,
  projectId,
  projectName: 'Website',
  createdBy: memberId,
  createdAt: task.createdAt,
  tags: [],
  canUnlink: true,
  canRemove: true,
  taskOwned: false,
  task: null,
  teamOverride: false,
  teams: [],
  asset: {
    id: assetId,
    kind: 'file',
    status: 'ready',
    name: 'Release PDF',
    blobPathname: `assets/${assetId}/report.pdf`,
    url: null,
    contentType: 'application/pdf',
    sizeBytes: 100,
    uploader: person,
    createdAt: task.createdAt,
    canDelete: true,
  },
};
let currentTask: Task;
let currentNote: Note;
let projectLevel: 'read' | 'write';
let attached: boolean;
let extraAssets: ProjectAsset[];
let taskNotes: Note[];
let attachedAsset: ProjectAssetV2;
let subscriberIds: string[];
let subtasks: Task[];
let schedule: Record<string, unknown>;
let parentOptions: TaskRef[];
/** Candidates the server returns for one project scope; other scopes return no rows. */
let parentOptionsByProject: Record<string, TaskRef[]>;
let patchFailures: { status: number; code: string; details?: Record<string, unknown> }[];
/** Teams of the edited task's project; the task ACL compares its draft against them. */
let projectTeams: { id: string; name: string; ownerName: string | null; level: 'read' | 'write' }[];
const secondPerson = {
  ...person,
  id: '00000000-0000-4000-8000-000000000008',
  name: 'Second member',
  email: 'second@example.com',
};
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
function Location() {
  const location = useLocation();
  return (
    <output aria-label="Location" data-path={location.pathname}>
      {location.search}
    </output>
  );
}
function mount(query = `?tab=tasks&task=${taskId}`, canWrite = true) {
  projectLevel = canWrite ? 'write' : 'read';
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/projects/${projectId}${query}`]}>
        <TasksTab projectId={projectId} canWrite={canWrite} />
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const openAssets = async (sheet: HTMLElement) => {
  fireEvent.mouseDown(await within(sheet).findByRole('tab', { name: /^Assets/ }), {
    button: 0,
    ctrlKey: false,
  });
  return within(sheet).findByRole('region', { name: 'Assets' });
};
const openTab = async (sheet: HTMLElement, name: RegExp) => {
  fireEvent.mouseDown(await within(sheet).findByRole('tab', { name }), {
    button: 0,
    ctrlKey: false,
  });
};
const tabNames = (sheet: HTMLElement) =>
  within(sheet)
    .getAllByRole('tab')
    .map((tab) => tab.textContent);
const writes = () => fetcher.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');
beforeEach(() => {
  currentTask = { ...task };
  currentNote = { ...note };
  taskNotes = [currentNote];
  projectLevel = 'write';
  attached = true;
  extraAssets = [];
  attachedAsset = link;
  subscriberIds = [person.id];
  subtasks = [];
  schedule = {
    effortMinutes: 0,
    criticalPathMinutes: 0,
    unestimated: 0,
    ignoredOwn: 0,
    effectiveDue: null,
    limitedBy: null,
    latestStart: null,
  };
  parentOptions = [];
  parentOptionsByProject = {};
  patchFailures = [];
  projectTeams = [];
  queryClient.setQueryData(['me'], { ...person, isAdmin: false, locale: 'en', theme: 'system' });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', {
    configurable: true,
    value: vi.fn(),
  });
  vi.mocked(upload).mockResolvedValue({
    pathname: link.asset.blobPathname!,
    url: 'https://blob.invalid/file',
    downloadUrl: 'https://blob.invalid/file',
    contentType: 'application/pdf',
    contentDisposition: 'inline',
    etag: 'test',
  });
  fetcher = vi.fn(async (path, options) => {
    const method = options?.method ?? 'GET';
    if (path === `/api/projects/${projectId}` || path === `/api/projects/${currentTask.projectId}`)
      return reply({
        id: String(path).split('/').at(-1),
        name: 'Release project',
        description: null,
        status: 'active',
        cover: null,
        parent: null,
        todoCount: 0,
        childCount: 0,
        myLevel: projectLevel,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      });
    if (String(path).startsWith('/api/tasks/filter-options'))
      return reply({
        projects: [{ id: projectId, name: 'Release project' }],
        assignees: [person, secondPerson],
      });
    if (String(path).startsWith('/api/suggestions/tags')) return reply({ items: [] });
    if (path === `/api/projects/${projectId}/teams`) return reply({ items: projectTeams });
    if (path === `/api/projects/${projectId}/members`)
      return reply({
        items: [
          {
            userId: person.id,
            name: person.name,
            email: person.email,
            isAdmin: false,
            level: 'write',
          },
        ],
      });
    if (
      path === `/api/projects/${projectId}/tasks/assignees` ||
      path === `/api/projects/${currentTask.projectId}/tasks/assignees`
    )
      return reply({ items: [person, secondPerson] });
    if (
      path === `/api/projects/${projectId}/tasks` ||
      String(path).startsWith(`/api/projects/${projectId}/tasks?`)
    ) {
      const search = new URL(String(path), 'http://test').searchParams;
      const attributable =
        search.get('assignee') !== 'me' || currentTask.assignee?.id === person.id;
      const doneVisible = (search.get('statuses') ?? 'todo,doing,blocked')
        .split(',')
        .includes(currentTask.status);
      return reply({ items: attributable && doneVisible ? [currentTask] : [] });
    }
    if (path === `/api/tasks/${taskId}/subscribers`)
      return reply({
        items: [person, secondPerson]
          .filter((user) => subscriberIds.includes(user.id))
          .map((user) => ({
            userId: user.id,
            name: user.name,
            email: user.email,
            avatarUrl: user.avatarUrl,
          })),
      });
    if (String(path).startsWith(`/api/tasks/${taskId}/subscribers/`)) {
      const id = String(path).split('/').at(-1)!;
      subscriberIds =
        method === 'PUT'
          ? [...new Set([...subscriberIds, id])]
          : subscriberIds.filter((userId) => userId !== id);
      return reply(null, 204);
    }
    if (path === `/api/tasks/${taskId}/subtasks`) return reply({ items: subtasks });
    if (path === `/api/tasks/${taskId}/schedule`) return reply(schedule);
    if (String(path).startsWith('/api/tasks/parent-options')) {
      const scope = new URL(String(path), 'http://test').searchParams.get('projectId');
      return reply({ items: scope ? (parentOptionsByProject[scope] ?? []) : parentOptions });
    }
    if (path === `/api/tasks/${taskId}`) {
      if (method === 'PATCH') {
        const failure = patchFailures.shift();
        if (failure)
          return reply({ error: { code: failure.code, ...failure.details } }, failure.status);
        const {
          parentId,
          completeSubtasks,
          archiveSubtasks,
          assigneeAccess,
          accessPrecondition,
          ...input
        } = JSON.parse(String(options?.body));
        void [completeSubtasks, archiveSubtasks, assigneeAccess, accessPrecondition];
        currentTask = { ...currentTask, ...input, updatedAt: '2026-01-02T00:00:00.000Z' };
        if (parentId !== undefined)
          currentTask.parent =
            [...parentOptions, ...Object.values(parentOptionsByProject).flat()].find(
              (option) => option.id === parentId,
            ) ?? null;
        delete (currentTask as unknown as Record<string, unknown>).assigneeId;
      }
      return reply(currentTask);
    }
    const relatedParent = [
      currentTask.parent,
      ...parentOptions,
      ...Object.values(parentOptionsByProject).flat(),
    ].find((entry) => entry && path === `/api/tasks/${entry.id}`);
    if (relatedParent && method === 'GET')
      return reply({ ...task, ...relatedParent, status: 'doing', parent: null });
    if (path === `/api/tasks/${taskId}/notes`) return reply({ items: taskNotes });
    if (path === `/api/projects/${projectId}/notes` && method === 'POST') {
      taskNotes = [...taskNotes, note];
      currentTask = { ...currentTask, noteCount: currentTask.noteCount + 1 };
      return reply(note, 201);
    }
    if (path === `/api/notes/${noteId}` && method === 'DELETE') {
      taskNotes = taskNotes.filter((item) => item.id !== noteId);
      currentTask = { ...currentTask, noteCount: Math.max(0, currentTask.noteCount - 1) };
      return reply(null, 204);
    }
    if (path === '/api/settings/upload') return reply(DEFAULT_UPLOAD_SETTINGS);
    if (path === `/api/projects/${projectId}/assets/pathname`)
      return reply({ pathname: link.asset.blobPathname });
    if (path === `/api/assets/${assetId}/complete`) return reply(link);
    if (path === `/api/projects/${projectId}/assets` && method === 'POST') {
      extraAssets = [...extraAssets, link];
      currentTask = { ...currentTask, assetCount: currentTask.assetCount + 1 };
      return reply(link, 201);
    }
    if (path === `/api/tasks/${taskId}/assets`)
      return reply({ items: attached ? [attachedAsset, ...extraAssets] : [] });
    if (path === `/api/project-assets/${linkId}` && method === 'DELETE') {
      attached = false;
      currentTask = { ...currentTask, assetCount: Math.max(0, currentTask.assetCount - 1) };
      return reply(null, 204);
    }
    throw new Error(`Unexpected request ${String(path)}`);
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

it('opens a deep-linked Sheet with editing, task notes, asset download and project-member assignees', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByLabelText('Title')).toHaveValue(task.title);
  // Task notes live in their own tab now.
  await openTab(sheet, /^Notes/);
  expect(await within(sheet).findByText('Task discussion')).toBeInTheDocument();
  expect(within(sheet).getByRole('link', { name: `Task: ${task.title}` })).toHaveAttribute(
    'href',
    `/projects/${projectId}?tab=tasks&task=${taskId}`,
  );
  await openTab(sheet, /^Main/);
  fireEvent.click(within(sheet).getByLabelText('Assignee'));
  expect(await screen.findByRole('option', { name: 'Project member' })).toBeInTheDocument();
  expect(screen.getAllByRole('option')).toHaveLength(3);
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  const assets = await openAssets(sheet);
  expect(await within(assets).findByText('Release PDF')).toBeInTheDocument();
  // Revision 7 moved the download from the row into the details dialog.
  fireEvent.click(within(assets).getByRole('button', { name: 'Release PDF' }));
  const details = await screen.findByRole('dialog', { name: 'Release PDF' });
  expect(within(details).getByRole('link', { name: 'Open / download' })).toHaveAttribute(
    'href',
    `/api/assets/${assetId}/download`,
  );
  expect(fetcher.mock.calls.some(([path]) => path === '/api/users')).toBe(false);
});
it.each([
  ['1.5 KB', { sizeBytes: 1536 }],
  ['100 MB', { sizeBytes: 104857600 }],
  ['0 B', { sizeBytes: 0 }],
])('shows %s for a task asset size', async (expected, overrides) => {
  attachedAsset = { ...link, asset: { ...link.asset, ...overrides } };
  mount();
  const sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  expect(await within(assets).findByText(expected)).toBeInTheDocument();
});

it.each([
  ['an unsized file', { sizeBytes: null }],
  [
    'a link with a stored size',
    { kind: 'link' as const, url: 'https://example.com/docs', sizeBytes: 4096, blobPathname: null },
  ],
])('leaves the Size cell empty for %s, never fabricating a size', async (_name, overrides) => {
  attachedAsset = { ...link, asset: { ...link.asset, ...overrides } };
  mount();
  const sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  const row = (await within(assets).findAllByRole('row')).at(-1)!;
  const cells = within(row).getAllByRole('cell');
  expect(cells.at(-1)).toBeEmptyDOMElement();
  expect(within(assets).queryByText('Not applicable')).not.toBeInTheDocument();
});

describe('note links on the project page', () => {
  const location = () => screen.getByLabelText('Location');

  it('restores the task modal, its Notes tab and the marked note, and closing clears them', async () => {
    mount(`?task=${taskId}&note=${noteId}&filter=keep`);
    const sheet = await screen.findByRole('dialog');
    expect(await within(sheet).findByRole('tab', { name: /^Notes/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const row = (await within(sheet).findByText('Task discussion')).closest('[role="listitem"]');
    expect(row).toHaveAttribute('data-highlighted', 'true');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(location()).toHaveTextContent('filter=keep');
    expect(location()).not.toHaveTextContent('task=');
    expect(location()).not.toHaveTextContent('note=');
  });

  it('opens on the main tab and marks nothing for a malformed or foreign note id', async () => {
    mount(`?task=${taskId}&note=junk`);
    const sheet = await screen.findByRole('dialog');
    expect(await within(sheet).findByRole('tab', { name: /^Main/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('copies an absolute link that reopens the task note, marked', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mount();
    const sheet = await screen.findByRole('dialog');
    fireEvent.mouseDown(await within(sheet).findByRole('tab', { name: /^Notes/ }), {
      button: 0,
      ctrlKey: false,
    });
    // The note's own menu, not the sheet header's task menu.
    const panel = await within(sheet).findByRole('tabpanel');
    fireEvent.pointerDown(await within(panel).findByRole('button', { name: /^Actions for/ }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy link' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/projects/${projectId}?task=${taskId}&note=${noteId}`,
      ),
    );
  });
});

it('opens from a row, shows counts and Overdue, and closing removes only the task query parameter', async () => {
  mount('?tab=tasks&filter=keep');
  expect(await screen.findByText('1 note')).toBeInTheDocument();
  expect(screen.getByText('1 asset')).toBeInTheDocument();
  expect(screen.getByText('Overdue')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: task.title }));
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByLabelText('Title')).toHaveValue(task.title);
  fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByLabelText('Location')).toHaveTextContent('?tab=tasks&filter=keep');
});
it('changes status from the Sheet and from the coloured row selector', async () => {
  mount('?tab=tasks');
  const rowSelector = await screen.findByRole('combobox', { name: `Status for ${task.title}` });
  expect(rowSelector).toHaveTextContent('To do');
  fireEvent.click(rowSelector);
  fireEvent.click(await screen.findByRole('option', { name: 'Doing' }));
  await waitFor(() =>
    expect(fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')).toBeDefined(),
  );
  expect(
    JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')?.[1]?.body)),
  ).toMatchObject({ status: 'doing' });
  fireEvent.click(screen.getByRole('button', { name: task.title }));
  const sheet = await screen.findByRole('dialog');
  fireEvent.click(await within(sheet).findByLabelText('Status'));
  // The row selector already stored "doing": reverting it from the Sheet is a real edit.
  fireEvent.click(await screen.findByRole('option', { name: 'To do' }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const sheetCall = fetcher.mock.calls.filter(([, init]) => init?.method === 'PATCH')[1];
  expect(JSON.parse(String(sheetCall?.[1]?.body))).toMatchObject({ status: 'todo' });
});

it('sets a task to Blocked from the Sheet and shows the translated, purple row status', async () => {
  mount('?tab=tasks');
  fireEvent.click(await screen.findByRole('button', { name: task.title }));
  const sheet = await screen.findByRole('dialog');
  fireEvent.click(await within(sheet).findByLabelText('Status'));
  fireEvent.click(await screen.findByRole('option', { name: 'Blocked' }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const call = fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH');
  expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ status: 'blocked' });
  // The row control follows the stored value and its own blocked token, with the visible name.
  const rowSelector = await screen.findByRole('combobox', { name: `Status for ${task.title}` });
  await waitFor(() => expect(rowSelector).toHaveTextContent('Blocked'));
  expect(rowSelector).toHaveClass('bg-task-status-blocked-bg', 'text-task-status-blocked');
});

it('saves title, Markdown description, status, assignee and due date', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  const title = await within(sheet).findByLabelText('Title');
  fireEvent.change(title, { target: { value: 'Edited checklist' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Edit description' }));
  fireEvent.change(within(sheet).getByLabelText('Description (Markdown)'), {
    target: { value: '**Ready**' },
  });
  expect(within(sheet).getByText('Ready')).toHaveProperty('tagName', 'STRONG');
  fireEvent.change(within(sheet).getByLabelText('Due date'), { target: { value: '2026-12-01' } });
  fireEvent.click(within(sheet).getByLabelText('Status'));
  fireEvent.click(await screen.findByRole('option', { name: 'Doing' }));
  fireEvent.click(within(sheet).getByLabelText('Assignee'));
  fireEvent.click(await screen.findByRole('option', { name: 'Unassigned' }));
  const tag = within(sheet).getByLabelText('Tags');
  fireEvent.change(tag, { target: { value: 'Urgent' } });
  fireEvent.keyDown(tag, { key: 'Enter' });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const call = fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH');
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({
    title: 'Edited checklist',
    description: '**Ready**',
    status: 'doing',
    assigneeId: null,
    dueDate: '2026-12-01',
    tags: ['urgent'],
  });
});
it('keeps Save changes disabled while an existing task has no unsaved edit', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  const title = await within(sheet).findByLabelText('Title');
  expect(within(sheet).getByRole('button', { name: 'Save changes' })).toBeDisabled();
  // A blank title stays invalid, and a direct submit (Enter or programmatic) sends nothing.
  fireEvent.change(title, { target: { value: '   ' } });
  expect(within(sheet).getByRole('button', { name: 'Save changes' })).toBeDisabled();
  fireEvent.change(title, { target: { value: task.title } });
  fireEvent.submit(title.closest('form')!);
  expect(writes()).toHaveLength(0);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});
const expectSaveToggle = async (
  sheet: ReturnType<typeof within>,
  edit: () => unknown,
  revert: () => unknown,
) => {
  const save = () => sheet.getByRole('button', { name: 'Save changes' });
  await edit();
  await waitFor(() => expect(save()).toBeEnabled());
  await revert();
  await waitFor(() => expect(save()).toBeDisabled());
};

it('enables Save for edited text, status and assignee, and disables it on revert', async () => {
  mount();
  const sheet = await openSheet();
  const title = await loadedSheet();
  await expectSaveToggle(
    sheet,
    () => fireEvent.change(title, { target: { value: 'Renamed' } }),
    () => fireEvent.change(title, { target: { value: task.title } }),
  );
  fireEvent.click(sheet.getByRole('button', { name: 'Edit description' }));
  const description = sheet.getByLabelText('Description (Markdown)');
  await expectSaveToggle(
    sheet,
    () => fireEvent.change(description, { target: { value: '**Changed**' } }),
    () => fireEvent.change(description, { target: { value: task.description ?? '' } }),
  );
  const pickStatus = async (name: string) => {
    fireEvent.click(sheet.getByLabelText('Status'));
    fireEvent.click(await screen.findByRole('option', { name }));
  };
  await expectSaveToggle(
    sheet,
    () => pickStatus('Doing'),
    () => pickStatus('To do'),
  );
  const pickAssignee = async (name: string) => {
    fireEvent.click(sheet.getByLabelText('Assignee'));
    fireEvent.click(await screen.findByRole('option', { name }));
  };
  await expectSaveToggle(
    sheet,
    () => pickAssignee('Unassigned'),
    () => pickAssignee(person.name),
  );
  expect(writes()).toHaveLength(0);
});

it('enables Save for an edited due date, estimate or tag, and disables it on revert', async () => {
  mount();
  const sheet = await openSheet();
  const form = (await loadedSheet()).closest('form')!;
  const date = within(form).getByLabelText('Due date');
  await expectSaveToggle(
    sheet,
    () => fireEvent.change(date, { target: { value: '2026-12-01' } }),
    () => fireEvent.change(date, { target: { value: task.dueDate ?? '' } }),
  );
  const estimate = within(form).getByLabelText('Estimate (hours)');
  await expectSaveToggle(
    sheet,
    () => fireEvent.change(estimate, { target: { value: '2' } }),
    () => fireEvent.change(estimate, { target: { value: '' } }),
  );
  const tag = within(form).getByLabelText('Tags');
  await expectSaveToggle(
    sheet,
    () => {
      fireEvent.change(tag, { target: { value: 'urgent' } });
      fireEvent.keyDown(tag, { key: 'Enter' });
    },
    () => fireEvent.click(sheet.getByRole('button', { name: 'Remove tag urgent' })),
  );
  expect(writes()).toHaveLength(0);
});

it('enables Save when the parent changes and disables it when the saved parent is restored', async () => {
  currentTask = { ...task, parent: sameProjectParent };
  parentOptionsByProject = { [projectId]: [sameProjectParent] };
  mount();
  const sheet = await openSheet();
  fireEvent.click(await sheet.findByRole('button', { name: 'Remove parent' }));
  await waitFor(() => expect(sheet.getByRole('button', { name: 'Save changes' })).toBeEnabled());
  const list = await openPicker(sheet);
  fireEvent.click(await within(list).findByRole('option', { name: 'Epic — Task features' }));
  await waitFor(() => expect(sheet.getByRole('button', { name: 'Save changes' })).toBeDisabled());
  expect(writes()).toHaveLength(0);
});

const alphaTeamId = '00000000-0000-4000-8000-0000000000a1';
const betaTeamId = '00000000-0000-4000-8000-0000000000a2';
const alphaTeam = { id: alphaTeamId, name: 'Alpha', ownerName: null, level: 'write' as const };
const betaTeam = { id: betaTeamId, name: 'Beta', ownerName: null, level: 'read' as const };
const teamCheckbox = (sheet: ReturnType<typeof within>, name: string) =>
  sheet.findByRole('checkbox', { name });
const pickTeamLevel = async (sheet: ReturnType<typeof within>, name: string, level: string) => {
  fireEvent.click(sheet.getByLabelText(`Access for ${name}`));
  fireEvent.click(await screen.findByRole('option', { name: level }));
};
const saveButton = (sheet: ReturnType<typeof within>) =>
  sheet.getByRole('button', { name: 'Save changes' });

it('keeps Save disabled when an inherited team selection is toggled away and restored', async () => {
  projectTeams = [alphaTeam, betaTeam];
  currentTask = { ...task, teamOverride: false, teams: [] };
  mount();
  const sheet = await openSheet();
  const alpha = await sheet.findByRole('checkbox', { name: 'Alpha' });
  expect(alpha).toBeChecked();
  expect(await teamCheckbox(sheet, 'Beta')).toBeChecked();
  expect(saveButton(sheet)).toBeDisabled();
  // The draft keeps an explicit list after the toggle, but inheriting is what is persisted.
  fireEvent.click(alpha);
  await waitFor(() => expect(saveButton(sheet)).toBeEnabled());
  fireEvent.click(await teamCheckbox(sheet, 'Alpha'));
  await waitFor(() => expect(saveButton(sheet)).toBeDisabled());
  expect(writes()).toHaveLength(0);
});

it('keeps Save disabled when an explicit grant set is restored in another order', async () => {
  projectTeams = [alphaTeam, betaTeam];
  // Explicit grants that differ from the project levels, listed in the opposite order.
  currentTask = {
    ...task,
    teamOverride: true,
    teams: [
      { teamId: betaTeamId, level: 'write' },
      { teamId: alphaTeamId, level: 'read' },
    ],
  };
  mount();
  const sheet = await openSheet();
  expect(await teamCheckbox(sheet, 'Alpha')).toBeChecked();
  expect(saveButton(sheet)).toBeDisabled();
  fireEvent.click(await teamCheckbox(sheet, 'Beta'));
  await waitFor(() => expect(saveButton(sheet)).toBeEnabled());
  // Re-checking appends the team at its project level: restoring the level restores the set.
  fireEvent.click(await teamCheckbox(sheet, 'Beta'));
  await pickTeamLevel(sheet, 'Beta', 'Can edit');
  await waitFor(() => expect(saveButton(sheet)).toBeDisabled());
  expect(writes()).toHaveLength(0);
});

it('enables Save for a real team permission change', async () => {
  projectTeams = [alphaTeam, betaTeam];
  currentTask = { ...task, teamOverride: false, teams: [] };
  mount();
  const sheet = await openSheet();
  await teamCheckbox(sheet, 'Alpha');
  await pickTeamLevel(sheet, 'Alpha', 'Read only');
  await waitFor(() => expect(saveButton(sheet)).toBeEnabled());
  expect(writes()).toHaveLength(0);
  fireEvent.click(saveButton(sheet));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(patchBody(0)).toMatchObject({
    teams: [
      { teamId: alphaTeamId, level: 'read' },
      { teamId: betaTeamId, level: 'read' },
    ],
  });
});

it('keeps an explicit override dirty when its restored grants equal the project levels', async () => {
  projectTeams = [alphaTeam, betaTeam];
  // Same effective grants as inheriting, but the task carries its own override.
  currentTask = {
    ...task,
    teamOverride: true,
    teams: [
      { teamId: alphaTeamId, level: 'write' },
      { teamId: betaTeamId, level: 'read' },
    ],
  };
  mount();
  const sheet = await openSheet();
  expect(await teamCheckbox(sheet, 'Beta')).toBeChecked();
  expect(saveButton(sheet)).toBeDisabled();
  fireEvent.click(await teamCheckbox(sheet, 'Beta'));
  await waitFor(() => expect(saveButton(sheet)).toBeEnabled());
  // The draft now normalizes to inheritance: a different policy, so the form stays dirty.
  fireEvent.click(await teamCheckbox(sheet, 'Beta'));
  await waitFor(() => expect(saveButton(sheet)).toBeEnabled());
  expect(writes()).toHaveLength(0);
});

it('renders description and task notes with the asset preview styles and safe Markdown policy', async () => {
  const markdown =
    '# Preview heading\n\n- First\n- Second\n\n> Quote\n\n```js\nconst safe = true;\n```\n\n[Docs](https://example.com) [Unsafe](javascript:alert(1))\n\n<script>alert(1)</script>\n\n<b>Raw HTML</b>\n\n@member@example.com';
  currentTask.description = markdown;
  currentNote.body = markdown.replace('Preview heading', 'Note heading');
  mount();
  const sheet = await screen.findByRole('dialog');
  const preview = await within(sheet).findByRole('region', { name: 'Description preview' });
  expect(preview).toHaveClass('md-preview');
  expect(preview).toHaveAttribute('tabindex', '0');
  expect(within(preview).getByRole('heading', { name: 'Preview heading' })).toBeInTheDocument();
  // Each panel is queried while its own tab is selected: a hidden panel is inaccessible.
  const expectSameMarkdownPolicy = async (content: HTMLElement) => {
    expect(content.querySelectorAll('li')).toHaveLength(2);
    expect(content.querySelector('blockquote')).toHaveTextContent('Quote');
    expect(content.querySelector('pre code')).toHaveTextContent('const safe = true;');
    expect(content.querySelector('script, b')).toBeNull();
    expect(within(content).getByRole('link', { name: 'Docs' })).toHaveAttribute('target', '_blank');
    expect(within(content).getByRole('link', { name: 'Docs' })).toHaveAttribute(
      'rel',
      'noopener noreferrer nofollow',
    );
    expect(within(content).getByText('Unsafe').closest('a')).not.toHaveAttribute(
      'href',
      expect.stringMatching(/javascript:/),
    );
    expect(await within(content).findByTitle('member@example.com')).toHaveTextContent(
      '@Project member',
    );
  };
  await expectSameMarkdownPolicy(preview);
  await openTab(sheet, /^Notes/);
  // Notes start compact; expanding keeps the full safe Markdown policy assertions.
  const expanded = await within(sheet).findByRole('button', { name: 'Show more' });
  expect(expanded).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(expanded);
  const noteHeading = await within(sheet).findByRole('heading', { name: 'Note heading' });
  const notePreview = noteHeading.closest('.md-preview')! as HTMLElement;
  expect(notePreview).toHaveClass('md-preview');
  await expectSameMarkdownPolicy(notePreview);
  expect(within(sheet).queryByLabelText('Description (Markdown)')).not.toBeInTheDocument();
});

it('opens and hides the description editor without making a clean draft dirty', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  const button = await within(sheet).findByRole('button', { name: 'Edit description' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(button).toHaveAttribute('aria-controls', 'task-description-editor');
  fireEvent.click(button);
  expect(within(sheet).getByLabelText('Description (Markdown)')).toHaveValue(task.description);
  expect(within(sheet).getByLabelText('Description (Markdown)')).toHaveFocus();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Hide description editor' }));
  expect(within(sheet).queryByLabelText('Description (Markdown)')).not.toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('retains a hidden description draft across tabs, cancelled discard and failed save', async () => {
  patchFailures = [{ status: 409, code: 'CONFLICT' }];
  mount();
  const sheet = await screen.findByRole('dialog');
  fireEvent.click(await within(sheet).findByRole('button', { name: 'Edit description' }));
  fireEvent.change(within(sheet).getByLabelText('Description (Markdown)'), {
    target: { value: '**Unsaved draft**' },
  });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Hide description editor' }));
  expect(within(sheet).getByRole('region', { name: 'Description preview' })).toHaveTextContent(
    'Unsaved draft',
  );
  await openAssets(sheet);
  fireEvent.mouseDown(within(sheet).getByRole('tab', { name: /^Main/ }), {
    button: 0,
    ctrlKey: false,
  });
  expect(within(sheet).queryByLabelText('Description (Markdown)')).not.toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
  const discard = await screen.findByRole('alertdialog');
  fireEvent.click(within(discard).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(writes()).toHaveLength(0);
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  expect(
    await within(sheet).findByText('This change conflicts with an existing record.'),
  ).toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Edit description' }));
  expect(within(sheet).getByLabelText('Description (Markdown)')).toHaveValue('**Unsaved draft**');
  fireEvent.click(within(sheet).getByRole('button', { name: 'Hide description editor' }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(patchBody(1)).toMatchObject({ description: '**Unsaved draft**' });
});

it.each([null, '', 'Existing description'])(
  'can edit and clear a description (%s)',
  async (description) => {
    currentTask.description = description;
    mount();
    const sheet = await screen.findByRole('dialog');
    if (description) {
      const preview = await within(sheet).findByRole('region', { name: 'Description preview' });
      expect(preview).toHaveTextContent(description);
      fireEvent.click(within(sheet).getByRole('button', { name: 'Edit description' }));
    } else {
      // An empty description starts in its editor: no preview placeholder and no toggle.
      expect(
        within(sheet).queryByRole('region', { name: 'Description preview' }),
      ).not.toBeInTheDocument();
      expect(
        within(sheet).queryByRole('button', { name: 'Edit description' }),
      ).not.toBeInTheDocument();
    }
    const editor = await within(sheet).findByLabelText('Description (Markdown)');
    fireEvent.change(editor, { target: { value: 'Temporary' } });
    fireEvent.change(editor, { target: { value: '' } });
    const hide = within(sheet).queryByRole('button', { name: 'Hide description editor' });
    if (hide) fireEvent.click(hide);
    if (!description) {
      // An empty description has nothing to clear, so there is nothing to save.
      expect(within(sheet).getByRole('button', { name: 'Save changes' })).toBeDisabled();
      expect(writes()).toHaveLength(0);
      return;
    }
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(patchBody(0)).toMatchObject({ description: null });
  },
);

it('resets the description editor and draft when switching tasks and reopening', async () => {
  const otherId = '00000000-0000-4000-8000-000000000099';
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, options) => {
    if (path === `/api/tasks/${otherId}`)
      return reply({
        ...task,
        id: otherId,
        title: 'Other task',
        description: '# Other description',
      });
    if (String(path).startsWith(`/api/tasks/${otherId}/`)) return reply({ items: [] });
    return original(path, options);
  });
  const sheet = (id: string) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TaskSheet id={id} close={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(sheet(taskId));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit description' }));
  fireEvent.change(screen.getByLabelText('Description (Markdown)'), {
    target: { value: 'Old draft' },
  });
  view.rerender(sheet(otherId));
  expect(await screen.findByRole('heading', { name: 'Other description' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Description (Markdown)')).not.toBeInTheDocument();
  view.rerender(sheet(taskId));
  expect(await screen.findByRole('heading', { name: 'Details' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Description (Markdown)')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Edit description' }));
  expect(screen.getByLabelText('Description (Markdown)')).toHaveValue(task.description);
  expect(writes()).toHaveLength(0);
});

it('discards a hidden description draft on confirmed cancel and reopens the saved preview', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  fireEvent.click(await within(sheet).findByRole('button', { name: 'Edit description' }));
  fireEvent.change(within(sheet).getByLabelText('Description (Markdown)'), {
    target: { value: 'Discard me' },
  });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Hide description editor' }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
  fireEvent.click(await discardButton());
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: task.title }));
  expect(await screen.findByRole('heading', { name: 'Details' })).toBeInTheDocument();
  expect(screen.queryByText('Discard me')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Description (Markdown)')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('preserves a description saved without ever opening its editor', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  fireEvent.change(await within(sheet).findByLabelText('Title'), {
    target: { value: 'New title' },
  });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(patchBody(0)).toMatchObject({ title: 'New title', description: task.description });
});

it('disables the description edit control while a save is pending', async () => {
  const original = fetcher.getMockImplementation()!;
  let resolveSave!: (response: Response) => void;
  fetcher.mockImplementation(async (path, options) =>
    path === `/api/tasks/${taskId}` && options?.method === 'PATCH'
      ? new Promise<Response>((resolve) => {
          resolveSave = resolve;
        })
      : original(path, options),
  );
  mount();
  const sheet = await screen.findByRole('dialog');
  fireEvent.change(await within(sheet).findByLabelText('Title'), {
    target: { value: 'Pending save' },
  });
  fireEvent.click(await within(sheet).findByRole('button', { name: 'Save changes' }));
  await waitFor(() =>
    expect(within(sheet).getByRole('button', { name: 'Edit description' })).toBeDisabled(),
  );
  resolveSave(reply(currentTask));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('shows read-only description previews without an edit control', async () => {
  currentTask.canWrite = false;
  mount(`?task=${taskId}`, false);
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByRole('heading', { name: 'Details' })).toBeInTheDocument();
  expect(within(sheet).queryByRole('button', { name: 'Edit description' })).not.toBeInTheDocument();
  expect(within(sheet).queryByLabelText('Description (Markdown)')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('sends the estimate in minutes only when edited and shows start-by and totals', async () => {
  currentTask = { ...currentTask, durationMinutes: 20 };
  schedule = {
    effortMinutes: 270,
    criticalPathMinutes: 180,
    unestimated: 2,
    ignoredOwn: 1,
    effectiveDue: '2020-01-01',
    limitedBy: {
      id: '00000000-0000-4000-8000-0000000000c1',
      title: 'Release',
      projectName: 'Release project',
    },
    latestStart: '2020-01-01',
  };
  mount();
  const sheet = await screen.findByRole('dialog');
  const estimate = await within(sheet).findByLabelText('Estimate (hours)');
  // 20 min shows rounded; saving another field must not rewrite it.
  expect(estimate).toHaveValue(0.33);
  expect(await within(sheet).findByText(/Start by 2020-01-01 \(late\)/)).toBeInTheDocument();
  expect(within(sheet).getByText(/limited by “Release”/)).toBeInTheDocument();
  expect(within(sheet).getByText('Total effort 4.5 h · Critical path 3 h')).toBeInTheDocument();
  expect(within(sheet).getByText('2 subtasks without an estimate')).toBeInTheDocument();
  fireEvent.change(within(sheet).getByLabelText('Title'), { target: { value: 'Renamed' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const call = fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH');
  expect(JSON.parse(String(call?.[1]?.body))).not.toHaveProperty('durationMinutes');
});
it('saves an edited and a cleared estimate', async () => {
  currentTask = { ...currentTask, durationMinutes: 90 };
  mount();
  const sheet = await screen.findByRole('dialog');
  const estimate = await within(sheet).findByLabelText('Estimate (hours)');
  expect(estimate).toHaveValue(1.5);
  fireEvent.change(estimate, { target: { value: '2.25' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(
    JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')?.[1]?.body)),
  ).toMatchObject({ durationMinutes: 135 });
});
it('creates a task note', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  await openTab(sheet, /^Notes/);
  const body = await within(sheet).findByLabelText('Write a note. Markdown is supported.');
  fireEvent.change(body, { target: { value: 'Task discussion' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Add note' }));
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some(
        ([path, init]) => path === `/api/projects/${projectId}/notes` && init?.method === 'POST',
      ),
    ).toBe(true),
  );
  const call = fetcher.mock.calls.find(
    ([path, init]) => path === `/api/projects/${projectId}/notes` && init?.method === 'POST',
  );
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({ body: 'Task discussion', taskId });
});
it('adds an external link owned by the task', async () => {
  attached = false;
  mount();
  const sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  fireEvent.click(await within(assets).findByRole('button', { name: 'Add external URL' }));
  const name = await screen.findByLabelText('Name');
  fireEvent.change(name, { target: { value: 'Docs' } });
  fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://example.com/docs' } });
  fireEvent.submit(name.closest('form')!);
  await waitFor(() =>
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1),
  );
  const call = fetcher.mock.calls.find(([, init]) => init?.method === 'POST');
  expect(call?.[0]).toBe(`/api/projects/${projectId}/assets`);
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({
    kind: 'link',
    name: 'Docs',
    url: 'https://example.com/docs',
    taskId,
  });
});
it('uploads a file owned by the task', async () => {
  attached = false;
  mount();
  const sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  const input = await within(assets).findByLabelText('Upload files', { selector: 'input' });
  fireEvent.change(input, {
    target: { files: [new File(['PDF'], 'report.pdf', { type: 'application/pdf' })] },
  });
  expect(upload).not.toHaveBeenCalled();
  fireEvent.click(await within(assets).findByRole('button', { name: 'Upload all' }));
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([path]) => path === `/api/assets/${assetId}/complete`)).toBe(
      true,
    ),
  );
  expect(upload).toHaveBeenCalledOnce();
  expect(JSON.parse(String(vi.mocked(upload).mock.calls[0]?.[2]?.clientPayload))).toMatchObject({
    taskId,
  });
  const completed = fetcher.mock.calls.find(([path]) => path === `/api/assets/${assetId}/complete`);
  expect(JSON.parse(String(completed?.[1]?.body))).toEqual({ projectId, taskId });
});
it('shows the paste actions in the task sheet and saves pasted text and images to the task', async () => {
  attached = false;
  mount();
  const sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  for (const name of ['Paste text', 'Paste image', 'Add external URL'])
    expect(await within(assets).findByRole('button', { name })).toBeInTheDocument();
  fireEvent.click(within(assets).getByRole('button', { name: 'Paste text' }));
  fireEvent.change(await screen.findByLabelText('Content'), { target: { value: 'hello' } });
  fireEvent.change(screen.getByLabelText('File name'), { target: { value: 'note' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save as file' }));
  await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(vi.mocked(upload).mock.calls[0]?.[2]?.clientPayload))).toEqual({
    projectId,
    name: 'note.md',
    taskId,
  });
  await waitFor(() => expect(screen.queryByLabelText('Content')).not.toBeInTheDocument());
  fireEvent.click(within(assets).getByRole('button', { name: 'Paste image' }));
  const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], {
    type: 'image/png',
  });
  // An explicit .png keeps a real PNG as is, without the canvas jsdom lacks.
  fireEvent.click(await screen.findByRole('combobox', { name: 'Format' }));
  fireEvent.click(await screen.findByRole('option', { name: '.png' }));
  fireEvent.paste(await screen.findByRole('group', { name: 'Image paste area' }), {
    clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => png }] },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Save image' }));
  await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(vi.mocked(upload).mock.calls[1]?.[2]?.clientPayload))).toEqual({
    projectId,
    name: 'pasted-image.png',
    taskId,
  });
});
it('accepts a drop anywhere in the task sheet', async () => {
  attached = false;
  mount();
  const sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  const file = new File(['PDF'], 'report.pdf', { type: 'application/pdf' });
  fireEvent.drop(within(sheet).getByRole('tablist'), { dataTransfer: { files: [file] } });
  expect(await within(assets).findByRole('button', { name: 'Upload all' })).toBeInTheDocument();
});
it('read-only task users can read but cannot edit, add or remove assets or add notes', async () => {
  currentTask = { ...task, canWrite: false };
  attachedAsset = {
    ...link,
    canUnlink: false,
    canRemove: false,
    asset: { ...link.asset, canDelete: false },
  };
  mount(`?tab=tasks&task=${taskId}`, false);
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByLabelText('Title')).toBeDisabled();
  expect(await within(sheet).findByText('Task discussion')).toBeInTheDocument();
  const assets = await openAssets(sheet);
  // Revision 7 removed the row download; it lives in the details, which readers may open.
  expect(within(assets).queryByRole('link', { name: 'Open / download' })).not.toBeInTheDocument();
  for (const name of [
    'Save changes',
    'Detach from task',
    'Add note',
    'Add external URL',
    'Upload files',
    'Link existing asset',
  ])
    expect(within(sheet).queryByRole('button', { name })).not.toBeInTheDocument();
  fireEvent.click(within(assets).getByRole('button', { name: 'Release PDF' }));
  const details = await screen.findByRole('dialog', { name: 'Release PDF' });
  expect(within(details).getByRole('link', { name: 'Open / download' })).toBeInTheDocument();
  expect(within(details).getByText('Asset ID')).toBeInTheDocument();
  // The retired project unlink is gone; detach needs canDetach in the task context.
  for (const name of ['Save changes', 'Delete asset', 'Detach from task'])
    expect(within(details).queryByRole('button', { name })).not.toBeInTheDocument();
});
it('opens the actual project Tasks tab and Sheet directly from the URL', async () => {
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/projects/${projectId}?tab=tasks&task=${taskId}`]}>
        <Routes>
          <Route path="/projects/:id" element={<ProjectDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByLabelText('Title')).toHaveValue(task.title);
  expect(screen.getByRole('tab', { name: 'Tasks', hidden: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(within(sheet).getByLabelText('Assignee')).toHaveTextContent(person.name);
});
it('defaults to Assigned to me, switches to All in the URL, and opens a deep link outside the filter', async () => {
  currentTask = { ...task, assignee: null };
  mount(`?tab=tasks&task=${taskId}`);
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByLabelText('Title')).toHaveValue(task.title);
  expect(within(sheet).queryByLabelText('Visibility')).not.toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
  expect(await screen.findByText('No tasks match these filters')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: task.title })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
  const filter = screen.getByRole('combobox', { name: 'Filter by assignee' });
  expect(filter).toHaveTextContent('Assigned to me');
  fireEvent.click(filter);
  fireEvent.click(await screen.findByRole('option', { name: 'All assignees' }));
  expect(await screen.findByRole('button', { name: task.title })).toBeInTheDocument();
  expect(filter).toHaveTextContent('All assignees');
  expect(screen.getByLabelText('Location')).toHaveTextContent('assignee=all');
});
it('opens an excluded cross-project deep link and uses project access, not task override rights, for adding assets and notes', async () => {
  const childId = '00000000-0000-4000-8000-000000000099';
  currentTask = { ...task, projectId: childId, status: 'done', assignee: null, canWrite: true };
  mount(`?tab=tasks&task=${taskId}&showDone=true&q=excluded&children=true`, false);
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByLabelText('Title')).toBeEnabled();
  // Writable through the task DTO: a real edit enables Save, and reverting it disables it again.
  const title = within(sheet).getByLabelText('Title');
  expect(within(sheet).getByRole('button', { name: 'Save changes' })).toBeDisabled();
  fireEvent.change(title, { target: { value: 'Access by task rights' } });
  expect(within(sheet).getByRole('button', { name: 'Save changes' })).toBeEnabled();
  fireEvent.change(title, { target: { value: task.title } });
  expect(within(sheet).getByRole('button', { name: 'Save changes' })).toBeDisabled();
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([url]) => url === `/api/projects/${childId}`)).toBe(true),
  );
  const assets = await openAssets(sheet);
  expect(await within(assets).findByText('Release PDF')).toBeInTheDocument();
  for (const name of ['Add external URL', 'Upload files'])
    expect(within(sheet).queryByRole('button', { name })).not.toBeInTheDocument();
  expect(within(sheet).queryByRole('button', { name: 'Add note' })).not.toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
  expect(screen.getByLabelText('Location')).toHaveTextContent(
    '?tab=tasks&showDone=true&q=excluded&children=true',
  );
});

it('allows readers to subscribe/unsubscribe themselves without managing others', async () => {
  currentTask = { ...task, canWrite: false };
  attachedAsset = { ...link, canRemove: false };
  mount(`?tab=tasks&task=${taskId}`, false);
  const sheet = await screen.findByRole('dialog');
  const section = await within(sheet).findByRole('region', { name: 'Subscribers' });
  fireEvent.click(await within(section).findByRole('button', { name: 'Unsubscribe' }));
  expect(await within(section).findByText('No subscribers')).toBeInTheDocument();
  fireEvent.click(within(section).getByRole('button', { name: 'Subscribe' }));
  expect(await within(section).findByText(person.name)).toBeInTheDocument();
  expect(
    fetcher.mock.calls
      .filter(([path]) => String(path).includes('/subscribers/'))
      .map(([, init]) => init?.method),
  ).toEqual(['DELETE', 'PUT']);
});
it('project writers add and remove subscribers with subscriber tag buttons', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  const section = await within(sheet).findByRole('region', { name: 'Subscribers' });
  fireEvent.click(
    await within(section).findByRole('button', { name: `Add subscriber ${secondPerson.name}` }),
  );
  expect(
    await within(section).findByRole('button', {
      name: `Remove ${secondPerson.name} from subscribers`,
    }),
  ).toBeInTheDocument();
  fireEvent.click(
    within(section).getByRole('button', { name: `Remove ${secondPerson.name} from subscribers` }),
  );
  await waitFor(() =>
    expect(
      within(section).queryByRole('button', {
        name: `Remove ${secondPerson.name} from subscribers`,
      }),
    ).not.toBeInTheDocument(),
  );
  expect(
    await within(section).findByRole('button', { name: `Add subscriber ${secondPerson.name}` }),
  ).toBeInTheDocument();
});
it('lists subscribers as compact avatar chips with the full name as tooltip', async () => {
  subscriberIds = [person.id, secondPerson.id];
  mount();
  const sheet = await screen.findByRole('dialog');
  const section = await within(sheet).findByRole('region', { name: 'Subscribers' });
  const chips = await within(section).findAllByRole('listitem');
  expect(chips.map((chip) => chip.getAttribute('title'))).toEqual([person.name, secondPerson.name]);
  expect(chips[1]).toHaveTextContent('S');
  expect(chips[1]!.querySelector('[data-slot=avatar]')).toHaveAttribute('aria-hidden', 'true');
  const remove = within(chips[1]!).getByRole('button', {
    name: `Remove ${secondPerson.name} from subscribers`,
  });
  remove.focus();
  expect(remove).toHaveFocus();
});
it('shows shared tag suggestions but never duplicates an already-selected tag', async () => {
  currentTask = { ...task, tags: ['function'] };
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) =>
    String(path).startsWith('/api/suggestions/tags')
      ? reply({ items: ['function', 'layout'] })
      : implementation(path, init),
  );
  mount();
  const sheet = await screen.findByRole('dialog');
  const suggestion = await within(sheet).findByRole('button', { name: /^layout$/ });
  expect(within(sheet).queryByRole('button', { name: /^function$/ })).not.toBeInTheDocument();
  expect(within(sheet).getByRole('button', { name: 'Remove tag function' })).toBeInTheDocument();
  fireEvent.click(suggestion);
  expect(within(sheet).getByRole('button', { name: 'Remove tag layout' })).toBeInTheDocument();
});

it('keeps the sheet open with a safe API error for an unavailable deep link', async () => {
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) =>
    path === `/api/tasks/${taskId}`
      ? reply({ error: { code: 'NOT_FOUND' } }, 404)
      : implementation(path, init),
  );
  mount(`?task=${taskId}&showDone=true&q=excluded`);
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByText('This resource was not found.')).toBeInTheDocument();
  expect(within(sheet).queryByRole('textbox', { name: 'Title' })).not.toBeInTheDocument();
  expect(within(sheet).getByRole('button', { name: 'Close' })).toBeEnabled();
});

it('keeps subscription errors visible without changing the subscriber list', async () => {
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) =>
    init?.method === 'DELETE' && String(path).includes('/subscribers/')
      ? reply({ error: { code: 'FORBIDDEN' } }, 403)
      : implementation(path, init),
  );
  mount();
  const sheet = await screen.findByRole('dialog');
  const section = await within(sheet).findByRole('region', { name: 'Subscribers' });
  fireEvent.click(await within(section).findByRole('button', { name: 'Unsubscribe' }));
  expect(
    await within(section).findByText('You do not have permission for this action.'),
  ).toBeInTheDocument();
  expect(within(section).getByText(person.name)).toBeInTheDocument();
});
it('shows an actionable conflict without discarding the edit form', async () => {
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) =>
    init?.method === 'PATCH'
      ? reply({ error: { code: 'CONFLICT' } }, 409)
      : implementation(path, init),
  );
  mount();
  const sheet = await screen.findByRole('dialog');
  const title = await within(sheet).findByLabelText('Title');
  fireEvent.change(title, { target: { value: 'Keep this draft' } });
  fireEvent.submit(title.closest('form')!);
  expect(
    await within(sheet).findByText('This change conflicts with an existing record.'),
  ).toBeInTheDocument();
  expect(title).toHaveValue('Keep this draft');
});

it('offers accessible Main, Assets and Notes tabs with keyboard navigation and Main selected first', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  const main = await within(sheet).findByRole('tab', { name: 'Main' });
  const assetsTab = within(sheet).getByRole('tab', { name: /^Assets/ });
  const notesTab = within(sheet).getByRole('tab', { name: /^Notes/ });
  expect(within(sheet).getByRole('tablist')).toBeInTheDocument();
  expect(main).toHaveAttribute('aria-selected', 'true');
  expect(assetsTab).toHaveAttribute('aria-selected', 'false');
  expect(notesTab).toHaveAttribute('aria-selected', 'false');
  expect(await within(sheet).findByLabelText('Title')).toBeVisible();
  main.focus();
  fireEvent.keyDown(main, { key: 'ArrowRight' });
  await waitFor(() => expect(assetsTab).toHaveAttribute('aria-selected', 'true'));
  expect(assetsTab).toHaveFocus();
  expect(within(sheet).getByRole('tabpanel', { name: /^Assets/ })).toBeVisible();
  expect(within(sheet).getByLabelText('Title')).not.toBeVisible();
  fireEvent.keyDown(assetsTab, { key: 'ArrowLeft' });
  await waitFor(() => expect(main).toHaveAttribute('aria-selected', 'true'));
  expect(main).toHaveFocus();
});
it('keeps unsaved Main edits across tab switches without writing; only Save submits', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  fireEvent.change(await within(sheet).findByLabelText('Title'), {
    target: { value: 'Draft title' },
  });
  await openAssets(sheet);
  await openTab(sheet, /^Notes/);
  await openTab(sheet, /^Main/);
  expect(within(sheet).getByLabelText('Title')).toHaveValue('Draft title');
  expect(writes()).toHaveLength(0);
  expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${taskId}`);
  expect(upload).not.toHaveBeenCalled();
  await openAssets(sheet);
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes().map(([path, init]) => [path, init?.method])).toEqual([
    [`/api/tasks/${taskId}`, 'PATCH'],
  ]);
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toMatchObject({ title: 'Draft title' });
});
it('separates task notes into their own visible counted tab', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  // The labels are larger than the default tab text and carry the loaded counts.
  expect(await within(sheet).findByRole('tab', { name: 'Main' })).toHaveClass('text-base');
  expect(within(sheet).getByRole('tab', { name: 'Assets (1)' })).toHaveClass('text-base');
  const notesTab = within(sheet).getByRole('tab', { name: 'Notes (1)' });
  expect(notesTab).toHaveClass('text-base');
  expect(notesTab).toHaveAttribute('aria-selected', 'false');
  expect(tabNames(sheet)).toEqual(['Main', 'Assets (1)', 'Notes (1)']);
  // The notes moved out of Main: they stay mounted but hidden until their tab is selected.
  expect(within(sheet).getByText('Task discussion')).not.toBeVisible();
  await openTab(sheet, /^Notes/);
  await waitFor(() => expect(notesTab).toHaveAttribute('aria-selected', 'true'));
  expect(within(sheet).getByRole('tabpanel', { name: /^Notes/ })).toBeVisible();
  expect(within(sheet).getByText('Task discussion')).toBeVisible();
  expect(within(sheet).getByLabelText('Title')).not.toBeVisible();
});
it('refreshes the tab counters through the task detail after a note and an asset change', async () => {
  // The counters are deliberately larger than the loaded rows: only the task DTO can supply them.
  currentTask = { ...task, noteCount: 5, assetCount: 4 };
  mount();
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByRole('tab', { name: 'Notes (5)' })).toBeInTheDocument();
  expect(within(sheet).getByRole('tab', { name: 'Assets (4)' })).toBeInTheDocument();
  await openTab(sheet, /^Notes/);
  const body = await within(sheet).findByLabelText('Write a note. Markdown is supported.');
  fireEvent.change(body, { target: { value: 'Second note' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Add note' }));
  expect(
    await within(sheet).findByRole('tab', { name: 'Notes (6)' }, { timeout: 3000 }),
  ).toBeInTheDocument();
  expect(body).toHaveValue('');
  // The note mutation invalidates the task queries, so the detail is fetched again.
  const posted = fetcher.mock.calls.findIndex(
    ([path, init]) => path === `/api/projects/${projectId}/notes` && init?.method === 'POST',
  );
  expect(fetcher.mock.calls.slice(posted).some(([path]) => path === `/api/tasks/${taskId}`)).toBe(
    true,
  );
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) =>
    path === `/api/assets/${assetId}` && init?.method === 'DELETE'
      ? ((attached = false), (currentTask = { ...currentTask, assetCount: 3 }), reply(null, 204))
      : implementation(path, init),
  );
  const assets = await openAssets(sheet);
  fireEvent.click(await within(assets).findByRole('button', { name: 'Release PDF' }));
  const details = await screen.findByRole('dialog', { name: 'Release PDF' });
  fireEvent.click(within(details).getByRole('button', { name: 'Delete asset' }));
  const confirm = await screen.findByRole('alertdialog');
  fireEvent.click(within(confirm).getByRole('button', { name: 'Delete asset' }));
  await waitFor(() =>
    expect(within(sheet).getByRole('tab', { name: 'Assets (3)' })).toBeInTheDocument(),
  );
});
it('shows the task DTO totals when the loaded note and asset lists are capped', async () => {
  // The server lists cap at 200 rows while the DTO carries the filtered totals.
  currentTask = { ...task, noteCount: 250, assetCount: 250 };
  mount();
  const sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByRole('tab', { name: 'Notes (250)' })).toBeInTheDocument();
  expect(within(sheet).getByRole('tab', { name: 'Assets (250)' })).toBeInTheDocument();
  expect(tabNames(sheet)).toEqual(['Main', 'Assets (250)', 'Notes (250)']);
  // The rendered lists still show the rows that were actually loaded.
  await openTab(sheet, /^Notes/);
  expect(within(sheet).getByText('Task discussion')).toBeVisible();
});
it('keeps a note draft across tab switches without writing', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  await openTab(sheet, /^Notes/);
  const label = 'Write a note. Markdown is supported.';
  fireEvent.change(await within(sheet).findByLabelText(label), {
    target: { value: 'Unsaved note draft' },
  });
  await openAssets(sheet);
  await openTab(sheet, /^Main/);
  await openTab(sheet, /^Notes/);
  expect(within(sheet).getByLabelText(label)).toHaveValue('Unsaved note draft');
  expect(writes()).toHaveLength(0);
  // The footer Save keeps targeting the task form, whichever tab is active.
  fireEvent.change(within(sheet).getByLabelText('Title'), {
    target: { value: 'Saved from notes' },
  });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes().map(([path, init]) => [path, init?.method])).toEqual([
    [`/api/tasks/${taskId}`, 'PATCH'],
  ]);
});
it('keeps a failed save visible from the Notes tab', async () => {
  patchFailures = [{ status: 409, code: 'CONFLICT' }];
  mount();
  const sheet = await screen.findByRole('dialog');
  await openTab(sheet, /^Notes/);
  fireEvent.change(await within(sheet).findByLabelText('Title'), {
    target: { value: 'Conflicting title' },
  });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Save changes' }));
  expect(
    await within(sheet).findByText('This change conflicts with an existing record.'),
  ).toBeVisible();
  expect(within(sheet).getByLabelText('Title')).toHaveValue('Conflicting title');
});
it('shows the task creator in the sheet description, falling back to the email', async () => {
  mount();
  let sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByText('Created by Project member')).toBeInTheDocument();
  expect(
    within(sheet).queryByText('Edit the task and manage its notes and assets.'),
  ).not.toBeInTheDocument();
  cleanup();
  queryClient.clear();
  currentTask = { ...task, createdBy: { ...person, name: null } };
  mount();
  sheet = await screen.findByRole('dialog');
  expect(await within(sheet).findByText('Created by member@example.com')).toBeInTheDocument();
});
it('links the task project on the title row, after the title', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  const link = await within(sheet).findByRole('link', { name: task.projectName });
  expect(link).toHaveAttribute('href', `/projects/${task.projectId}`);
  const title = within(sheet).getByRole('heading', { name: task.title });
  expect(title.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(link.parentElement).toBe(title.parentElement);
});

describe('project link with unsaved changes', () => {
  const editTitle = async () => {
    const sheet = await screen.findByRole('dialog');
    fireEvent.change(await within(sheet).findByLabelText('Title'), {
      target: { value: 'Edited title' },
    });
    return sheet;
  };
  const projectLink = (sheet: HTMLElement) =>
    within(sheet).getByRole('link', { name: task.projectName });
  const location = () => screen.getByLabelText('Location');

  it('follows the link at once when nothing was edited', async () => {
    mount();
    const sheet = await screen.findByRole('dialog');
    await within(sheet).findByLabelText('Title');
    fireEvent.click(projectLink(sheet));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(location()).toHaveTextContent(''));
    expect(location()).toHaveAttribute('data-path', `/projects/${task.projectId}`);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('asks first when edited, and Cancel keeps the sheet, the edit and the URL', async () => {
    mount();
    const sheet = await editTitle();
    fireEvent.click(projectLink(sheet));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('Leaving now discards them.');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(within(sheet).getByLabelText('Title')).toHaveValue('Edited title');
    expect(location()).toHaveTextContent(`task=${taskId}`);
    expect(writes()).toHaveLength(0);
  });

  it('navigates to the project and writes nothing once the discard is confirmed', async () => {
    mount();
    const sheet = await editTitle();
    fireEvent.click(projectLink(sheet));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(location()).toHaveAttribute('data-path', `/projects/${task.projectId}`);
    expect(location()).not.toHaveTextContent('task=');
    expect(writes()).toHaveLength(0);
  });
});

it('lists task assets from the task endpoint with the project presentation minus Task and Detach from task', async () => {
  attachedAsset = {
    ...link,
    tags: ['design'],
    task: { id: taskId, title: task.title },
    taskOwned: true,
    canDetach: true,
  };
  mount();
  const sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  expect(await within(assets).findByText('Release PDF')).toBeInTheDocument();
  expect(fetcher.mock.calls.map(([path]) => path)).toContain(`/api/tasks/${taskId}/assets`);
  expect(fetcher.mock.calls.some(([path]) => path === `/api/projects/${projectId}/assets`)).toBe(
    false,
  );
  for (const name of ['Name', 'Size'])
    expect(within(assets).getByRole('columnheader', { name })).toBeInTheDocument();
  expect(within(assets).queryByRole('columnheader', { name: 'Task' })).not.toBeInTheDocument();
  expect(within(assets).getAllByText('design').length).toBeGreaterThan(0);
  expect(within(assets).getByText('100 B')).toBeInTheDocument();
  expect(
    within(assets).getByRole('button', { name: 'Open preview of Release PDF' }),
  ).toBeInTheDocument();
  expect(within(assets).queryByRole('link', { name: task.title })).not.toBeInTheDocument();
  // The row has no actions at all after revision 7; detach lives in the details.
  expect(
    within(assets).queryByRole('button', { name: 'Detach from task' }),
  ).not.toBeInTheDocument();
  fireEvent.click(within(assets).getByRole('button', { name: 'Release PDF' }));
  const details = await screen.findByRole('dialog', { name: 'Release PDF' });
  expect(within(details).getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
  expect(within(details).getByRole('button', { name: 'Detach from task' })).toBeInTheDocument();
  expect(within(details).queryByRole('button', { name: 'Unlink' })).not.toBeInTheDocument();
});
it('keeps asset Delete behind the full-scope confirmation and never deletes on tab switch', async () => {
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) =>
    path === `/api/assets/${assetId}` && init?.method === 'DELETE'
      ? ((attached = false), reply(null, 204))
      : implementation(path, init),
  );
  mount();
  const sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  fireEvent.click(await within(assets).findByRole('button', { name: 'Release PDF' }));
  const details = await screen.findByRole('dialog', { name: 'Release PDF' });
  fireEvent.click(within(details).getByRole('button', { name: 'Delete asset' }));
  const confirm = await screen.findByRole('alertdialog');
  expect(
    within(confirm).getByText(
      'Permanently delete the asset, its file and all its project and task links.',
    ),
  ).toBeInTheDocument();
  expect(writes()).toHaveLength(0);
  fireEvent.click(within(confirm).getByRole('button', { name: 'Delete asset' }));
  await waitFor(() => expect(within(assets).queryByText('Release PDF')).not.toBeInTheDocument());
  expect(writes().map(([path, init]) => [path, init?.method])).toEqual([
    [`/api/assets/${assetId}`, 'DELETE'],
  ]);
});
it('omits the project-only cover action for link assets in the task view', async () => {
  attachedAsset = {
    ...link,
    asset: { ...link.asset, kind: 'link', url: 'https://example.com/a.png', sizeBytes: null },
  };
  mount();
  const sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  expect(await within(assets).findByText('https://example.com/a.png')).toBeInTheDocument();
  // Cover is project-only and now lives in the details dialog.
  fireEvent.click(within(assets).getByRole('button', { name: 'Release PDF' }));
  const details = await screen.findByRole('dialog', { name: 'Release PDF' });
  expect(within(details).queryByRole('button', { name: 'Use as cover' })).not.toBeInTheDocument();
});
it('shows empty and error states for task assets', async () => {
  attached = false;
  mount();
  let sheet = await screen.findByRole('dialog');
  expect(await within(await openAssets(sheet)).findByText('No assets yet')).toBeInTheDocument();
  cleanup();
  queryClient.clear();
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) =>
    path === `/api/tasks/${taskId}/assets`
      ? reply({ error: { code: 'FORBIDDEN' } }, 403)
      : implementation(path, init),
  );
  mount();
  sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  expect(
    await within(assets).findByText('You do not have permission for this action.'),
  ).toBeInTheDocument();
  expect(within(assets).queryByRole('table')).not.toBeInTheDocument();
});

const startDraft = async (title: string) => {
  mount(`?tab=tasks`);
  fireEvent.change(await screen.findByLabelText('New task title'), { target: { value: title } });
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
  return screen.findByRole('dialog');
};
it('opens a new task draft without creating it, then creates it once on Create task', async () => {
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) =>
    path === `/api/projects/${projectId}/tasks` && init?.method === 'POST'
      ? reply(currentTask, 201)
      : implementation(path, init),
  );
  const sheet = await startDraft('Draft title');
  expect(within(sheet).getByLabelText('Title')).toHaveValue('Draft title');
  expect(within(sheet).queryByRole('tab', { name: /^Assets/ })).not.toBeInTheDocument();
  expect(within(sheet).queryByRole('tab', { name: /^Notes/ })).not.toBeInTheDocument();
  expect(
    within(sheet).getByText('Add the task details; nothing is saved until you save.'),
  ).toBeInTheDocument();
  expect(within(sheet).queryByText('Task discussion')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
  // A draft is always saveable: it starts with a title and no persisted values to compare.
  expect(within(sheet).getByRole('button', { name: 'Create task' })).toBeEnabled();
  fireEvent.change(within(sheet).getByLabelText('Description (Markdown)'), {
    target: { value: 'Body' },
  });
  fireEvent.change(within(sheet).getByLabelText('Due date'), { target: { value: '2030-05-06' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Create task' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  const [path, init] = writes()[0]!;
  expect(path).toBe(`/api/projects/${projectId}/tasks`);
  expect(JSON.parse(String(init?.body))).toEqual({
    title: 'Draft title',
    description: 'Body',
    status: 'todo',
    assigneeId: memberId,
    dueDate: '2030-05-06',
    tags: [],
  });
  await waitFor(() =>
    expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${taskId}`),
  );
  expect(await screen.findByRole('tab', { name: /^Assets/ })).toBeInTheDocument();
  expect(screen.getByLabelText('New task title')).toHaveValue('');
});
it('discards a new task draft on Cancel without any request', async () => {
  const sheet = await startDraft('Draft title');
  fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes()).toHaveLength(0);
  expect(screen.getByLabelText('Location')).not.toHaveTextContent('task=');
});

// --- Task dependency (W1-W13) ---
const otherId = '00000000-0000-4000-8000-000000000020';
const hiddenParentTask = () => ({ ...currentTask, parent: null });
const parentRef: TaskRef = { id: otherId, title: 'Epic', projectName: 'Other project' };
const sameProjectId = '00000000-0000-4000-8000-000000000021';
const sameProjectParent: TaskRef = {
  id: sameProjectId,
  title: 'Epic',
  projectName: 'Task features',
};
const child = (id: string, title: string, status: Task['status'], projectName = task.projectName) =>
  ({ ...task, id, title, status, projectName }) as Task;
const patches = () => writes().filter(([, init]) => init?.method === 'PATCH');
const patchBody = (i: number) => JSON.parse(String(patches()[i]?.[1]?.body));
const openSheet = async () => within(await screen.findByRole('dialog'));
const openPicker = async (sheet: ReturnType<typeof within>) => {
  // With a parent assigned the chooser lives behind the change action instead of the trigger.
  const trigger = await waitFor(() => {
    const element =
      sheet.queryByRole('combobox', { name: 'Belongs to' }) ??
      sheet.queryByRole('button', { name: 'Change parent' });
    if (!element) throw new Error('Parent trigger not rendered yet');
    return element;
  });
  fireEvent.click(trigger);
  return screen.findByRole('listbox');
};
const saveEdit = (sheet: ReturnType<typeof within>) =>
  fireEvent.click(sheet.getByRole('button', { name: 'Save changes' }));
const saveCreate = (sheet: ReturnType<typeof within>) =>
  fireEvent.click(sheet.getByRole('button', { name: 'Create task' }));
const makeDone = async (sheet: ReturnType<typeof within>) => {
  fireEvent.click(await sheet.findByLabelText('Status'));
  fireEvent.click(await screen.findByRole('option', { name: 'Done' }));
};

it('W1/W2 omits parentId when the picker is untouched, also for a hidden parent', async () => {
  currentTask = { ...task, parent: parentRef };
  parentOptionsByProject = { [projectId]: [sameProjectParent] };
  mount();
  let sheet = await openSheet();
  // A readable cross-project parent stays the current value without entering the candidates.
  expect(await sheet.findByText('Epic')).toBeInTheDocument();
  expect(sheet.queryByRole('combobox', { name: 'Belongs to' })).not.toBeInTheDocument();
  const list = await openPicker(sheet);
  expect(await within(list).findByText('Epic — Task features')).toBeInTheDocument();
  expect(within(list).queryByText('Epic — Other project')).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  fireEvent.change(await sheet.findByLabelText('Title'), { target: { value: 'A' } });
  saveEdit(sheet);
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(patchBody(0)).not.toHaveProperty('parentId');
  cleanup();
  queryClient.clear();
  currentTask = hiddenParentTask();
  mount();
  sheet = await openSheet();
  expect(await sheet.findByRole('combobox', { name: 'Belongs to' })).toHaveTextContent('None');
  fireEvent.change(await sheet.findByLabelText('Title'), { target: { value: 'B' } });
  saveEdit(sheet);
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(patchBody(1)).not.toHaveProperty('parentId');
});
it('shows parent status and title below the label row containing change and unlink', async () => {
  const renameOption: TaskRef = {
    id: sameProjectId,
    title: 'Programme',
    projectName: task.projectName,
  };
  currentTask = { ...task, parent: sameProjectParent };
  parentOptionsByProject = { [projectId]: [renameOption] };
  mount();
  const sheet = await openSheet();
  const link = await sheet.findByRole('button', { name: 'Epic' });
  expect(link.previousElementSibling).toHaveTextContent('Doing');
  const header = sheet.getByText('Belongs to').parentElement!;
  expect(
    within(header)
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label')),
  ).toEqual(['Change parent', 'Remove parent']);
  expect(header.contains(link)).toBe(false);
  expect(link.parentElement!.previousElementSibling).toBe(header);
  expect(sheet.queryByRole('combobox', { name: 'Belongs to' })).not.toBeInTheDocument();
  // The pencil reopens the same project-scoped directory.
  const list = await openPicker(sheet);
  expect(await within(list).findByText('Programme — Task features')).toBeInTheDocument();
  expect(
    fetcher.mock.calls.some(
      ([path]) => path === `/api/tasks/parent-options?taskId=${taskId}&projectId=${projectId}`,
    ),
  ).toBe(true);
  fireEvent.click(await within(list).findByText('Programme — Task features'));
  expect(await sheet.findByText('Programme')).toBeInTheDocument();
  expect(sheet.getByRole('button', { name: 'Change parent' })).toBeInTheDocument();
  // Picking only updates the draft: nothing is sent before Save.
  expect(writes()).toHaveLength(0);
});
it('removes the parent locally and sends parentId null only on an explicit Save', async () => {
  currentTask = { ...task, parent: parentRef };
  mount();
  const sheet = await openSheet();
  fireEvent.click(await sheet.findByRole('button', { name: 'Remove parent' }));
  expect(await sheet.findByRole('combobox', { name: 'Belongs to' })).toHaveTextContent('None');
  expect(writes()).toHaveLength(0);
  saveEdit(sheet);
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(patchBody(0)).toMatchObject({ parentId: null });
});
it('opens the assigned parent by id, keeping other params and saving nothing', async () => {
  currentTask = { ...task, parent: parentRef };
  mount(`?tab=tasks&filter=keep&task=${taskId}`);
  const sheet = await openSheet();
  fireEvent.click(await sheet.findByRole('button', { name: 'Epic' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${otherId}`),
  );
  expect(screen.getByLabelText('Location')).toHaveTextContent('filter=keep');
  expect(writes()).toHaveLength(0);
});
it('keeps an archived task parent readable but not editable', async () => {
  currentTask = { ...task, status: 'archived', parent: parentRef };
  mount(`?tab=tasks&task=${taskId}&statuses=archived`);
  const sheet = await openSheet();
  expect(await sheet.findByText('Epic')).toBeInTheDocument();
  expect(sheet.queryByRole('button', { name: 'Change parent' })).not.toBeInTheDocument();
  expect(sheet.queryByRole('button', { name: 'Remove parent' })).not.toBeInTheDocument();
  fireEvent.click(sheet.getByRole('button', { name: 'Epic' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${otherId}`),
  );
  expect(writes()).toHaveLength(0);
});
it('W3/W4 picks a same-project option or None, requesting taskId and projectId', async () => {
  parentOptionsByProject = {
    [projectId]: [
      sameProjectParent,
      ...Array.from({ length: 249 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`,
        title: `Task ${i}`,
        projectName: task.projectName,
      })),
    ],
  };
  // The unscoped directory is not a candidate source in the browser.
  parentOptions = [parentRef];
  mount();
  const sheet = await openSheet();
  let list = await openPicker(sheet);
  expect(
    fetcher.mock.calls.some(
      ([path]) => path === `/api/tasks/parent-options?taskId=${taskId}&projectId=${projectId}`,
    ),
  ).toBe(true);
  expect(await within(list).findByText('Epic — Task features')).toBeInTheDocument();
  expect(within(list).queryByText('Epic — Other project')).not.toBeInTheDocument();
  expect(within(list).getAllByRole('option')).toHaveLength(251);
  fireEvent.change(document.querySelector('[data-slot="popover-content"] input')!, {
    target: { value: 'epic' },
  });
  expect(within(list).getAllByRole('option')).toHaveLength(1);
  fireEvent.click(within(list).getByRole('option'));
  saveEdit(sheet);
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(patchBody(0)).toMatchObject({ parentId: sameProjectId });
  cleanup();
  queryClient.clear();
  currentTask = { ...task, parent: sameProjectParent };
  mount();
  list = await openPicker(await openSheet());
  fireEvent.click(await within(list).findByRole('option', { name: 'None' }));
  saveEdit(await openSheet());
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(patchBody(1)).toMatchObject({ parentId: null });
});
const scopeOf = (path: string | URL | Request) => new URL(String(path), 'http://test').searchParams;
it('scopes the candidate request to the edited task project and never mixes scopes', async () => {
  const otherProjectId = '00000000-0000-4000-8000-000000000077';
  parentOptionsByProject = {
    [projectId]: [sameProjectParent],
    [otherProjectId]: [
      { id: '00000000-0000-4000-8000-000000000078', title: 'Sibling', projectName: 'Child' },
    ],
  };
  mount();
  const first = await openPicker(await openSheet());
  expect(await within(first).findByText('Epic — Task features')).toBeInTheDocument();
  expect(within(first).queryByText('Sibling — Child')).not.toBeInTheDocument();
  expect(
    fetcher.mock.calls
      .filter(([path]) => String(path).startsWith('/api/tasks/parent-options'))
      .map(([path]) => [scopeOf(path).get('taskId'), scopeOf(path).get('projectId')]),
  ).toEqual([[taskId, projectId]]);
  // The same mounted cache serves another task's project without leaking the first rows.
  cleanup();
  // Only the task detail is dropped: the project-scoped option caches stay to prove separation.
  queryClient.removeQueries({ queryKey: ['tasks', 'detail'] });
  currentTask = { ...task, projectId: otherProjectId, projectName: 'Child' };
  mount();
  const second = await openPicker(await openSheet());
  expect(await within(second).findByText('Sibling — Child')).toBeInTheDocument();
  expect(within(second).queryByText('Epic — Task features')).not.toBeInTheDocument();
  expect(
    fetcher.mock.calls
      .filter(([path]) => String(path).startsWith('/api/tasks/parent-options'))
      .slice(-1)
      .map(([path]) => [scopeOf(path).get('taskId'), scopeOf(path).get('projectId')]),
  ).toEqual([[taskId, otherProjectId]]);
  expect(writes()).toHaveLength(0);
});
it('scopes create-draft candidates to the draft project without a taskId', async () => {
  parentOptionsByProject = { [projectId]: [sameProjectParent] };
  const sheet = await startDraft('Draft title');
  const list = await openPicker(within(sheet));
  expect(await within(list).findByText('Epic — Task features')).toBeInTheDocument();
  expect(
    fetcher.mock.calls.some(
      ([path]) => path === `/api/tasks/parent-options?projectId=${projectId}`,
    ),
  ).toBe(true);
  expect(writes()).toHaveLength(0);
});
it('scopes add-subtask candidates to the parent task project', async () => {
  const childProjectId = '00000000-0000-4000-8000-0000000000c1';
  currentTask = { ...task, projectId: childProjectId, projectName: 'Child' };
  parentOptionsByProject = {
    [childProjectId]: [
      { id: '00000000-0000-4000-8000-0000000000c2', title: 'Sibling', projectName: 'Child' },
    ],
    [projectId]: [sameProjectParent],
  };
  mount(`?tab=tasks&task=${taskId}`);
  fireEvent.click(await (await openSheet()).findByRole('button', { name: 'Add subtask' }));
  const sheet = await openSheet();
  expect(await sheet.findByText('New subtask')).toBeInTheDocument();
  expect(await sheet.findByText(task.title)).toBeInTheDocument();
  expect(sheet.queryByRole('combobox', { name: 'Belongs to' })).not.toBeInTheDocument();
  const list = await openPicker(sheet);
  expect(await within(list).findByText('Sibling — Child')).toBeInTheDocument();
  expect(within(list).queryByText('Epic — Task features')).not.toBeInTheDocument();
  expect(
    fetcher.mock.calls.some(
      ([path]) => path === `/api/tasks/parent-options?projectId=${childProjectId}`,
    ),
  ).toBe(true);
});
it('W5 read-only task shows the parent read-only, keeping only the open action', async () => {
  currentTask = { ...task, canWrite: false, parent: parentRef };
  mount(`?tab=tasks&task=${taskId}`, false);
  const sheet = await openSheet();
  expect(await sheet.findByText('Epic')).toBeInTheDocument();
  expect(sheet.queryByRole('button', { name: 'Change parent' })).not.toBeInTheDocument();
  expect(sheet.queryByRole('button', { name: 'Remove parent' })).not.toBeInTheDocument();
  expect(sheet.queryByRole('combobox', { name: 'Belongs to' })).not.toBeInTheDocument();
  fireEvent.click(sheet.getByRole('button', { name: 'Epic' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${otherId}`),
  );
  expect(writes()).toHaveLength(0);
  cleanup();
  queryClient.clear();
  currentTask = { ...task, canWrite: false, parent: null };
  mount(`?tab=tasks&task=${taskId}`, false);
  const empty = await openSheet();
  expect(await empty.findByText('None')).toBeInTheDocument();
  expect(empty.queryByRole('combobox', { name: 'Belongs to' })).not.toBeInTheDocument();
});
it('W6/W16 lists Depends on in server order and opens a subtask keeping other params', async () => {
  const a = '00000000-0000-4000-8000-000000000031';
  subtasks = [
    child(a, 'First sub', 'doing', 'Elsewhere'),
    child('00000000-0000-4000-8000-000000000032', 'Second sub', 'done'),
  ];
  mount(`?tab=tasks&filter=keep&task=${taskId}`);
  const sheet = await openSheet();
  const section = await sheet.findByRole('region', { name: 'Depends on' });
  const rows = await within(section).findAllByRole('listitem');
  expect(rows.map((r) => r.textContent)).toEqual(['DoingFirst subElsewhere', 'DoneSecond sub']);
  fireEvent.click(within(section).getByRole('button', { name: 'First sub' }));
  await waitFor(() => expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${a}`));
  expect(screen.getByLabelText('Location')).toHaveTextContent('filter=keep');
});
it('explains in Depends on that open subtasks replace the own estimate, showing both values', async () => {
  currentTask = {
    ...task,
    durationMinutes: 720,
    effort: { minutes: 360, unestimated: 0, ownIgnored: true },
  };
  subtasks = [child('00000000-0000-4000-8000-000000000033', 'Open sub', 'todo')];
  schedule = { ...schedule, effortMinutes: 360, criticalPathMinutes: 360, ignoredOwn: 1 };
  mount();
  const section = await (await openSheet()).findByRole('region', { name: 'Depends on' });
  expect(
    await within(section).findByText(
      "This task's own estimate (12 h) is not used while it has open subtasks: it is replaced by the effort aggregated from them (6 h).",
    ),
  ).toBeInTheDocument();
  // The task's own ignored estimate is explained above, not counted again in the totals.
  expect(
    await within(section).findByText('Total effort 6 h · Critical path 6 h'),
  ).toBeInTheDocument();
  expect(within(section).queryByText(/own estimate ignored/)).not.toBeInTheDocument();
});
it.each([
  ['counted', 720, { minutes: 720, unestimated: 0, ownIgnored: false }],
  ['missing', null, { minutes: 360, unestimated: 0, ownIgnored: false }],
] as const)(
  'says nothing about the own estimate when it is %s',
  async (_, durationMinutes, effort) => {
    currentTask = { ...task, durationMinutes, effort };
    mount();
    const section = await (await openSheet()).findByRole('region', { name: 'Depends on' });
    await within(section).findByText('No subtasks');
    expect(within(section).queryByText(/own estimate/)).not.toBeInTheDocument();
  },
);
it('W6 shows the empty state', async () => {
  mount();
  const section = await (await openSheet()).findByRole('region', { name: 'Depends on' });
  expect(await within(section).findByText('No subtasks')).toBeInTheDocument();
});
it('W7/W10 Add subtask on a clean form opens a draft, Create task creates it, Cancel returns', async () => {
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) =>
    path === `/api/projects/${projectId}/tasks` && init?.method === 'POST'
      ? reply(child('00000000-0000-4000-8000-000000000033', 'Sub', 'todo'), 201)
      : implementation(path, init),
  );
  mount();
  let sheet = await openSheet();
  fireEvent.click(await sheet.findByRole('button', { name: 'Add subtask' }));
  sheet = await openSheet();
  expect(await sheet.findByText('New subtask')).toBeInTheDocument();
  expect(await sheet.findByText(task.title)).toBeInTheDocument();
  expect(sheet.queryByRole('combobox', { name: 'Belongs to' })).not.toBeInTheDocument();
  expect(document.querySelectorAll('#task-form')).toHaveLength(1);
  expect(writes()).toHaveLength(0);
  fireEvent.click(sheet.getByRole('button', { name: 'Cancel' }));
  expect(
    await (await openSheet()).findByRole('button', { name: 'Add subtask' }),
  ).toBeInTheDocument();
  expect(writes()).toHaveLength(0);
  fireEvent.click((await openSheet()).getByRole('button', { name: 'Add subtask' }));
  sheet = await openSheet();
  fireEvent.change(await sheet.findByLabelText('Title'), { target: { value: 'Sub' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Create task' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]![1]?.body))).toMatchObject({
    title: 'Sub',
    parentId: taskId,
    assigneeId: memberId,
  });
  expect(
    await (await openSheet()).findByRole('button', { name: 'Add subtask' }),
  ).toBeInTheDocument();
});
it('drops a subtask draft when navigation closes the sheet before reopening the parent', async () => {
  const sheet = (id: string | null) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TaskSheet id={id} close={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(sheet(taskId));
  fireEvent.click(await (await openSheet()).findByRole('button', { name: 'Add subtask' }));
  expect(await screen.findByText('New subtask')).toBeInTheDocument();
  fireEvent.change((await openSheet()).getByLabelText('Title'), {
    target: { value: 'Discarded child draft' },
  });
  view.rerender(sheet(null));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  view.rerender(sheet(taskId));
  expect(await (await openSheet()).findByLabelText('Title')).toHaveValue(task.title);
  expect(screen.queryByText('New subtask')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('W8 Add subtask on a dirty form saves first with the saved title, or shows the error and opens no draft', async () => {
  patchFailures = [{ status: 409, code: 'CONFLICT' }];
  mount();
  let sheet = await openSheet();
  fireEvent.change(await sheet.findByLabelText('Title'), { target: { value: 'Renamed' } });
  fireEvent.click(sheet.getByRole('button', { name: 'Add subtask' }));
  expect(
    await sheet.findByText('This change conflicts with an existing record.'),
  ).toBeInTheDocument();
  expect(screen.queryByText('New subtask')).not.toBeInTheDocument();
  fireEvent.click(sheet.getByRole('button', { name: 'Add subtask' }));
  expect(await screen.findByText('New subtask')).toBeInTheDocument();
  expect(patches()).toHaveLength(2);
  sheet = await openSheet();
  expect(await sheet.findByText('Renamed')).toBeInTheDocument();
});
it('W9 dirty Add subtask with SUBTASKS_OPEN: cancel opens no draft; confirm retries and opens it', async () => {
  patchFailures = [
    { status: 409, code: 'SUBTASKS_OPEN' },
    { status: 409, code: 'SUBTASKS_OPEN' },
  ];
  mount();
  const sheet = await openSheet();
  await makeDone(sheet);
  fireEvent.click(sheet.getByRole('button', { name: 'Add subtask' }));
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(patches()).toHaveLength(1);
  expect(screen.queryByText('New subtask')).not.toBeInTheDocument();
  fireEvent.click(sheet.getByRole('button', { name: 'Add subtask' }));
  fireEvent.click(
    await within(await screen.findByRole('alertdialog')).findByRole('button', {
      name: 'Complete all',
    }),
  );
  expect(await screen.findByText('New subtask')).toBeInTheDocument();
  expect(patchBody(2)).toMatchObject({ status: 'done', completeSubtasks: true });
});
it('W11 hides Add subtask without project write', async () => {
  currentTask = { ...task, canWrite: true };
  mount(`?tab=tasks&task=${taskId}`, false);
  const sheet = await openSheet();
  await sheet.findByLabelText('Title');
  await waitFor(() =>
    expect(sheet.queryByRole('button', { name: 'Add subtask' })).not.toBeInTheDocument(),
  );
});
it('W12/W13 Save to done confirms generically; cancel keeps the form; forbidden shows in the dialog', async () => {
  patchFailures = [
    { status: 409, code: 'SUBTASKS_OPEN' },
    { status: 409, code: 'SUBTASKS_OPEN' },
    { status: 403, code: 'SUBTASKS_FORBIDDEN' },
  ];
  mount();
  const sheet = await openSheet();
  fireEvent.change(await sheet.findByLabelText('Title'), { target: { value: 'Keep me' } });
  await makeDone(sheet);
  saveEdit(sheet);
  let dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText('Complete subtasks too?')).toBeInTheDocument();
  expect(
    within(dialog).getByText(/Completing it also marks every one of them as done/),
  ).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(patches()).toHaveLength(1);
  expect(sheet.getByLabelText('Title')).toHaveValue('Keep me');
  expect(sheet.queryByText('This task has subtasks that are not done.')).not.toBeInTheDocument();
  saveEdit(sheet);
  dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Complete all' }));
  expect(
    await within(dialog).findByText(
      'You cannot change every subtask of this task, so nothing was changed.',
    ),
  ).toBeInTheDocument();
  expect(patchBody(2)).toMatchObject({ title: 'Keep me', status: 'done', completeSubtasks: true });
  expect(sheet.getByLabelText('Title')).toHaveValue('Keep me');
});
it('W14 inline status select: cancel keeps the server status, confirm retries', async () => {
  patchFailures = [
    { status: 409, code: 'SUBTASKS_OPEN' },
    { status: 409, code: 'SUBTASKS_OPEN' },
  ];
  mount('?tab=tasks');
  const select = async () => {
    fireEvent.click(await screen.findByRole('combobox', { name: `Status for ${task.title}` }));
    fireEvent.click(await screen.findByRole('option', { name: 'Done' }));
  };
  await select();
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
  );
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(patches()).toHaveLength(1);
  expect(screen.getByRole('combobox', { name: `Status for ${task.title}` })).toHaveTextContent(
    'To do',
  );
  await select();
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Complete all' }),
  );
  await waitFor(() => expect(patches()).toHaveLength(3));
  expect(patchBody(2)).toMatchObject({ status: 'done', completeSubtasks: true });
});

// --- Unsaved edits when closing the sheet ---
const sheetContent = () => document.querySelector<HTMLElement>('[data-slot="sheet-content"]')!;
const loadedSheet = async () => within(sheetContent()).findByLabelText('Title');
const discardButton = async () =>
  within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard changes' });
// Radix binds its outside-pointerdown listener one macrotask after the layer mounts and
// dialog layers defer the dismissal to the click that follows the press.
const dismissByOverlay = async () => {
  const overlay = document.querySelector('[data-slot="sheet-overlay"]')!;
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireEvent.pointerDown(overlay);
  fireEvent.click(overlay);
};
const editTitle = async (value: string) =>
  fireEvent.change(await loadedSheet(), { target: { value } });

it('asks before discarding edits on an overlay close and keeps the draft on cancel', async () => {
  mount();
  await screen.findByRole('dialog');
  await editTitle('Unsaved title');
  await dismissByOverlay();
  const dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText('Discard unsaved changes?')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(within(sheetContent()).getByLabelText('Title')).toHaveValue('Unsaved title');
  expect(writes()).toHaveLength(0);
  expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${taskId}`);
});
it('closes without saving once the discard is confirmed', async () => {
  mount();
  await screen.findByRole('dialog');
  await editTitle('Unsaved title');
  await dismissByOverlay();
  fireEvent.click(await discardButton());
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
  expect(screen.getByLabelText('Location')).not.toHaveTextContent('task=');
});
it('closes a clean sheet on an overlay click without asking', async () => {
  mount();
  await screen.findByRole('dialog');
  await dismissByOverlay();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Location')).not.toHaveTextContent('task=');
});
it('treats Escape like an overlay close: it asks when dirty and discards on confirm', async () => {
  mount();
  await screen.findByRole('dialog');
  await editTitle('Unsaved title');
  fireEvent.keyDown(document, { key: 'Escape' });
  const dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText('Discard unsaved changes?')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(within(sheetContent()).getByLabelText('Title')).toHaveValue('Unsaved title');
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(await discardButton());
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes()).toHaveLength(0);
});
it('closes after Save without asking', async () => {
  mount();
  await screen.findByRole('dialog');
  await editTitle('Saved title');
  fireEvent.click(within(sheetContent()).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(patches()).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(patchBody(0)).toMatchObject({ title: 'Saved title' });
});

// --- Archived tasks: read-only until restored ---
it('A1 shows an archived task read-only, with the status as the only control', async () => {
  currentTask = { ...task, status: 'archived', tags: ['kept'] };
  mount(`?tab=tasks&task=${taskId}&statuses=archived`);
  const sheet = await openSheet();
  expect(
    (await sheet.findByText('This task is archived. Restore it to edit it.')).closest(
      '[role="status"]',
    ),
  ).not.toBeNull();
  expect(sheet.queryByRole('button', { name: 'Edit description' })).not.toBeInTheDocument();
  expect(sheet.queryByLabelText('Description (Markdown)')).not.toBeInTheDocument();
  expect(sheet.getByRole('region', { name: 'Description preview' })).toHaveTextContent('Details');
  for (const label of ['Title', 'Assignee', 'Due date', 'Estimate (hours)'])
    expect(sheet.getByLabelText(label)).toBeDisabled();
  expect(sheet.getByLabelText('Status')).toBeEnabled();
  expect(sheet.queryByRole('combobox', { name: 'Belongs to' })).not.toBeInTheDocument();
  expect(sheet.queryByText('Access')).not.toBeInTheDocument();
  expect(sheet.queryByRole('button', { name: 'Add subtask' })).not.toBeInTheDocument();
  // Restoring is the only write left, so an unchanged archived task cannot save either.
  expect(sheet.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  fireEvent.submit(sheet.getByLabelText('Title').closest('form')!);
  expect(writes()).toHaveLength(0);
  expect(await sheet.findByText('Task discussion')).toBeInTheDocument();
  expect(sheet.getByRole('tab', { name: 'Notes (1)' })).toBeInTheDocument();
  expect(sheet.queryByLabelText('Write a note. Markdown is supported.')).not.toBeInTheDocument();
  const assets = await openAssets(screen.getByRole('dialog'));
  expect(await within(assets).findByText('Release PDF')).toBeInTheDocument();
  expect(within(assets).queryByLabelText('Upload files')).not.toBeInTheDocument();
  // The row shows the read-only marker and keeps only the status select enabled.
  expect(screen.getByText('read-only')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: `Assignee for ${task.title}`, hidden: true }),
  ).not.toBeInTheDocument();
  // The sheet is modal, so the list behind it is hidden from the accessibility tree.
  expect(
    screen.getByRole('combobox', { name: `Status for ${task.title}`, hidden: true }),
  ).toBeEnabled();
  expect(
    screen.queryByRole('button', { name: `Due date for ${task.title}`, hidden: true }),
  ).not.toBeInTheDocument();
});
it('A2 restores with a status-only save', async () => {
  currentTask = { ...task, status: 'archived' };
  mount(`?tab=tasks&task=${taskId}&statuses=archived`);
  const sheet = await openSheet();
  fireEvent.click(await sheet.findByLabelText('Status'));
  fireEvent.click(await screen.findByRole('option', { name: 'Doing' }));
  saveEdit(sheet);
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(patchBody(0)).toEqual({ status: 'doing' });
});
it('A3 archiving a parent always confirms; cancel sends nothing, confirm retries with archiveSubtasks', async () => {
  patchFailures = [
    { status: 409, code: 'SUBTASKS_ARCHIVE_REQUIRED' },
    { status: 409, code: 'SUBTASKS_ARCHIVE_REQUIRED' },
  ];
  const success = vi.spyOn(toast, 'success');
  mount('?tab=tasks');
  const archive = async () => {
    fireEvent.click(await screen.findByRole('combobox', { name: `Status for ${task.title}` }));
    fireEvent.click(await screen.findByRole('option', { name: 'Archived' }));
  };
  await archive();
  let dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText('Archive subtasks too?')).toBeInTheDocument();
  expect(
    within(dialog).getByText(/also archives all its subtasks, including completed ones/),
  ).toBeInTheDocument();
  expect(within(dialog).getByText(/does not restore its subtasks/)).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(patches()).toHaveLength(1);
  expect(success).not.toHaveBeenCalled();
  await archive();
  dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Archive all' }));
  await waitFor(() => expect(patches()).toHaveLength(3));
  expect(patchBody(2)).toEqual({ status: 'archived', archiveSubtasks: true });
  await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
  const [message, options] = success.mock.calls[0]!;
  expect(message).toBe('Task and its subtasks archived. Undo restores this task only.');
  // Undo restores the task itself to the status the client knew, with no cascade flag.
  const action = options?.action;
  if (!action || typeof action !== 'object' || !('onClick' in action)) throw new Error('No Undo');
  expect(action.label).toBe('Undo');
  action.onClick({} as never);
  await waitFor(() => expect(patches()).toHaveLength(4));
  expect(patchBody(3)).toEqual({ status: 'todo' });
});
it('A4 archiving a task without subtasks offers Undo without mentioning subtasks', async () => {
  const success = vi.spyOn(toast, 'success');
  mount('?tab=tasks');
  fireEvent.click(await screen.findByRole('combobox', { name: `Status for ${task.title}` }));
  fireEvent.click(await screen.findByRole('option', { name: 'Archived' }));
  await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
  expect(success.mock.calls[0]![0]).toBe('Task archived');
  expect(patchBody(0)).toEqual({ status: 'archived' });
});

// --- Read-only assignee confirmation (spec agent-task-default-access, W1-W9) ---
const token = `v1:${'a'.repeat(64)}`;
const readOnly = (details: Record<string, unknown> = {}) => ({
  status: 409,
  code: 'ASSIGNEE_READ_ONLY',
  details: { assigneeAccess: { canMakeEditable: true, precondition: token, ...details } },
});
const accessDialog = async () =>
  within(await screen.findByRole('alertdialog', { name: 'Make the task editable?' }));
const posts = () =>
  writes().filter(
    ([path, init]) => path === `/api/projects/${projectId}/tasks` && init?.method === 'POST',
  );
const postBody = (i: number) => JSON.parse(String(posts()[i]?.[1]?.body));
/** POST create answers with `failures` in order, then 201. */
function failCreates(...failures: ReturnType<typeof readOnly>[]) {
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) => {
    if (path !== `/api/projects/${projectId}/tasks` || init?.method !== 'POST')
      return implementation(path, init);
    const failure = failures.shift();
    return failure
      ? reply({ error: { code: failure.code, ...failure.details } }, failure.status)
      : reply(currentTask, 201);
  });
}
const pickAssignee = async (sheet: ReturnType<typeof within>) => {
  fireEvent.click(await sheet.findByLabelText('Assignee'));
  fireEvent.click(await screen.findByRole('option', { name: 'Second member' }));
};

it('W1/W3/W9 create: the non-destructive dialog opens; Yes sends the captured input once with the decision', async () => {
  failCreates(readOnly());
  const sheet = await startDraft('Draft title');
  fireEvent.click(within(sheet).getByRole('button', { name: 'Create task' }));
  const dialog = await accessDialog();
  expect(
    dialog.getByText(
      "The assignee will not be able to change this task's status. Do you want to make it editable?",
    ),
  ).toBeInTheDocument();
  expect(dialog.getByRole('button', { name: 'Yes' })).toHaveAttribute('data-variant', 'default');
  expect(dialog.getByRole('button', { name: 'No' })).toBeEnabled();
  expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  fireEvent.click(dialog.getByRole('button', { name: 'Yes' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${taskId}`),
  );
  expect(posts()).toHaveLength(2);
  expect(postBody(1)).toEqual({
    ...postBody(0),
    assigneeAccess: 'make-editable',
    accessPrecondition: token,
  });
  expect(postBody(0)).not.toHaveProperty('assigneeAccess');
});
it('W7 create: Cancel and Escape send nothing; a later save creates exactly one task', async () => {
  failCreates(readOnly(), readOnly());
  const sheet = await startDraft('Draft title');
  const save = () => fireEvent.click(within(sheet).getByRole('button', { name: 'Create task' }));
  save();
  fireEvent.click((await accessDialog()).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(within(sheet).getByLabelText('Title')).toHaveValue('Draft title');
  save();
  await screen.findByRole('alertdialog');
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(posts()).toHaveLength(2);
  // Escape closes only the confirmation: the draft sheet stays open (B1).
  expect(sheet.isConnected).toBe(true);
  expect(within(sheet).getByLabelText('Title')).toHaveValue('Draft title');
  save();
  await waitFor(() =>
    expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${taskId}`),
  );
  expect(posts()).toHaveLength(3);
  expect(postBody(2)).not.toHaveProperty('assigneeAccess');
});
it('W1/W3/W8 edit reassign: No sends one request with read-only and the token, and no toast', async () => {
  patchFailures = [readOnly()];
  const success = vi.spyOn(toast, 'success');
  mount();
  const sheet = await openSheet();
  await pickAssignee(sheet);
  saveEdit(sheet);
  fireEvent.click((await accessDialog()).getByRole('button', { name: 'No' }));
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(patchBody(0)).toMatchObject({ assigneeId: secondPerson.id });
  expect(patchBody(1)).toEqual({
    ...patchBody(0),
    assigneeAccess: 'read-only',
    accessPrecondition: token,
  });
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(success).not.toHaveBeenCalled();
});
it('W4 SUBTASKS_OPEN, Confirm, then ASSIGNEE_READ_ONLY: Yes sends the flag, the decision and the token together', async () => {
  patchFailures = [{ status: 409, code: 'SUBTASKS_OPEN' }, readOnly()];
  mount();
  const sheet = await openSheet();
  await makeDone(sheet);
  saveEdit(sheet);
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Complete all' }),
  );
  const dialog = await accessDialog();
  // The subtask dialog closed: only the access question is open.
  await waitFor(() => expect(screen.getAllByRole('alertdialog')).toHaveLength(1));
  fireEvent.click(dialog.getByRole('button', { name: 'Yes' }));
  await waitFor(() => expect(patches()).toHaveLength(3));
  expect(patchBody(2)).toEqual({
    ...patchBody(0),
    completeSubtasks: true,
    assigneeAccess: 'make-editable',
    accessPrecondition: token,
  });
});
it('W5 canMakeEditable false: Yes is disabled and the reason is shown; No still answers', async () => {
  patchFailures = [
    readOnly({ canMakeEditable: false, reason: 'ASSIGNEE_NOT_IN_ASSOCIATED_TEAMS' }),
  ];
  // Failure-only context: in-memory markers, reported only if this test fails or times out. The
  // request counts are captured at each step because afterEach clears the mock before the hook.
  const started = performance.now();
  const steps: string[] = [];
  const reached = (step: string) => {
    const [path, init] = fetcher.mock.calls.at(-1) ?? [];
    steps.push(
      `${step} +${Math.round(performance.now() - started)}ms calls=${fetcher.mock.calls.length} ` +
        `patches=${patches().length} last=${init?.method ?? 'GET'} ${String(path)}`,
    );
  };
  onTestFailed(() => {
    throw new Error(`W5 steps reached before the failure: ${steps.join(' | ') || 'none'}`);
  });
  mount();
  reached('mount');
  const sheet = await openSheet();
  reached('openSheet');
  await pickAssignee(sheet);
  reached('pickAssignee');
  saveEdit(sheet);
  reached('saveEdit');
  const dialog = await accessDialog();
  reached('accessDialog');
  expect(dialog.getByRole('button', { name: 'Yes' })).toBeDisabled();
  expect(
    dialog.getByText(
      'Yes is not available: the assignee is not in any team associated with this task.',
    ),
  ).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: 'Yes' }));
  expect(patches()).toHaveLength(1);
  fireEvent.click(dialog.getByRole('button', { name: 'No' }));
  reached('answerNo');
  await waitFor(() => expect(patches()).toHaveLength(2));
  reached('secondPatch');
  expect(patchBody(1)).toMatchObject({ assigneeAccess: 'read-only' });
});
it('W6 ACCESS_CHANGED closes the dialog, keeps the form values, shows the reload message, no retry', async () => {
  patchFailures = [readOnly(), { status: 409, code: 'ACCESS_CHANGED' }];
  mount();
  const sheet = await openSheet();
  fireEvent.change(await sheet.findByLabelText('Title'), { target: { value: 'Keep me' } });
  await pickAssignee(sheet);
  saveEdit(sheet);
  fireEvent.click((await accessDialog()).getByRole('button', { name: 'Yes' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(
    await sheet.findByText(
      'The task permissions changed meanwhile. Reload the permissions and try again; nothing was saved.',
    ),
  ).toBeInTheDocument();
  expect(sheet.getByLabelText('Title')).toHaveValue('Keep me');
  expect(sheet.getByLabelText('Assignee')).toHaveTextContent(secondPerson.name);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(patches()).toHaveLength(2);
});
it('W1 inline reassign in the tasks tab opens the access dialog and answers once', async () => {
  patchFailures = [readOnly()];
  mount('?tab=tasks');
  fireEvent.pointerDown(await screen.findByRole('button', { name: `Assignee for ${task.title}` }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole('menuitemradio', { name: /Second member/ }));
  fireEvent.click((await accessDialog()).getByRole('button', { name: 'No' }));
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(patchBody(0)).toEqual({ assigneeId: secondPerson.id });
  expect(patchBody(1)).toEqual({
    assigneeId: secondPerson.id,
    assigneeAccess: 'read-only',
    accessPrecondition: token,
  });
});
it('W1 subtask draft: the access dialog opens on create and Yes keeps the parent in the resend', async () => {
  failCreates(readOnly());
  mount();
  fireEvent.click(await (await openSheet()).findByRole('button', { name: 'Add subtask' }));
  const sheet = await openSheet();
  fireEvent.change(await sheet.findByLabelText('Title'), { target: { value: 'Sub' } });
  saveCreate(sheet);
  fireEvent.click((await accessDialog()).getByRole('button', { name: 'Yes' }));
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(postBody(0)).toMatchObject({ title: 'Sub', parentId: taskId });
  expect(postBody(1)).toEqual({
    ...postBody(0),
    assigneeAccess: 'make-editable',
    accessPrecondition: token,
  });
});

// --- B1: Escape on a save confirmation closes only that confirmation, never the sheet ---
const pressEscape = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
const alertOverlay = () => document.querySelector('[data-slot="alert-dialog-overlay"]')!;
/** Escape closes the access dialog only: the same sheet stays open and nothing more is sent. */
async function escapeKeepsSheet(sheet: HTMLElement, sent: () => unknown[], count: number) {
  await accessDialog();
  pressEscape();
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sheet.isConnected).toBe(true);
  expect(screen.getByRole('dialog')).toBe(sheet);
  expect(sent()).toHaveLength(count);
}
it('B1 quick-add draft: Escape and the overlay keep every typed value; a later save creates once', async () => {
  failCreates(readOnly(), readOnly(), readOnly());
  const sheet = await startDraft('Quick title');
  const form = within(sheet);
  fireEvent.change(form.getByLabelText('Title'), { target: { value: 'Edited title' } });
  fireEvent.change(form.getByLabelText('Description (Markdown)'), { target: { value: 'Body' } });
  fireEvent.change(form.getByLabelText('Due date'), { target: { value: '2030-05-06' } });
  await pickAssignee(form);
  const save = () => fireEvent.click(form.getByRole('button', { name: 'Create task' }));
  const expectValues = () => {
    expect(form.getByLabelText('Title')).toHaveValue('Edited title');
    expect(form.getByLabelText('Description (Markdown)')).toHaveValue('Body');
    expect(form.getByLabelText('Due date')).toHaveValue('2030-05-06');
    expect(form.getByLabelText('Assignee')).toHaveTextContent(secondPerson.name);
  };
  save();
  await escapeKeepsSheet(sheet, posts, 1);
  expectValues();
  // Twice in a row: the guard is released and taken again with the next confirmation.
  save();
  await escapeKeepsSheet(sheet, posts, 2);
  expectValues();
  save();
  const dialog = await accessDialog();
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireEvent.pointerDown(alertOverlay());
  fireEvent.click(alertOverlay());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.getByRole('alertdialog', { name: 'Make the task editable?' })).toBeInTheDocument();
  expect(sheet.isConnected).toBe(true);
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expectValues();
  expect(posts()).toHaveLength(3);
  save();
  await waitFor(() =>
    expect(screen.getByLabelText('Location')).toHaveTextContent(`task=${taskId}`),
  );
  expect(posts()).toHaveLength(4);
  expect(postBody(3)).toEqual(postBody(0));
  expect(postBody(0)).toMatchObject({
    title: 'Edited title',
    description: 'Body',
    dueDate: '2030-05-06',
    assigneeId: secondPerson.id,
  });
});
it('B1 plain draft from the project picker: Escape keeps the draft; No then creates exactly once', async () => {
  failCreates(readOnly(), readOnly());
  const implementation = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path, init) =>
    path === '/api/projects'
      ? reply({
          items: [
            {
              id: projectId,
              name: 'Release project',
              description: null,
              status: 'active',
              cover: null,
              parent: null,
              todoCount: 0,
              createdAt: task.createdAt,
              updatedAt: task.updatedAt,
            },
          ],
        })
      : implementation(path, init),
  );
  const created = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <NewTaskBar onCreated={created} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const picker = await screen.findByRole('combobox', { name: 'Project for the new task' });
  await waitFor(() => expect(picker).toBeEnabled());
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole('option', { name: 'Release project' }));
  fireEvent.change(screen.getByLabelText('New task title'), { target: { value: 'Plain title' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add task' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
  const sheet = await screen.findByRole('dialog');
  const form = within(sheet);
  await pickAssignee(form);
  const save = () => fireEvent.click(form.getByRole('button', { name: 'Create task' }));
  save();
  await escapeKeepsSheet(sheet, posts, 1);
  expect(form.getByLabelText('Title')).toHaveValue('Plain title');
  expect(form.getByLabelText('Assignee')).toHaveTextContent(secondPerson.name);
  save();
  fireEvent.click((await accessDialog()).getByRole('button', { name: 'No' }));
  await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
  expect(posts()).toHaveLength(3);
  expect(postBody(2)).toEqual({
    ...postBody(0),
    assigneeAccess: 'read-only',
    accessPrecondition: token,
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});
it('B1 subtask draft: Escape keeps the draft and its parent; after No the parent sheet closes normally', async () => {
  failCreates(readOnly(), readOnly());
  mount();
  fireEvent.click(await (await openSheet()).findByRole('button', { name: 'Add subtask' }));
  const sheet = sheetContent();
  const form = within(sheet);
  fireEvent.change(await form.findByLabelText('Title'), { target: { value: 'Sub draft' } });
  await pickAssignee(form);
  saveCreate(form);
  await escapeKeepsSheet(sheet, posts, 1);
  expect(form.getByText('New subtask')).toBeInTheDocument();
  expect(form.getByLabelText('Title')).toHaveValue('Sub draft');
  expect(form.getByLabelText('Assignee')).toHaveTextContent(secondPerson.name);
  expect(form.getByText(task.title)).toBeInTheDocument();
  saveCreate(form);
  fireEvent.click((await accessDialog()).getByRole('button', { name: 'No' }));
  await waitFor(() => expect(posts()).toHaveLength(3));
  expect(postBody(2)).toEqual({
    ...postBody(0),
    assigneeAccess: 'read-only',
    accessPrecondition: token,
  });
  expect(postBody(0)).toMatchObject({ title: 'Sub draft', parentId: taskId });
  // Back on the clean parent form, with no confirmation left, Escape closes the sheet again.
  await waitFor(() => expect(form.queryByText('New subtask')).not.toBeInTheDocument());
  pressEscape();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByLabelText('Location')).not.toHaveTextContent('task=');
});
it('B1 edit: Escape on a chained access confirmation keeps the dirty form; the discard prompt still applies', async () => {
  patchFailures = [{ status: 409, code: 'SUBTASKS_OPEN' }, readOnly()];
  mount();
  const sheet = await openSheet();
  await makeDone(sheet);
  await pickAssignee(sheet);
  saveEdit(sheet);
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Complete all' }),
  );
  await accessDialog();
  pressEscape();
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(patches()).toHaveLength(2);
  expect(sheet.getByLabelText('Assignee')).toHaveTextContent(secondPerson.name);
  // The confirmation is gone, so an intentional close asks before discarding the edit.
  pressEscape();
  expect(await discardButton()).toBeInTheDocument();
  expect(patches()).toHaveLength(2);
});
it('Save changes stays enabled after Cancel on the access question; the next Save changes answers No once', async () => {
  patchFailures = [readOnly(), readOnly()];
  mount();
  const sheet = await openSheet();
  await pickAssignee(sheet);
  saveEdit(sheet);
  fireEvent.click((await accessDialog()).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  // Cancel saved nothing, so the edit still counts as unsaved.
  expect(patches()).toHaveLength(1);
  expect(sheet.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  saveEdit(sheet);
  fireEvent.click((await accessDialog()).getByRole('button', { name: 'No' }));
  await waitFor(() => expect(patches()).toHaveLength(3));
  expect(patchBody(2)).toEqual({
    ...patchBody(0),
    assigneeAccess: 'read-only',
    accessPrecondition: token,
  });
});
// --- L1: one Escape dismisses the access question that follows "Complete subtasks too?" ---
/** Like the real CSS, a closing alert dialog stays mounted for its exit animation until it ends. */
function keepExitingAlertDialogs() {
  const computed = window.getComputedStyle.bind(window);
  const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = computed(element, pseudo);
    if (element.getAttribute('data-slot') !== 'alert-dialog-content') return style;
    const exiting = () => element.getAttribute('data-state') === 'closed';
    return new Proxy(style, {
      get: (target, key) => {
        if (key === 'animationName') return exiting() ? 'exit' : 'enter';
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  });
  onTestFinished(() => spy.mockRestore());
  return () =>
    act(() => {
      for (const content of document.querySelectorAll('[data-slot="alert-dialog-content"]')) {
        if (content.getAttribute('data-state') !== 'closed') continue;
        content.dispatchEvent(Object.assign(new Event('animationend'), { animationName: 'exit' }));
      }
    });
}
it('L1 chain: one Escape while the subtasks dialog exits closes the access question; the dirty form stays and nothing is sent', async () => {
  patchFailures = [
    { status: 409, code: 'SUBTASKS_OPEN' },
    readOnly(),
    { status: 409, code: 'SUBTASKS_OPEN' },
    readOnly(),
  ];
  const finishExits = keepExitingAlertDialogs();
  mount();
  const sheet = await openSheet();
  await makeDone(sheet);
  await pickAssignee(sheet);
  const chainToAccess = async () => {
    saveEdit(sheet);
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Complete all' }),
    );
  };
  // The earliest Escape: as soon as the access question is in the page, while the closing
  // subtasks dialog still holds Radix's Escape listener and the new one has not registered yet.
  const access = () => screen.queryByRole('alertdialog', { name: 'Make the task editable?' });
  let escapes = 0;
  const observer = new MutationObserver(() => {
    if (escapes || !access()) return;
    escapes++;
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
  observer.observe(document.body, { childList: true, subtree: true });
  await chainToAccess();
  await waitFor(() => expect(escapes).toBe(1));
  observer.disconnect();
  await waitFor(() => expect(access()).toHaveAttribute('data-state', 'closed'));
  finishExits();
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(escapes).toBe(1);
  expect(screen.getByRole('dialog')).toBe(sheetContent());
  expect(sheet.getByLabelText('Status')).toHaveTextContent('Done');
  expect(sheet.getByLabelText('Assignee')).toHaveTextContent(secondPerson.name);
  expect(patches()).toHaveLength(2);
  // The cancelled answer is dropped: the next save asks again from the start, then No sends once.
  await chainToAccess();
  finishExits();
  fireEvent.click((await accessDialog()).getByRole('button', { name: 'No' }));
  await waitFor(() => expect(patches()).toHaveLength(5));
  expect(patchBody(2)).toEqual(patchBody(0));
  expect(patchBody(4)).toEqual({
    ...patchBody(0),
    completeSubtasks: true,
    assigneeAccess: 'read-only',
    accessPrecondition: token,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(patches()).toHaveLength(5);
});

// --- P6b: nested asset dialogs keep the Sheet and its dirty draft ---
it('P6b: Escape in the asset details closes only that dialog and keeps the dirty draft', async () => {
  mount();
  const sheet = await screen.findByRole('dialog');
  const title = await within(sheet).findByLabelText('Title');
  fireEvent.change(title, { target: { value: 'Dirty draft kept' } });
  const assets = await openAssets(sheet);
  fireEvent.click(await within(assets).findByRole('button', { name: 'Release PDF' }));
  const details = await screen.findByRole('dialog', { name: 'Release PDF' });
  expect(details).toBeInTheDocument();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Release PDF' })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(within(sheet).getByLabelText('Title')).toHaveValue('Dirty draft kept');
  expect(writes()).toHaveLength(0);
});
it('P6b: Detach from task in the task context detaches through the link endpoint', async () => {
  attachedAsset = { ...link, canDetach: true };
  mount();
  const sheet = await screen.findByRole('dialog');
  const assets = await openAssets(sheet);
  fireEvent.click(await within(assets).findByRole('button', { name: 'Release PDF' }));
  const details = await screen.findByRole('dialog', { name: 'Release PDF' });
  fireEvent.click(within(details).getByRole('button', { name: 'Detach from task' }));
  const confirm = await screen.findByRole('alertdialog');
  expect(
    within(confirm).getByText('The asset stays in its project with the same tags and permissions.'),
  ).toBeInTheDocument();
  fireEvent.click(within(confirm).getByRole('button', { name: 'Detach from task' }));
  await waitFor(() =>
    expect(writes().map(([path, init]) => [path, init?.method])).toEqual([
      [`/api/project-assets/${linkId}`, 'DELETE'],
    ]),
  );
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});
