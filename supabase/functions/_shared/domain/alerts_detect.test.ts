import { describe, expect, it } from 'vitest';
import { DEFAULT_TENANT_SETTINGS as S, resolveSettings } from './config.ts';
import { detectAlerts, type AlertTaskRow } from './alerts.ts';
import type { SubmissionStatus } from './submission.ts';
import { zonedToInstant } from './time.ts';

const WEEK = '2026-12-07'; // Monday
const due = (date: string) => zonedToInstant(date, '23:59', S.timezone);
const at = (date: string, time: string) => zonedToInstant(date, time, S.timezone);
const row = (date: string, status: SubmissionStatus, student = 's1', klass = 'c1'): AlertTaskRow =>
  ({ studentId: student, classId: klass, taskDate: date, dueAt: due(date), status });

describe('BR-11 detectAlerts', () => {
  it('flags 2 consecutive task days only once both due times passed', () => {
    const rows = [row('2026-12-07', 'not_started'), row('2026-12-08', 'in_progress')];
    expect(detectAlerts(rows, WEEK, at('2026-12-08', '23:58'), S)).toEqual([]);
    const out = detectAlerts(rows, WEEK, at('2026-12-09', '00:05'), S);
    expect(out).toEqual([{ studentId: 's1', classId: 'c1', kind: 'consecutive_missed', detail: { days: ['2026-12-07', '2026-12-08'] } }]);
  });

  it('a day with one open task is not done; excused counts as done', () => {
    const rows = [row('2026-12-07', 'submitted'), row('2026-12-07', 'not_started'), row('2026-12-08', 'excused'), row('2026-12-09', 'not_started')];
    expect(detectAlerts(rows, WEEK, at('2026-12-10', '00:05'), S)).toEqual([]);
  });

  it('days without tasks are skipped (Mon + Wed with no Tuesday tasks are consecutive task days)', () => {
    const rows = [row('2026-12-07', 'not_started'), row('2026-12-09', 'not_started')];
    expect(detectAlerts(rows, WEEK, at('2026-12-10', '00:05'), S).map((a) => a.kind)).toEqual(['consecutive_missed']);
  });

  it('low completion only after Thursday 23:59, over tasks up to Thursday', () => {
    const rows = [
      row('2026-12-07', 'submitted'), row('2026-12-08', 'missed'), row('2026-12-09', 'submitted'),
      row('2026-12-10', 'not_started'), row('2026-12-10', 'not_started'), row('2026-12-11', 'submitted'),
    ];
    // Mon–Thu: 2 of 5 done = 40% < 50%
    expect(detectAlerts(rows, WEEK, at('2026-12-10', '23:59'), S).map((a) => a.kind)).not.toContain('low_completion');
    const after = detectAlerts(rows, WEEK, at('2026-12-11', '00:05'), S).find((a) => a.kind === 'low_completion');
    expect(after?.detail).toEqual({ completed: 2, assignable: 5 });
  });

  it('exactly 50% is not low; all excused (null rate) is not low', () => {
    const half = [row('2026-12-07', 'submitted'), row('2026-12-10', 'excused'), row('2026-12-08', 'submitted'), row('2026-12-09', 'not_started'), row('2026-12-10', 'not_started')];
    expect(detectAlerts(half, WEEK, at('2026-12-11', '00:05'), S).map((a) => a.kind)).not.toContain('low_completion');
    const excused = [row('2026-12-07', 'excused')];
    expect(detectAlerts(excused, WEEK, at('2026-12-12', '00:05'), S)).toEqual([]);
  });

  it('groups by student and class and honours tenant settings', () => {
    const s = resolveSettings({ alerts: { consecutiveMissedDays: 3, lowCompletion: { isoDow: 3, time: '20:00', thresholdPct: 70 } } } as never);
    const rows = [
      row('2026-12-07', 'not_started', 's1'), row('2026-12-08', 'not_started', 's1'),
      row('2026-12-07', 'submitted', 's2'), row('2026-12-08', 'submitted', 's2'), row('2026-12-09', 'not_started', 's2'),
    ];
    const out = detectAlerts(rows, WEEK, at('2026-12-09', '20:01'), s);
    expect(out.filter((a) => a.kind === 'consecutive_missed')).toEqual([]);
    expect(out.filter((a) => a.kind === 'low_completion').map((a) => a.studentId).sort()).toEqual(['s1', 's2']);
  });
});
