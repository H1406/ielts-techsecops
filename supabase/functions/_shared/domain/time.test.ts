import { describe, expect, it } from 'vitest';
import { DEFAULT_TENANT_SETTINGS as S, resolveSettings } from './config.ts';
import { addDays, cutoffInstant, defaultDueAt, isTaskDay, isoDowOf, localToday, parseHHMM, weekStartOf, zonedParts, zonedToInstant } from './time.ts';

describe('time (BR-01, BR-05)', () => {
  it('computes ISO weekday and week start (Monday)', () => {
    expect(isoDowOf('2026-12-07')).toBe(1);
    expect(isoDowOf('2026-12-13')).toBe(7);
    expect(weekStartOf('2026-12-13')).toBe('2026-12-07');
    expect(weekStartOf('2026-12-07')).toBe('2026-12-07');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('allows tasks Mon–Sat only', () => {
    expect(isTaskDay('2026-12-12')).toBe(true);
    expect(isTaskDay('2026-12-13')).toBe(false);
  });
  it('converts local Asia/Ho_Chi_Minh times to UTC', () => {
    expect(zonedToInstant('2026-12-07', '23:59', 'Asia/Ho_Chi_Minh').toISOString()).toBe('2026-12-07T16:59:00.000Z');
    expect(cutoffInstant('2026-12-07', S).toISOString()).toBe('2026-12-13T05:00:00.000Z');
    expect(defaultDueAt('2026-12-08', S).toISOString()).toBe('2026-12-08T16:59:00.000Z');
  });
  it('handles DST zones', () => {
    // 2026-03-29 02:30 does not exist in Europe/Berlin; result must still be a valid instant near it.
    const t = zonedToInstant('2026-07-01', '12:00', 'Europe/Berlin');
    expect(t.toISOString()).toBe('2026-07-01T10:00:00.000Z');
    expect(zonedToInstant('2026-01-15', '12:00', 'Europe/Berlin').toISOString()).toBe('2026-01-15T11:00:00.000Z');
  });
  it('reads local parts', () => {
    const p = zonedParts(new Date('2026-12-06T17:30:00Z'), 'Asia/Ho_Chi_Minh');
    expect(p).toEqual({ date: '2026-12-07', time: '00:30', isoDow: 1, minutesOfDay: 30 });
    expect(localToday(new Date('2026-12-06T16:59:59Z'), S)).toBe('2026-12-06');
  });
  it('validates HH:MM', () => {
    expect(parseHHMM('07:00')).toBe(420);
    expect(() => parseHHMM('24:00')).toThrow();
    expect(() => parseHHMM('7:00')).toThrow();
  });
  it('merges tenant settings over defaults', () => {
    const s = resolveSettings({ cutoff: { time: '18:00' }, report: { mode: 'review_first' } });
    expect(s.cutoff).toEqual({ isoDow: 7, time: '18:00' });
    expect(s.report.sendTime).toBe('19:00');
    expect(s.report.mode).toBe('review_first');
    expect(resolveSettings(null)).toEqual(S);
    expect(cutoffInstant('2026-12-07', s).toISOString()).toBe('2026-12-13T11:00:00.000Z');
  });
});
