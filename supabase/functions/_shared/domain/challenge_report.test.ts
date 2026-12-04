import { describe, expect, it } from 'vitest';
import { DEFAULT_TENANT_SETTINGS as S } from './config.ts';
import { dailyLoadWarnings, shiftToWeek, validateTask } from './challenge.ts';
import { renderReportVi, wordsExcludingNumbers, type ReportData } from './report.ts';

const week = '2026-12-07';

describe('FR-C02 task validation', () => {
  const ok = { title: 'Essay', taskDate: '2026-12-08', skill: 'writing' as const, evidenceType: 'text_or_photo' as const, estMinutes: 40, dueAt: new Date('2026-12-08T16:59:00Z') };
  it('accepts a valid task', () => expect(validateTask(ok, week, S)).toEqual([]));
  it('rejects missing fields', () => {
    expect(validateTask({}, week, S)).toEqual(['missing_title', 'missing_skill', 'missing_evidence', 'missing_due', 'missing_date', 'invalid_minutes']);
  });
  it('rejects Sunday, other weeks, due after cutoff, wrong evidence', () => {
    expect(validateTask({ ...ok, taskDate: '2026-12-13' }, week, S)).toContain('sunday_not_allowed');
    expect(validateTask({ ...ok, taskDate: '2026-12-15' }, week, S)).toContain('outside_week');
    expect(validateTask({ ...ok, dueAt: new Date('2026-12-13T05:00:01Z') }, week, S)).toContain('due_after_cutoff');
    expect(validateTask({ ...ok, dueAt: new Date('2026-12-13T05:00:00Z') }, week, S)).toEqual([]);
    expect(validateTask({ ...ok, evidenceType: 'self_mark' }, week, S)).toContain('evidence_not_allowed');
  });
});

describe('FR-C05 / FR-C03', () => {
  it('warns outside 30–60 minutes per day', () => {
    expect(dailyLoadWarnings([
      { taskDate: '2026-12-08', estMinutes: 40 }, { taskDate: '2026-12-08', estMinutes: 30 },
      { taskDate: '2026-12-07', estMinutes: 20 }, { taskDate: '2026-12-09', estMinutes: 45 },
    ], S)).toEqual([
      { date: '2026-12-07', minutes: 20, kind: 'under' },
      { date: '2026-12-08', minutes: 70, kind: 'over' },
    ]);
  });
  it('shifts template days into the chosen week', () => {
    expect(shiftToWeek([{ dayOffset: 0 }, { dayOffset: 5 }], '2026-12-14').map((t) => t.taskDate)).toEqual(['2026-12-14', '2026-12-19']);
    expect(() => shiftToWeek([{ dayOffset: 6 }], '2026-12-14')).toThrow();
    expect(() => shiftToWeek([{ dayOffset: 0 }], '2026-12-15')).toThrow();
  });
});

describe('FR-H02 report text', () => {
  const data: ReportData = {
    studentName: 'Minh', weekStart: '2026-12-07', completionPct: 80, onTimePct: 60, completed: 4, assignable: 5,
    bySkill: { writing: { done: 1, assigned: 2 }, vocabulary: { done: 3, assigned: 3 }, reading: { done: 0, assigned: 0 } },
    trend: [], gradedThisWeek: [{ title: 'Essay 1', overall: 6 }, { title: 'Speaking P2', overall: null }],
    gradedSinceLastReport: [{ title: 'Essay 0', overall: 5.5 }],
    missedTitles: ['A', 'B', 'C', 'D'], teacherNote: 'Em cố gắng giữ nhịp nhé.',
  };
  it('renders all fixed sections from the snapshot', () => {
    const t = renderReportVi(data);
    expect(t).toContain('4/5');
    expect(t).toContain('(80%)');
    expect(t).toContain('Writing 1/2, Từ vựng 3/3');
    expect(t).not.toContain('Reading');
    expect(t).toContain('Essay 1 (6)');
    expect(t).toContain('Đã chấm thêm');
    expect(t).toContain('A, B, C…');
    expect(t).toContain('Em cố gắng');
    expect(wordsExcludingNumbers(t)).toBeLessThanOrEqual(150);
  });
  it('shows — when nothing assignable', () => {
    const t = renderReportVi({ ...data, completionPct: null, onTimePct: null, gradedThisWeek: [], gradedSinceLastReport: [], missedTitles: [], teacherNote: null, bySkill: {} });
    expect(t).toContain('(—)');
    expect(t.split('\n')).toHaveLength(2);
  });
});
