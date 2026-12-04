import { describe, expect, it } from 'vitest';
import { buildWeekCalendar, doneOf, notSubmittedOn, parseWeekParam, shiftWeek, statusCounts, weekFigures } from './calendar.ts';
import { DEFAULT_TENANT_SETTINGS as S } from './config.ts';

const MON = '2026-11-30';

describe('buildWeekCalendar (BR-01)', () => {
  const items = [{ taskDate: '2026-11-30', id: 'a' }, { taskDate: '2026-12-02', id: 'b' }, { taskDate: '2026-12-02', id: 'c' }];
  const cal = buildWeekCalendar(MON, '2026-12-02', items, S);
  it('has 7 days Monday → Sunday', () => {
    expect(cal.map((d) => d.isoDow)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(cal[0].date).toBe(MON);
    expect(cal[6].date).toBe('2026-12-06');
  });
  it('marks Sunday as the non-task cutoff day', () => {
    expect(cal.filter((d) => !d.isTaskDay).map((d) => d.isoDow)).toEqual([7]);
    expect(cal.filter((d) => d.isCutoffDay).map((d) => d.isoDow)).toEqual([7]);
  });
  it('follows a tenant-configured cutoff day', () => {
    const c = buildWeekCalendar(MON, MON, [], { cutoff: { isoDow: 6, time: '20:00' } });
    expect(c.find((d) => d.isCutoffDay)?.isoDow).toBe(6);
  });
  it('buckets items and flags today / past', () => {
    expect(cal[2].items.map((i) => i.id)).toEqual(['b', 'c']);
    expect(cal[2].isToday).toBe(true);
    expect(cal[1].isPast).toBe(true);
    expect(cal[3].isPast).toBe(false);
  });
  it('rejects a non-Monday week start', () => {
    expect(() => buildWeekCalendar('2026-12-01', MON, [], S)).toThrow();
  });
});

describe('week navigation', () => {
  it('shifts by whole weeks', () => {
    expect(shiftWeek(MON, -1)).toBe('2026-11-23');
    expect(shiftWeek(MON, 1)).toBe('2026-12-07');
    expect(shiftWeek('2026-12-03', 0)).toBe(MON); // snaps to Monday
  });
  it('parses ?week= and snaps to Monday, falling back on garbage', () => {
    expect(parseWeekParam('2026-12-04', '2026-01-01')).toBe(MON);
    expect(parseWeekParam('nope', '2026-12-04')).toBe(MON);
    expect(parseWeekParam('2026-02-30', '2026-12-04')).toBe(MON);
    expect(parseWeekParam(null, '2026-12-06')).toBe(MON); // Sunday belongs to the week before
  });
});

describe('status rollups (BR-02, BR-03)', () => {
  it('counts every BR-02 status, zero-filled', () => {
    const c = statusCounts(['late', 'late', 'graded']);
    expect(c.late).toBe(2);
    expect(c.graded).toBe(1);
    expect(c.missed).toBe(0);
    expect(Object.keys(c)).toHaveLength(8);
  });
  it('doneOf excludes excused from the denominator', () => {
    expect(doneOf(['submitted', 'excused', 'missed', 'self_marked'])).toEqual({ done: 2, total: 3 });
    expect(doneOf(['excused'])).toEqual({ done: 0, total: 0 });
  });
  it('weekFigures only counts days that have arrived and keeps on-time separate', () => {
    const f = weekFigures([
      { taskDate: '2026-11-30', status: 'submitted', dueAt: '2026-11-30T16:59:00Z', evidenceAt: '2026-11-30T10:00:00Z' },
      { taskDate: '2026-12-01', status: 'late', dueAt: '2026-12-01T16:59:00Z', evidenceAt: '2026-12-02T01:00:00Z' },
      { taskDate: '2026-12-02', status: 'not_started', dueAt: '2026-12-02T16:59:00Z' },
      { taskDate: '2026-12-05', status: 'not_started', dueAt: '2026-12-05T16:59:00Z', evidenceAt: null },
    ], '2026-12-02');
    expect(f.assigned).toBe(3);
    expect(f.completionPct).toBe(67);
    expect(f.onTimePct).toBe(33);
  });
  it('notSubmittedOn lists students with incomplete work that day, ignoring days off and excused', () => {
    const rows = [
      { id: 'a', cells: [{ date: MON, statuses: ['submitted' as const] }] },
      { id: 'b', cells: [{ date: MON, statuses: ['submitted' as const, 'missed' as const] }] },
      { id: 'c', cells: [{ date: MON, statuses: [] }] },
      { id: 'd', cells: [{ date: MON, statuses: ['excused' as const] }] },
    ];
    expect(notSubmittedOn(rows, MON).map((r) => r.id)).toEqual(['b']);
  });
});
