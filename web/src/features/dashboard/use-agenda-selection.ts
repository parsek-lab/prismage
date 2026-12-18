import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  AGENDA_FIRST_WEEK,
  AGENDA_LAST_WEEK,
  addDays,
  compareIsoDate,
  weekStart,
  type IsoDate,
} from './agenda-dates';

export type AgendaSelection = {
  /** A Monday. */
  weekStart: IsoDate;
  /** Within `[weekStart, weekStart + 6]`. */
  day: IsoDate;
  /** The selected agenda task, or `null`. */
  taskId: string | null;
  followsToday: boolean;
};

export type AgendaAction =
  | { type: 'previous' | 'next' | 'thisWeek' }
  | { type: 'day'; day: IsoDate }
  | { type: 'goto'; date: IsoDate }
  | { type: 'show'; date: IsoDate; taskId: string }
  | { type: 'today'; today: IsoDate };

export type AgendaScroll = {
  target: 'day' | 'task';
  id: string;
  seq: number;
};

/**
 * The week of `day`, which must be inside the agenda range. A day whose week is outside it (an ISO
 * year 0000 date, which no stored due date can be) throws instead of being clamped.
 */
function agendaWeekOf(day: IsoDate): IsoDate {
  const start = weekStart(day);
  if (compareIsoDate(start, AGENDA_FIRST_WEEK) < 0 || compareIsoDate(start, AGENDA_LAST_WEEK) > 0)
    throw new RangeError(`Date outside the agenda range: ${day}`);
  return start;
}

/** Selection transitions; explicit day navigation on the strip sends a `day` action. */
export function agendaReducer(
  state: AgendaSelection,
  action: AgendaAction,
  today: IsoDate,
): AgendaSelection {
  switch (action.type) {
    case 'previous':
    case 'next': {
      // The ends of the agenda range are no-ops; phase 2 disables the controls there.
      if (action.type === 'previous' && state.weekStart === AGENDA_FIRST_WEEK) return state;
      if (action.type === 'next' && state.weekStart === AGENDA_LAST_WEEK) return state;
      const start = addDays(state.weekStart, action.type === 'previous' ? -7 : 7);
      const inWeek =
        compareIsoDate(today, start) >= 0 && compareIsoDate(today, addDays(start, 6)) <= 0;
      return {
        weekStart: start,
        day: inWeek ? today : start,
        taskId: state.taskId,
        followsToday: false,
      };
    }
    case 'thisWeek':
      return {
        weekStart: agendaWeekOf(today),
        day: today,
        taskId: state.taskId,
        followsToday: true,
      };
    case 'day':
      // A single-choice group reports the re-clicked item as '' instead of a day.
      if (action.day === '') return state;
      return { ...state, day: action.day, followsToday: false };
    case 'goto':
      // A day picked on the month grid: its week and day, keeping the shown task.
      return {
        weekStart: agendaWeekOf(action.date),
        day: action.date,
        taskId: state.taskId,
        followsToday: false,
      };
    case 'show':
      return {
        weekStart: agendaWeekOf(action.date),
        day: action.date,
        taskId: action.taskId,
        followsToday: false,
      };
    case 'today':
      if (!state.followsToday) return state;
      return {
        weekStart: agendaWeekOf(action.today),
        day: action.today,
        taskId: state.taskId,
        followsToday: true,
      };
  }
}

/**
 * The agenda's local selection state. Week and day navigation sends no request. A scroll request is
 * set only by an explicit strip day and by "show in agenda"; mount, refetch and a day rollover never
 * scroll, and `seq` lets the same target be requested again.
 */
export function useAgendaSelection(today: IsoDate): {
  selection: AgendaSelection;
  dispatch(action: AgendaAction): void;
  scroll: AgendaScroll | null;
} {
  const [selection, dispatch] = useReducer(
    (state: AgendaSelection, action: AgendaAction) => agendaReducer(state, action, today),
    today,
    (start) => ({ weekStart: agendaWeekOf(start), day: start, taskId: null, followsToday: true }),
  );
  const [scroll, setScroll] = useState<AgendaScroll | null>(null);
  const sequence = useRef(0);
  const seenToday = useRef(today);

  useEffect(() => {
    if (seenToday.current === today) return;
    seenToday.current = today;
    dispatch({ type: 'today', today });
  }, [today]);

  const send = useCallback((action: AgendaAction) => {
    if ((action.type === 'day' && action.day !== '') || action.type === 'goto') {
      sequence.current += 1;
      setScroll({
        target: 'day',
        id: action.type === 'goto' ? action.date : action.day,
        seq: sequence.current,
      });
    } else if (action.type === 'show') {
      sequence.current += 1;
      setScroll({ target: 'task', id: action.taskId, seq: sequence.current });
    }
    dispatch(action);
  }, []);

  return { selection, dispatch: send, scroll };
}
