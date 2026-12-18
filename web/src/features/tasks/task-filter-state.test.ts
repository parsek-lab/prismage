import { expect, it } from 'vitest';
import {
  changeTaskFilters,
  clearTaskFilters,
  hasTaskFilters,
  panelChips,
  readTaskFilters,
  statusesParam,
} from './task-filter-state';

const project = '00000000-0000-4000-8000-000000000001';
const user = '00000000-0000-4000-8000-000000000002';

it('defaults to assigned to me, normalizes invalid input and limits literal search', () => {
  expect(readTaskFilters(new URLSearchParams())).toMatchObject({ assignee: 'me' });
  const filters = readTaskFilters(
    new URLSearchParams({
      assignee: 'invalid',
      assigneeId: user,
      q: '  %_' + 'x'.repeat(120),
      project: 'invalid',
    }),
  );
  expect(filters.assigneeId).toBeUndefined();
  expect(filters.projectId).toBeUndefined();
  expect(filters.q).toHaveLength(100);
  expect(filters.q?.startsWith('%_')).toBe(true);
});

it('restores global and project scope without replacing the root project boundary', () => {
  const params = new URLSearchParams({
    assignee: 'all',
    assigneeId: user,
    project,
    taskProject: project,
    showDone: 'true',
    q: '  release  ',
  });
  expect(readTaskFilters(params)).toMatchObject({
    assignee: 'all',
    assigneeId: user,
    projectId: project,
    taskProjectId: undefined,
    q: 'release',
    statuses: ['todo', 'doing', 'done'],
  });
  expect(readTaskFilters(params, project, true)).toMatchObject({
    projectId: undefined,
    taskProjectId: project,
  });
  expect(readTaskFilters(params, project).taskProjectId).toBeUndefined();
});

it('supports unassigned but never combines an assignee id with me', () => {
  expect(
    readTaskFilters(new URLSearchParams('assignee=all&assigneeId=unassigned')).assigneeId,
  ).toBe('unassigned');
  expect(
    readTaskFilters(new URLSearchParams(`assignee=me&assigneeId=${user}`)).assigneeId,
  ).toBeUndefined();
});

it('ignores a legacy status filter in the URL instead of throwing or narrowing the list', () => {
  expect(readTaskFilters(new URLSearchParams('status=done'))).toMatchObject({
    assignee: 'me',
    statuses: undefined,
  });
  expect(Object.keys(readTaskFilters(new URLSearchParams('status=doing'))).includes('status')).toBe(
    false,
  );
  // A legacy `hideDone=true` link still means the default: done tasks stay hidden.
  expect(
    readTaskFilters(new URLSearchParams('status=done&hideDone=true')).statuses,
  ).toBeUndefined();
  expect(
    changeTaskFilters(new URLSearchParams('status=done&hideDone=true'), {
      q: 'release',
    }).toString(),
  ).toBe('q=release');
});

it('preserves navigation and makes Clear reset the whole readable scope, not just me', () => {
  const original = new URLSearchParams(
    `tab=tasks&task=linked&children=true&q=release&status=doing&showDone=true&statuses=done&project=${project}&taskProject=${project}&assignee=all&assigneeId=${user}`,
  );
  const changed = changeTaskFilters(original, { q: 'new' });
  expect(changed.get('task')).toBe('linked');
  expect(original.get('q')).toBe('release');
  const cleared = clearTaskFilters(original);
  expect(cleared.toString()).toBe('tab=tasks&task=linked&children=true&assignee=all');
  expect(hasTaskFilters(readTaskFilters(cleared))).toBe(false);
  expect(hasTaskFilters(readTaskFilters(new URLSearchParams()))).toBe(true);
});

const statuses = (query: string) => readTaskFilters(new URLSearchParams(query)).statuses;

it('reads statuses canonically and tolerates junk', () => {
  expect(statuses('')).toBeUndefined();
  expect(statuses('statuses=')).toBeUndefined();
  expect(statuses('statuses=nope,,')).toBeUndefined();
  expect(statuses('statuses=archived,todo,todo,nope')).toEqual(['todo', 'archived']);
  expect(statuses('statuses=doing,todo')).toEqual(['todo', 'doing']);
  expect(statuses('statuses=blocked,doing,todo')).toBeUndefined();
  expect(statuses('statuses=done')).toEqual(['done']);
  // `showDone=true` is the legacy Show done switch; an explicit list beats it.
  expect(statuses('showDone=true')).toEqual(['todo', 'doing', 'done']);
  expect(statuses('showDone=true&statuses=archived')).toEqual(['archived']);
  expect(statuses('showDone=true&statuses=nope')).toEqual(['todo', 'doing', 'done']);
  expect(statuses('showDone=false&hideDone=false&status=done')).toBeUndefined();
});

it('writes statuses only when they differ from the default', () => {
  expect(statusesParam()).toBeNull();
  expect(statusesParam(['todo', 'doing', 'blocked'])).toBeNull();
  expect(statusesParam(['blocked', 'doing', 'todo'])).toBeNull();
  // An explicit To do + Doing link stays exactly that: the default now also shows Blocked.
  expect(statusesParam(['doing', 'todo'])).toBe('todo,doing');
  expect(statusesParam(['archived', 'todo'])).toBe('todo,archived');
  expect(statusesParam(['todo', 'doing', 'blocked', 'done', 'archived'])).toBe(
    'todo,doing,blocked,done,archived',
  );
});

it('migrates a legacy showDone link on the next change and drops it on Clear', () => {
  expect(changeTaskFilters(new URLSearchParams('showDone=true&q=a'), { q: 'b' }).toString()).toBe(
    'q=b&statuses=todo%2Cdoing%2Cdone',
  );
  // An explicit list is kept; the patch can reset it.
  expect(
    changeTaskFilters(new URLSearchParams('showDone=true&statuses=done'), { q: 'b' }).toString(),
  ).toBe('statuses=done&q=b');
  expect(
    changeTaskFilters(new URLSearchParams('showDone=true'), { statuses: null }).toString(),
  ).toBe('');
  const cleared = clearTaskFilters(
    new URLSearchParams('showDone=true&statuses=done&hideDone=true'),
  );
  expect(cleared.toString()).toBe('assignee=all');
  expect(statuses(cleared.toString())).toBeUndefined();
});

it('counts a non-default status list as an active filter', () => {
  expect(hasTaskFilters(readTaskFilters(new URLSearchParams('assignee=all&statuses=done')))).toBe(
    true,
  );
  expect(hasTaskFilters(readTaskFilters(new URLSearchParams('assignee=all')))).toBe(false);
});

it('derives one chip per panel value, in order, with placeholders while names load', () => {
  const options = {
    projects: [{ id: project, name: 'Atlas' }],
    assignees: [{ id: user, name: null, email: 'mara@example.com' }],
  } as Parameters<typeof panelChips>[1];
  const read = (query: string) => readTaskFilters(new URLSearchParams(query));
  expect(panelChips(read(''))).toEqual([{ kind: 'assignee', value: '', special: 'me' }]);
  expect(panelChips(read('assignee=all'))).toEqual([]);
  expect(panelChips(read('assignee=all&statuses=done&q=x'))).toEqual([]);
  expect(
    panelChips(
      read(`assignee=all&assigneeId=${user}&project=${project}&tags=b,a&statuses=done`),
      options,
    ),
  ).toEqual([
    { kind: 'project', value: 'Atlas' },
    { kind: 'assignee', value: 'mara@example.com' },
    { kind: 'tag', value: 'b' },
    { kind: 'tag', value: 'a' },
  ]);
  expect(panelChips(read(`assignee=all&assigneeId=${user}&project=${project}`))).toEqual([
    { kind: 'project', value: '…' },
    { kind: 'assignee', value: '…' },
  ]);
  expect(panelChips(read('assignee=all&assigneeId=unassigned'))).toEqual([
    { kind: 'assignee', value: '', special: 'unassigned' },
  ]);
});
