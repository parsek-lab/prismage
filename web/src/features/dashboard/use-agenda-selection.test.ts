import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AGENDA_FIRST_WEEK, AGENDA_LAST_WEEK } from './agenda-dates';
import { agendaReducer, useAgendaSelection, type AgendaSelection } from './use-agenda-selection';

afterEach(() => {
  cleanup();
});

const TODAY = '2026-11-18';

function mount(today = TODAY) {
  return renderHook(({ current }: { current: string }) => useAgendaSelection(current), {
    initialProps: { current: today },
  });
}

it('mounts on the current week and today', () => {
  const { result } = mount();
  expect(result.current.selection).toEqual({
    weekStart: '2026-11-16',
    day: TODAY,
    taskId: null,
    followsToday: true,
  });
  expect(result.current.scroll).toBeNull();
});

it('moves previous and next to a Monday, keeping the task and leaving today', () => {
  const { result } = mount();
  act(() => {
    result.current.dispatch({ type: 'show', date: TODAY, taskId: 'task-1' });
  });
  act(() => {
    result.current.dispatch({ type: 'next' });
  });
  expect(result.current.selection).toEqual({
    weekStart: '2026-11-23',
    day: '2026-11-23',
    taskId: 'task-1',
    followsToday: false,
  });
  act(() => {
    result.current.dispatch({ type: 'previous' });
  });
  expect(result.current.selection).toEqual({
    weekStart: '2026-11-16',
    day: TODAY,
    taskId: 'task-1',
    followsToday: false,
  });
});

it('navigates across a year boundary and a leap February', () => {
  const yearEnd = mount('2026-12-31');
  expect(yearEnd.result.current.selection.weekStart).toBe('2026-12-28');
  act(() => {
    yearEnd.result.current.dispatch({ type: 'next' });
  });
  expect(yearEnd.result.current.selection).toEqual({
    weekStart: '2027-01-04',
    day: '2027-01-04',
    taskId: null,
    followsToday: false,
  });

  const leap = mount('2028-02-29');
  expect(leap.result.current.selection.weekStart).toBe('2028-02-28');
  act(() => {
    leap.result.current.dispatch({ type: 'next' });
  });
  expect(leap.result.current.selection.weekStart).toBe('2028-03-06');
  act(() => {
    leap.result.current.dispatch({ type: 'previous' });
  });
  expect(leap.result.current.selection.day).toBe('2028-02-29');
});

it('restores today and follows it without dropping the shown task', () => {
  const { result } = mount();
  act(() => {
    result.current.dispatch({ type: 'show', date: TODAY, taskId: 'task-1' });
  });
  act(() => {
    result.current.dispatch({ type: 'next' });
  });
  act(() => {
    result.current.dispatch({ type: 'thisWeek' });
  });
  expect(result.current.selection).toEqual({
    weekStart: '2026-11-16',
    day: TODAY,
    taskId: 'task-1',
    followsToday: true,
  });
});

it('ignores an empty day from re-clicking the selected strip item', () => {
  const { result } = mount();
  const before = result.current.selection;
  act(() => {
    result.current.dispatch({ type: 'day', day: '' });
  });
  expect(result.current.selection).toEqual(before);
  expect(result.current.scroll).toBeNull();
});

it('selects a day, keeping the task and leaving today', () => {
  const { result } = mount();
  act(() => {
    result.current.dispatch({ type: 'show', date: TODAY, taskId: 'task-1' });
  });
  act(() => {
    result.current.dispatch({ type: 'day', day: '2026-11-20' });
  });
  expect(result.current.selection).toEqual({
    weekStart: '2026-11-16',
    day: '2026-11-20',
    taskId: 'task-1',
    followsToday: false,
  });
});

it('shows a dated task from a notification and scrolls to it', () => {
  const { result } = mount();
  act(() => {
    result.current.dispatch({ type: 'show', date: '2026-12-02', taskId: 'task-9' });
  });
  expect(result.current.selection).toEqual({
    weekStart: '2026-11-30',
    day: '2026-12-02',
    taskId: 'task-9',
    followsToday: false,
  });
  expect(result.current.scroll).toEqual({ target: 'task', id: 'task-9', seq: 1 });
});

it('sets a scroll request only for an explicit day or show', () => {
  const { result, rerender } = mount();
  for (const action of [
    { type: 'next' as const },
    { type: 'previous' as const },
    { type: 'thisWeek' as const },
    { type: 'today' as const, today: '2026-11-19' },
  ]) {
    act(() => {
      result.current.dispatch(action);
    });
    expect(result.current.scroll).toBeNull();
  }
  rerender({ current: '2026-11-20' });
  expect(result.current.scroll).toBeNull();
  expect(result.current.selection.day).toBe('2026-11-20');

  act(() => {
    result.current.dispatch({ type: 'day', day: '2026-11-21' });
  });
  expect(result.current.scroll).toEqual({ target: 'day', id: '2026-11-21', seq: 1 });

  act(() => {
    result.current.dispatch({ type: 'show', date: '2026-11-30', taskId: 'task-2' });
  });
  expect(result.current.scroll).toEqual({ target: 'task', id: 'task-2', seq: 2 });

  act(() => {
    result.current.dispatch({ type: 'day', day: '2026-12-01' });
  });
  expect(result.current.scroll).toEqual({ target: 'day', id: '2026-12-01', seq: 3 });
});

it('rolls over with and without following today', () => {
  const following = mount();
  following.rerender({ current: '2026-11-19' });
  expect(following.result.current.selection).toEqual({
    weekStart: '2026-11-16',
    day: '2026-11-19',
    taskId: null,
    followsToday: true,
  });
  following.rerender({ current: '2026-11-24' });
  expect(following.result.current.selection).toEqual({
    weekStart: '2026-11-23',
    day: '2026-11-24',
    taskId: null,
    followsToday: true,
  });

  const browsing = mount();
  act(() => {
    browsing.result.current.dispatch({ type: 'next' });
  });
  act(() => {
    browsing.result.current.dispatch({ type: 'day', day: '2026-11-25' });
  });
  browsing.rerender({ current: '2026-11-19' });
  expect(browsing.result.current.selection).toEqual({
    weekStart: '2026-11-23',
    day: '2026-11-25',
    taskId: null,
    followsToday: false,
  });
});

it('keeps state on an unchanged today prop and on re-renders', () => {
  const { result, rerender } = mount();
  act(() => {
    result.current.dispatch({ type: 'day', day: '2026-11-17' });
  });
  const selection = result.current.selection;
  rerender({ current: TODAY });
  rerender({ current: TODAY });
  expect(result.current.selection).toEqual(selection);
  expect(result.current.scroll).toEqual({ target: 'day', id: '2026-11-17', seq: 1 });
});

it('sends no request or write while navigating', () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  const { result } = mount();
  act(() => {
    result.current.dispatch({ type: 'next' });
  });
  act(() => {
    result.current.dispatch({ type: 'day', day: '2026-11-24' });
  });
  act(() => {
    result.current.dispatch({ type: 'thisWeek' });
  });
  expect(fetchSpy).not.toHaveBeenCalled();
});

const atLastWeek: AgendaSelection = {
  weekStart: AGENDA_LAST_WEEK,
  day: '9999-12-31',
  taskId: null,
  followsToday: false,
};

const atFirstWeek: AgendaSelection = {
  weekStart: AGENDA_FIRST_WEEK,
  day: AGENDA_FIRST_WEEK,
  taskId: null,
  followsToday: false,
};

it('S8: previous and next are no-ops at the ends of the agenda range', () => {
  expect(agendaReducer(atLastWeek, { type: 'next' }, TODAY)).toBe(atLastWeek);
  expect(agendaReducer(atFirstWeek, { type: 'previous' }, TODAY)).toBe(atFirstWeek);
});

it('S8: next reaches the last week, following today only when it is inside', () => {
  const beforeLast: AgendaSelection = {
    weekStart: '9999-12-20',
    day: '9999-12-22',
    taskId: null,
    followsToday: false,
  };
  expect(agendaReducer(beforeLast, { type: 'next' }, TODAY)).toEqual({
    weekStart: AGENDA_LAST_WEEK,
    day: AGENDA_LAST_WEEK,
    taskId: null,
    followsToday: false,
  });
  expect(agendaReducer(beforeLast, { type: 'next' }, '9999-12-29')).toEqual({
    weekStart: AGENDA_LAST_WEEK,
    day: '9999-12-29',
    taskId: null,
    followsToday: false,
  });
});

it('S9: shows the first and last storable days, and rejects a week outside the range', () => {
  expect(
    agendaReducer(atFirstWeek, { type: 'show', date: '9999-12-31', taskId: 'task-9' }, TODAY),
  ).toEqual({
    weekStart: AGENDA_LAST_WEEK,
    day: '9999-12-31',
    taskId: 'task-9',
    followsToday: false,
  });
  expect(
    agendaReducer(atLastWeek, { type: 'show', date: '0001-01-03', taskId: 'task-9' }, TODAY),
  ).toEqual({
    weekStart: AGENDA_FIRST_WEEK,
    day: '0001-01-03',
    taskId: 'task-9',
    followsToday: false,
  });
  expect(() =>
    agendaReducer(atLastWeek, { type: 'show', date: '0000-06-15', taskId: 'task-9' }, TODAY),
  ).toThrow('Date outside the agenda range: 0000-06-15');
});

it('S10: rejects a today outside the agenda range on mount and on this week', () => {
  const previous = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => mount('0000-06-15')).toThrow('Date outside the agenda range: 0000-06-15');
  expect(() => agendaReducer(atLastWeek, { type: 'thisWeek' }, '0000-06-15')).toThrow(
    'Date outside the agenda range: 0000-06-15',
  );
  const following: AgendaSelection = { ...atLastWeek, followsToday: true };
  expect(() =>
    agendaReducer(following, { type: 'today', today: '0000-06-15' }, '0000-06-15'),
  ).toThrow('Date outside the agenda range: 0000-06-15');
  previous.mockRestore();
});

it('S9: the hook shows a last-week day and keeps the range bounds', () => {
  const { result } = mount();
  act(() => {
    result.current.dispatch({ type: 'show', date: '9999-12-31', taskId: 'task-9' });
  });
  expect(result.current.selection).toEqual({
    weekStart: AGENDA_LAST_WEEK,
    day: '9999-12-31',
    taskId: 'task-9',
    followsToday: false,
  });
  const atEnd = result.current.selection;
  act(() => {
    result.current.dispatch({ type: 'next' });
  });
  expect(result.current.selection).toBe(atEnd);
});

it('goto moves to the week and day of a picked date, keeps the shown task and scrolls to the day', () => {
  const { result } = mount();
  act(() => {
    result.current.dispatch({ type: 'show', date: TODAY, taskId: 'task-1' });
  });
  act(() => {
    result.current.dispatch({ type: 'goto', date: '2026-12-10' });
  });
  expect(result.current.selection).toEqual({
    weekStart: '2026-12-07',
    day: '2026-12-10',
    taskId: 'task-1',
    followsToday: false,
  });
  expect(result.current.scroll).toEqual({ target: 'day', id: '2026-12-10', seq: 2 });
});
