import { expect, it } from 'vitest';
import type { Task } from 'shared';
import { AGENDA_FIRST_WEEK, AGENDA_LAST_WEEK, addDays, weekStart } from './agenda-dates';
import { buildAgenda, type Agenda, type AgendaGroupKind } from './agenda-model';
import { uid } from '@/test/http';

let sequence = 0;

function task(over: Partial<Task> = {}): Task {
  sequence += 1;
  return {
    id: uid(1000 + sequence),
    projectId: uid(301),
    projectName: 'Alpha',
    title: 'Fix export',
    status: 'todo',
    assignee: null,
    dueDate: null,
    durationMinutes: null,
    effort: { minutes: 0, unestimated: 1, ownIgnored: false },
    description: null,
    tags: [],
    parent: null,
    noteCount: 0,
    assetCount: 0,
    canWrite: true,
    teamOverride: false,
    teams: [],
    createdBy: { id: uid(1), name: 'Writer', email: 'w@example.com', avatarUrl: null },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

function tasks(count: number, dueDate: string | null): Task[] {
  return Array.from({ length: count }, () => task({ dueDate }));
}

const TODAY = '2026-11-18';
const WEEK = '2026-11-16';

function agendaOf(
  items: readonly Task[],
  { weekStart = WEEK, today = TODAY, limit = 200 } = {},
): Agenda {
  return buildAgenda({ items, today, weekStart, limit });
}

function group(agenda: Agenda, kind: AgendaGroupKind, date: string | null = null) {
  return agenda.groups.find((candidate) => candidate.kind === kind && candidate.date === date);
}

function expectDay(agenda: Agenda, date: string, count: number, complete: boolean) {
  const day = agenda.days.find((candidate) => candidate.date === date);
  expect(day, `strip day ${date}`).toBeDefined();
  expect({ count: day?.count, complete: day?.complete }).toEqual({ count, complete });
  const dayGroup = group(agenda, 'day', date);
  expect(dayGroup, `day group ${date}`).toBeDefined();
  expect({ count: dayGroup?.tasks.length, complete: dayGroup?.complete }).toEqual({
    count,
    complete,
  });
}

function expectGroup(
  agenda: Agenda,
  kind: AgendaGroupKind,
  date: string | null,
  count: number,
  complete: boolean,
) {
  const found = group(agenda, kind, date);
  expect(found, `${kind} ${date ?? ''}`).toBeDefined();
  expect({ count: found?.tasks.length, complete: found?.complete }).toEqual({ count, complete });
}

function expectHidden(agenda: Agenda, kind: AgendaGroupKind, date: string | null = null) {
  expect(group(agenda, kind, date)).toBeUndefined();
}

/** Every loaded task is placed exactly once, in server order inside its group. */
function expectPlacedOnce(items: readonly Task[], agenda: Agenda) {
  const placed = agenda.groups.flatMap((candidate) => candidate.tasks);
  expect(placed).toHaveLength(items.length);
  expect(new Set(placed).size).toBe(items.length);
  const position = new Map(items.map((item, index) => [item, index]));
  for (const candidate of agenda.groups) {
    const positions = candidate.tasks.map((placedTask) => position.get(placedTask) ?? -1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(positions.every((value) => value >= 0)).toBe(true);
  }
}

/** Strip counts equal day-group rows, and a visible empty group is never complete unless a day. */
function expectConsistent(agenda: Agenda) {
  for (const day of agenda.days) {
    expect(day.count).toBe(group(agenda, 'day', day.date)?.tasks.length ?? 0);
  }
  for (const candidate of agenda.groups) {
    if (candidate.kind !== 'day' && candidate.kind !== 'today')
      expect(candidate.tasks.length > 0 || !candidate.complete).toBe(true);
  }
}

it('X1: a full overdue day keeps the outside-week overdue set hidden and complete', () => {
  const items = tasks(200, '2026-11-17');
  const agenda = agendaOf(items);
  expect(agenda.banner).toBe('truncated');
  expect(agenda.boundary).toBe('2026-11-17');
  expectHidden(agenda, 'overdue');
  expectDay(agenda, '2026-11-16', 0, true);
  expectDay(agenda, '2026-11-17', 200, false);
  for (const date of ['2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'])
    expectDay(agenda, date, 0, false);
  expectGroup(agenda, 'later', null, 0, false);
  expectGroup(agenda, 'undated', null, 0, false);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('X2: rows land on their own day with the outside-week groups', () => {
  const items = [
    task({ dueDate: '2026-11-10' }),
    task({ dueDate: '2026-11-17' }),
    task({ dueDate: '2026-11-18' }),
    task({ dueDate: '2026-11-25' }),
    task({ dueDate: null }),
  ];
  const agenda = agendaOf(items);
  expect(agenda.banner).toBeNull();
  expect(agenda.boundary).toBeUndefined();
  expectGroup(agenda, 'overdue', null, 1, true);
  expectHidden(agenda, 'beforeWeek');
  expectDay(agenda, '2026-11-16', 0, true);
  expectDay(agenda, '2026-11-17', 1, true);
  expectDay(agenda, '2026-11-18', 1, true);
  for (const date of ['2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'])
    expectDay(agenda, date, 0, true);
  expectGroup(agenda, 'later', null, 1, true);
  expectGroup(agenda, 'undated', null, 1, true);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('X3: the boundary day is partial, later days are not loaded, earlier ones are empty', () => {
  const items = [
    ...tasks(150, '2026-11-01'),
    ...tasks(10, '2026-11-16'),
    ...tasks(40, '2026-11-19'),
  ];
  const agenda = agendaOf(items);
  expect(agenda.banner).toBe('truncated');
  expect(agenda.boundary).toBe('2026-11-19');
  expectGroup(agenda, 'overdue', null, 150, true);
  expectDay(agenda, '2026-11-16', 10, true);
  expectDay(agenda, '2026-11-17', 0, true);
  expectDay(agenda, '2026-11-18', 0, true);
  expectDay(agenda, '2026-11-19', 40, false);
  for (const date of ['2026-11-20', '2026-11-21', '2026-11-22']) expectDay(agenda, date, 0, false);
  expectGroup(agenda, 'later', null, 0, false);
  expectGroup(agenda, 'undated', null, 0, false);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('X4: an undated boundary loads every dated task but not every undated one', () => {
  const items = [...tasks(100, '2026-11-17'), ...tasks(50, '2026-12-01'), ...tasks(50, null)];
  const agenda = agendaOf(items);
  expect(agenda.banner).toBe('truncatedUndated');
  expect(agenda.boundary).toBeNull();
  expectHidden(agenda, 'overdue');
  expectDay(agenda, '2026-11-17', 100, true);
  for (const date of [
    '2026-11-16',
    '2026-11-18',
    '2026-11-19',
    '2026-11-20',
    '2026-11-21',
    '2026-11-22',
  ])
    expectDay(agenda, date, 0, true);
  expectGroup(agenda, 'later', null, 50, true);
  expectGroup(agenda, 'undated', null, 50, false);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('X5: an overdue backlog fills the cap without empty day groups', () => {
  const items = tasks(200, '2026-10-01');
  const agenda = agendaOf(items);
  expect(agenda.banner).toBe('truncated');
  expect(agenda.boundary).toBe('2026-10-01');
  expectGroup(agenda, 'overdue', null, 200, false);
  for (const day of agenda.days)
    expect({ date: day.date, complete: day.complete }).toEqual({
      date: day.date,
      complete: false,
    });
  for (const day of agenda.days) expect(day.count).toBe(0);
  expectGroup(agenda, 'later', null, 0, false);
  expectGroup(agenda, 'undated', null, 0, false);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

const pastWeekItems = () => [
  ...tasks(100, '2026-11-05'),
  ...tasks(60, '2026-11-10'),
  ...tasks(40, '2026-11-12'),
];

it('X6: a past week with the boundary inside it uses T-1 for overdue', () => {
  const items = pastWeekItems();
  const agenda = agendaOf(items, { weekStart: '2026-11-09' });
  expect(agenda.banner).toBe('truncated');
  expect(agenda.boundary).toBe('2026-11-12');
  expectGroup(agenda, 'overdue', null, 100, false);
  expectGroup(agenda, 'today', '2026-11-18', 0, false);
  expectDay(agenda, '2026-11-09', 0, true);
  expectDay(agenda, '2026-11-10', 60, true);
  expectDay(agenda, '2026-11-11', 0, true);
  expectDay(agenda, '2026-11-12', 40, false);
  for (const date of ['2026-11-13', '2026-11-14', '2026-11-15']) expectDay(agenda, date, 0, false);
  expectGroup(agenda, 'later', null, 0, false);
  expectGroup(agenda, 'undated', null, 0, false);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('X7: a past week has a disjoint overdue set', () => {
  const items = pastWeekItems();
  const agenda = agendaOf(items, { weekStart: '2026-11-02' });
  expect(agenda.banner).toBe('truncated');
  expectGroup(agenda, 'overdue', null, 100, false);
  expectGroup(agenda, 'today', '2026-11-18', 0, false);
  expectDay(agenda, '2026-11-05', 100, true);
  for (const date of ['2026-11-02', '2026-11-03', '2026-11-04']) expectDay(agenda, date, 0, true);
  for (const date of ['2026-11-06', '2026-11-07', '2026-11-08']) expectDay(agenda, date, 0, true);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('X8: a future week keeps today and the days before it complete', () => {
  const items = [
    ...tasks(100, '2026-11-17'),
    ...tasks(60, '2026-11-20'),
    ...tasks(40, '2026-11-25'),
  ];
  const agenda = agendaOf(items, { weekStart: '2026-11-23' });
  expect(agenda.banner).toBe('truncated');
  expectGroup(agenda, 'overdue', null, 100, true);
  expectGroup(agenda, 'today', '2026-11-18', 0, true);
  expectGroup(agenda, 'beforeWeek', null, 60, true);
  expectDay(agenda, '2026-11-23', 0, true);
  expectDay(agenda, '2026-11-24', 0, true);
  expectDay(agenda, '2026-11-25', 40, false);
  for (const date of ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'])
    expectDay(agenda, date, 0, false);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('X9: an unordered response below the cap is complete and has no banner', () => {
  const items = [
    task({ dueDate: '2026-11-20' }),
    task({ dueDate: null }),
    task({ dueDate: '2026-11-17' }),
  ];
  const agenda = agendaOf(items);
  expect(agenda.banner).toBeNull();
  expect(agenda.boundary).toBeUndefined();
  expectDay(agenda, '2026-11-17', 1, true);
  expectDay(agenda, '2026-11-20', 1, true);
  expectGroup(agenda, 'undated', null, 1, true);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('X10: an unordered response at the cap proves nothing', () => {
  const items = [...tasks(100, '2026-11-20'), ...tasks(100, '2026-11-17')];
  const agenda = agendaOf(items);
  expect(agenda.banner).toBe('unordered');
  expect(agenda.boundary).toBe('2026-11-17');
  for (const candidate of agenda.groups) expect(candidate.complete).toBe(false);
  expectDay(agenda, '2026-11-17', 100, false);
  expectDay(agenda, '2026-11-20', 100, false);
  for (const date of ['2026-11-16', '2026-11-18', '2026-11-19', '2026-11-21', '2026-11-22'])
    expectDay(agenda, date, 0, false);
  expectGroup(agenda, 'overdue', null, 0, false);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('X11: 199 rows are complete and exactly 200 rows are truncated', () => {
  const below = tasks(199, '2026-11-17');
  const belowAgenda = agendaOf(below);
  expect(belowAgenda.banner).toBeNull();
  expect(belowAgenda.boundary).toBeUndefined();
  expectDay(belowAgenda, '2026-11-17', 199, true);
  expectHidden(belowAgenda, 'overdue');
  expectHidden(belowAgenda, 'later');
  expectHidden(belowAgenda, 'undated');

  const atCap = tasks(200, '2026-11-17');
  const capAgenda = agendaOf(atCap);
  expect(capAgenda.banner).toBe('truncated');
  expect(capAgenda.boundary).toBe('2026-11-17');
  expectDay(capAgenda, '2026-11-17', 200, false);
});

it('places tasks whose due date is in a literal year below 100', () => {
  const today = '0001-11-18';
  const start = weekStart(today);
  expect(start).toBe('0001-11-12');
  const items = [
    task({ dueDate: '0001-11-18' }),
    task({ dueDate: '0001-11-25' }),
    task({ dueDate: null }),
  ];
  const agenda = agendaOf(items, { today, weekStart: start });
  expect(agenda.banner).toBeNull();
  expectDay(agenda, '0001-11-18', 1, true);
  expectGroup(agenda, 'later', null, 1, true);
  expectGroup(agenda, 'undated', null, 1, true);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);

  const centuryToday = '0099-12-31';
  const centuryStart = weekStart(centuryToday);
  expect(centuryStart).toBe('0099-12-28');
  const centuryItems = [task({ dueDate: '0099-12-31' }), task({ dueDate: '0100-01-03' })];
  const century = agendaOf(centuryItems, { today: centuryToday, weekStart: centuryStart });
  expect(century.days.at(-1)?.date).toBe('0100-01-03');
  expectDay(century, '0099-12-31', 1, true);
  expectDay(century, '0100-01-03', 1, true);
  expectPlacedOnce(centuryItems, century);
  expectConsistent(century);
});

it('M12: places tasks across a year-boundary week and a leap week', () => {
  const newYearTask = task({ dueDate: '2027-01-01' });
  const newYearAgenda = agendaOf([newYearTask], { weekStart: '2026-12-28', today: '2026-12-30' });
  expect(newYearAgenda.days[0]?.date).toBe('2026-12-28');
  expect(newYearAgenda.days.at(-1)?.date).toBe('2027-01-03');
  expect(newYearAgenda.days.map((day) => day.date)).toEqual([
    '2026-12-28',
    '2026-12-29',
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-02',
    '2027-01-03',
  ]);
  expectGroup(newYearAgenda, 'day', '2027-01-01', 1, true);

  const leapTask = task({ dueDate: '2028-02-29' });
  const leapAgenda = agendaOf([leapTask], { weekStart: '2028-02-28', today: '2028-02-29' });
  expect(leapAgenda.days.map((day) => day.date)).toEqual([
    '2028-02-28',
    '2028-02-29',
    '2028-03-01',
    '2028-03-02',
    '2028-03-03',
    '2028-03-04',
    '2028-03-05',
  ]);
  expectGroup(leapAgenda, 'day', '2028-02-29', 1, true);
  expect(leapAgenda.banner).toBeNull();
  expect(leapAgenda.boundary).toBeUndefined();
});

function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

const DAY_MS = 86_400_000;

/** Integer day ordinal (days since 1970-01-01) of a canonical date; no `Date` and no strings order. */
function ordinal(iso: string): number {
  const match = /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`bad reference date: ${iso}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const adjustedYear = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(adjustedYear / 400);
  const yearOfEra = adjustedYear - era * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146_097 + dayOfEra - 719_468;
}

/** Canonical date of an integer ordinal, built as the ISO date part of the UTC instant. */
function canonical(dayOrdinal: number): string {
  const iso = new Date(dayOrdinal * DAY_MS).toISOString();
  return iso.slice(0, iso.indexOf('T'));
}

type ReferenceGroup = {
  key: string;
  count: number;
  complete: boolean;
  overdue: boolean;
  isToday: boolean;
};

type ReferenceAgenda = {
  days: { date: string; count: number; complete: boolean; overdue: boolean; isToday: boolean }[];
  groups: ReferenceGroup[];
  banner: Agenda['banner'];
  boundary: Agenda['boundary'];
};

/**
 * Independent reference model of section 4.7 / 6.2 on integer day ordinals. It never reuses the
 * product classifier and never orders canonical strings.
 */
function referenceAgenda(
  items: readonly Task[],
  today: string,
  week: string,
  limit: number,
): ReferenceAgenda {
  const startOrdinal = ordinal(week);
  const endOrdinal = startOrdinal + 6;
  const todayOrdinal = ordinal(today);
  const truncated = items.length >= limit;
  const ordinals = items.map((item) => (item.dueDate === null ? null : ordinal(item.dueDate)));
  const ordered = items.every((_, index) => {
    if (index === 0) return true;
    const previous = ordinals[index - 1];
    const current = ordinals[index];
    if (previous === null || previous === undefined) return current === null;
    if (current === null || current === undefined) return true;
    return previous <= current;
  });
  const boundaryOrdinal = ordinals.at(-1) ?? null;

  const keyOf = (dueOrdinal: number | null): string => {
    if (dueOrdinal === null) return 'undated';
    if (dueOrdinal >= startOrdinal && dueOrdinal <= endOrdinal)
      return `day:${canonical(dueOrdinal)}`;
    if (dueOrdinal < todayOrdinal) return 'overdue';
    if (dueOrdinal === todayOrdinal) return 'today';
    if (dueOrdinal < startOrdinal) return 'beforeWeek';
    return 'later';
  };

  const buckets = new Map<string, number>();
  for (const dueOrdinal of ordinals) {
    const key = keyOf(dueOrdinal);
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  const countOf = (key: string) => buckets.get(key) ?? 0;

  const completeFor = (kind: AgendaGroupKind, sup: number | null): boolean => {
    if (!truncated) return true;
    if (!ordered) return false;
    if (boundaryOrdinal === null) return kind !== 'undated';
    return sup !== null && sup < boundaryOrdinal;
  };

  const days = Array.from({ length: 7 }, (_, index) => {
    const dayOrdinal = startOrdinal + index;
    const date = canonical(dayOrdinal);
    return {
      date,
      count: countOf(`day:${date}`),
      complete: completeFor('day', dayOrdinal),
      overdue: dayOrdinal < todayOrdinal,
      isToday: dayOrdinal === todayOrdinal,
    };
  });

  const yesterdayOrdinal = todayOrdinal - 1;
  const overdueSup =
    yesterdayOrdinal >= startOrdinal && yesterdayOrdinal <= endOrdinal
      ? startOrdinal - 1
      : yesterdayOrdinal;
  const candidates: {
    kind: AgendaGroupKind;
    sup: number | null;
    date: string | null;
    key: string;
  }[] = [
    { kind: 'overdue', sup: overdueSup, date: null, key: 'overdue' },
    ...(todayOrdinal >= startOrdinal && todayOrdinal <= endOrdinal
      ? []
      : [
          {
            kind: 'today' as const,
            sup: todayOrdinal,
            date: today,
            key: 'today',
          },
        ]),
    ...(startOrdinal > todayOrdinal + 1
      ? [{ kind: 'beforeWeek' as const, sup: startOrdinal - 1, date: null, key: 'beforeWeek' }]
      : []),
    ...days.map((day) => ({
      kind: 'day' as const,
      sup: ordinal(day.date),
      date: day.date,
      key: `day:${day.date}`,
    })),
    { kind: 'later', sup: null, date: null, key: 'later' },
    { kind: 'undated', sup: null, date: null, key: 'undated' },
  ];

  const groups = candidates
    .map((candidate) => ({
      key: candidate.date === null ? candidate.kind : `${candidate.kind}:${candidate.date}`,
      count: countOf(candidate.key),
      complete: completeFor(candidate.kind, candidate.sup),
      overdue: candidate.date !== null && ordinal(candidate.date) < todayOrdinal,
      isToday: candidate.date !== null && candidate.date === today,
      kind: candidate.kind,
    }))
    .filter(
      (candidate) =>
        candidate.kind === 'day' ||
        candidate.kind === 'today' ||
        candidate.count > 0 ||
        !candidate.complete,
    )
    .map(({ key, count, complete, overdue, isToday }) => ({
      key,
      count,
      complete,
      overdue,
      isToday,
    }));

  return {
    days,
    groups,
    banner: !truncated
      ? null
      : !ordered
        ? 'unordered'
        : boundaryOrdinal === null
          ? 'truncatedUndated'
          : 'truncated',
    boundary: truncated
      ? boundaryOrdinal === null
        ? null
        : canonical(boundaryOrdinal)
      : undefined,
  };
}

function project(agenda: Agenda): ReferenceAgenda {
  return {
    days: agenda.days.map(({ date, count, complete, overdue, isToday }) => ({
      date,
      count,
      complete,
      overdue,
      isToday,
    })),
    groups: agenda.groups.map((candidate) => ({
      key: candidate.date === null ? candidate.kind : `${candidate.kind}:${candidate.date}`,
      count: candidate.tasks.length,
      complete: candidate.complete,
      overdue: candidate.overdue,
      isToday: candidate.isToday,
    })),
    banner: agenda.banner,
    boundary: agenda.boundary,
  };
}

it('keeps the grouping invariants on generated bounded responses', () => {
  const random = seeded(20261118);
  const dates = [
    null,
    '2026-09-30',
    '2026-10-01',
    '2026-11-10',
    '2026-11-15',
    '2026-11-16',
    '2026-11-17',
    '2026-11-18',
    '2026-11-19',
    '2026-11-20',
    '2026-11-22',
    '2026-11-23',
    '2026-11-25',
    '2026-12-01',
    '2027-01-01',
  ];
  const weeks = [WEEK, addDays(WEEK, -7), addDays(WEEK, 7)];
  for (let run = 0; run < 60; run += 1) {
    const week = weeks[Math.floor(random() * weeks.length)] ?? WEEK;
    const size = Math.floor(random() * 230);
    const items = Array.from({ length: size }, () =>
      task({ dueDate: dates[Math.floor(random() * dates.length)] ?? null }),
    );
    const agenda = agendaOf(items, { weekStart: week, limit: 200 });
    const truncated = items.length >= 200;
    const orderedIn = items.every((current, index) => {
      if (index === 0) return true;
      const previous = items[index - 1];
      if (!previous) return false;
      if (previous.dueDate === null) return current.dueDate === null;
      if (current.dueDate === null) return true;
      return ordinal(previous.dueDate) <= ordinal(current.dueDate);
    });
    expectPlacedOnce(items, agenda);
    expectConsistent(agenda);
    if (!truncated) {
      expect(agenda.banner).toBeNull();
      expect(agenda.groups.every((candidate) => candidate.complete)).toBe(true);
    }
    if (truncated && !orderedIn) {
      expect(agenda.banner).toBe('unordered');
      expect(agenda.groups.every((candidate) => !candidate.complete)).toBe(true);
    }
    if (truncated && orderedIn) {
      const lastDate = items[items.length - 1]?.dueDate ?? null;
      expect(agenda.banner).toBe(lastDate === null ? 'truncatedUndated' : 'truncated');
      for (const candidate of agenda.groups) {
        if (!candidate.complete) continue;
        expect(candidate.kind).not.toBe('later');
        expect(candidate.kind === 'undated' && lastDate !== null).toBe(false);
        if ((candidate.kind === 'day' || candidate.kind === 'today') && lastDate !== null)
          expect(ordinal(String(candidate.date)) < ordinal(lastDate)).toBe(true);
      }
    }
  }
});

function dayFlags(agenda: Agenda, date: string) {
  const found = agenda.days.find((candidate) => candidate.date === date);
  expect(found, `strip day ${date}`).toBeDefined();
  return { overdue: found?.overdue, isToday: found?.isToday };
}

it('M13: places a task due on the last storable day in the last week', () => {
  const item = task({ dueDate: '9999-12-31' });
  const agenda = agendaOf([item], { weekStart: '9999-12-27' });
  expect(agenda.days.map((day) => day.date)).toEqual([
    '9999-12-27',
    '9999-12-28',
    '9999-12-29',
    '9999-12-30',
    '9999-12-31',
    '+010000-01-01',
    '+010000-01-02',
  ]);
  expectDay(agenda, '9999-12-31', 1, true);
  expect(group(agenda, 'day', '9999-12-31')?.tasks).toEqual([item]);
  expectHidden(agenda, 'later');
  for (const date of ['+010000-01-01', '+010000-01-02']) {
    expectDay(agenda, date, 0, true);
    expect(dayFlags(agenda, date)).toEqual({ overdue: false, isToday: false });
  }
  expect(agenda.banner).toBeNull();
  expect(agenda.boundary).toBeUndefined();
  expectPlacedOnce([item], agenda);
  expectConsistent(agenda);
});

it('M14: keeps the derived last days incomplete at the cap', () => {
  const items = tasks(200, '9999-12-30');
  const agenda = agendaOf(items, { weekStart: '9999-12-27' });
  expect(agenda.banner).toBe('truncated');
  expect(agenda.boundary).toBe('9999-12-30');
  for (const date of ['9999-12-27', '9999-12-28', '9999-12-29']) expectDay(agenda, date, 0, true);
  expectDay(agenda, '9999-12-30', 200, false);
  for (const date of ['9999-12-31', '+010000-01-01', '+010000-01-02'])
    expectDay(agenda, date, 0, false);
  expectGroup(agenda, 'later', null, 0, false);
  expectGroup(agenda, 'undated', null, 0, false);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('M15: an undated cap boundary leaves the last week complete', () => {
  const items = [...tasks(150, '9999-12-31'), ...tasks(50, null)];
  const agenda = agendaOf(items, { weekStart: '9999-12-27' });
  expect(agenda.banner).toBe('truncatedUndated');
  expect(agenda.boundary).toBeNull();
  expect(agenda.days.every((day) => day.complete)).toBe(true);
  expectDay(agenda, '9999-12-31', 150, true);
  for (const date of ['+010000-01-01', '+010000-01-02']) expectDay(agenda, date, 0, true);
  expectHidden(agenda, 'later');
  expectGroup(agenda, 'undated', null, 50, false);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('M16: today inside the last week has no separate today group', () => {
  const item = task({ dueDate: '9999-12-31' });
  const agenda = agendaOf([item], { weekStart: '9999-12-27', today: '9999-12-29' });
  expectHidden(agenda, 'today');
  expect(dayFlags(agenda, '9999-12-29')).toEqual({ overdue: false, isToday: true });
  expect(dayFlags(agenda, '9999-12-27')).toEqual({ overdue: true, isToday: false });
  expect(dayFlags(agenda, '9999-12-28')).toEqual({ overdue: true, isToday: false });
  expectDay(agenda, '9999-12-31', 1, true);
  expectPlacedOnce([item], agenda);
  expectConsistent(agenda);
});

it('M17: places tasks due in the first week and its overdue set', () => {
  const items = [
    task({ dueDate: '0001-01-01' }),
    task({ dueDate: '0001-01-07' }),
    task({ dueDate: '0000-06-15' }),
  ];
  const agenda = agendaOf(items, { weekStart: '0001-01-01' });
  expect(agenda.days.map((day) => day.date)).toEqual([
    '0001-01-01',
    '0001-01-02',
    '0001-01-03',
    '0001-01-04',
    '0001-01-05',
    '0001-01-06',
    '0001-01-07',
  ]);
  expectDay(agenda, '0001-01-01', 1, true);
  expectDay(agenda, '0001-01-07', 1, true);
  expectGroup(agenda, 'overdue', null, 1, true);
  expect(group(agenda, 'overdue')?.tasks).toEqual([items[2]]);
  expectPlacedOnce(items, agenda);
  expectConsistent(agenda);
});

it('M18: rejects a week outside the agenda range or not on a Monday', () => {
  for (const week of ['9999-12-28', '+010000-01-03', '-000001-12-27', '2026-11-17'])
    expect(() => agendaOf([], { weekStart: week }), week).toThrow(`Invalid agenda week: ${week}`);
  expect(() => agendaOf([], { today: '2026-1-1' })).toThrow('Invalid ISO date: 2026-1-1');
  expect(() => agendaOf([], { today: '2026-02-31' })).toThrow('Invalid ISO date: 2026-02-31');
});

it('M19: matches an ordinal reference model in the weeks at both ends of the range', () => {
  const storableFirst = ordinal('0001-01-01');
  const storableLast = ordinal('9999-12-31');
  const weekStarts = [
    ...Array.from({ length: 9 }, (_, index) => canonical(ordinal(AGENDA_LAST_WEEK) - index * 7)),
    ...Array.from({ length: 9 }, (_, index) => canonical(ordinal(AGENDA_FIRST_WEEK) + index * 7)),
  ];
  expect(weekStarts[0]).toBe('9999-12-27');
  expect(weekStarts[8]).toBe('9999-11-01');
  expect(weekStarts[9]).toBe('0001-01-01');
  expect(weekStarts[17]).toBe('0001-02-26');

  const random = seeded(99991227);
  let cases = 0;
  for (const week of weekStarts) {
    const startOrdinal = ordinal(week);
    for (let run = 0; run < 8; run += 1) {
      const size = Math.floor(random() * 230);
      const items = Array.from({ length: size }, () => {
        const offset = Math.floor(random() * 40) - 20;
        const dueOrdinal = Math.min(storableLast, Math.max(storableFirst, startOrdinal + offset));
        return task({ dueDate: random() < 0.12 ? null : canonical(dueOrdinal) });
      });
      const agenda = agendaOf(items, { weekStart: week, limit: 200 });
      expect(project(agenda)).toEqual(referenceAgenda(items, TODAY, week, 200));
      expectPlacedOnce(items, agenda);
      expectConsistent(agenda);
      cases += 1;
    }
  }
  expect(cases).toBe(144);
});
