import { describe, expect, it } from 'vitest';
import {
  analyzePersonalization, assignedItems, detectStartWeek, pairedComparison, pseudonymize, t95,
  type PaDataset, type PaTask, type PaWork, type VariantLevel,
} from './personalization.ts';
import type { SubmissionStatus } from './submission.ts';
import { addDays } from './time.ts';
import { demoPersonalizationDataset } from './personalization_demo.ts';

// Weeks: W1 2026-11-09 (before, everyone standard), W2 2026-11-16 and W3 2026-11-23 (after, levels differ).
const W = ['2026-11-09', '2026-11-16', '2026-11-23'];
const due = (d: string) => `${d}T16:59:00Z`; // 23:59 ICT
const early = (d: string) => `${d}T10:00:00Z`;
const lateAt = (d: string) => `${addDays(d, 1)}T10:00:00Z`;

function task(id: string, week: number, dow: number, skill: PaTask['skill'], extra: Partial<PaTask> = {}): PaTask {
  const d = addDays(W[week], dow - 1);
  return { id, weekStart: W[week], taskDate: d, dueAt: due(d), skill, diagnostic: false, groupId: null, level: null, ...extra };
}

function w(taskId: string, studentId: string, status: SubmissionStatus, extra: Partial<PaWork> = {}): PaWork {
  return { taskId, studentId, status, evidenceAt: null, scorePct: null, band: null, ...extra };
}

/** 4 students, a writing task and a reading quiz each week; reading has 3 levels from W2. */
function dataset(): PaDataset {
  const students = ['Bảo', 'An', 'Chi', 'Dung'].map((name, i) => ({ id: `s${i}`, name, joinedOn: '2026-11-01', leftOn: null }));
  const tasks: PaTask[] = [task('diag', 0, 1, 'reading', { diagnostic: true, weekStart: '2026-11-02', taskDate: '2026-11-02', dueAt: due('2026-11-02') })];
  const work: PaWork[] = [];
  const assignments: PaDataset['assignments'] = [];
  for (let wk = 0; wk < 3; wk++) {
    const wr = task(`w${wk}`, wk, 1, 'writing');
    tasks.push(wr);
    const levels: VariantLevel[] = wk === 0 ? ['standard'] : ['easier', 'standard', 'harder'];
    const rd = Object.fromEntries(levels.map((lv) => [lv, task(`r${wk}${lv[0]}`, wk, 4, 'reading', { groupId: `g${wk}`, level: lv })]));
    tasks.push(...Object.values(rd));
    students.forEach((s, i) => {
      const date = addDays(W[wk], 0);
      // before: on time half the time; after: everyone on time, bands +0.5
      const onTime = wk > 0 || i % 2 === 0;
      work.push(w(wr.id, s.id, wk === 0 && i === 3 ? 'missed' : 'graded', {
        evidenceAt: wk === 0 && i === 3 ? null : onTime ? early(date) : lateAt(date), band: wk === 0 && i === 3 ? null : 5.5 + (wk > 0 ? 0.5 : 0) + i * 0.5,
      }));
      const lv: VariantLevel = wk === 0 ? 'standard' : (['easier', 'standard', 'harder', 'standard'] as const)[i];
      assignments.push({ taskId: rd[lv].id, studentId: s.id, level: lv });
      const rdate = addDays(W[wk], 3);
      work.push(w(rd[lv].id, s.id, 'submitted', { evidenceAt: early(rdate), scorePct: 50 + i * 10 + (wk > 0 ? 10 : 0) + (lv === 'easier' ? 20 : 0) }));
    });
  }
  return { classId: 'c1', className: 'IELTS 6.0', asOf: '2026-11-29T05:00:00Z', students, tasks, work, assignments, assessments: [
    { studentId: 's0', kind: 'baseline', takenOn: '2026-11-07', overall: 5.5 },
    { studentId: 's0', kind: 'mock', takenOn: '2026-11-21', overall: 6 },
    { studentId: 's1', kind: 'baseline', takenOn: '2026-11-07', overall: 6 },
  ] };
}

describe('detectStartWeek', () => {
  it('is the first week with an exercise in two or more levels', () => {
    expect(detectStartWeek(dataset().tasks)).toBe(W[1]);
  });
  it('is null when nobody was differentiated', () => {
    expect(detectStartWeek(dataset().tasks.filter((t) => !t.groupId || t.weekStart === W[0]))).toBeNull();
  });
});

describe('assignedItems', () => {
  it('counts variant tasks only for their assignees, skips diagnostics and tasks not yet due', () => {
    const ds = dataset();
    const items = assignedItems(ds);
    expect(items.some((i) => i.task.diagnostic)).toBe(false);
    // per week: 4 writing + 4 reading (one level each) = 8, × 3 weeks
    expect(items).toHaveLength(24);
    const early = assignedItems({ ...ds, asOf: '2026-11-20T00:00:00Z' });
    expect(early.every((i) => i.task.weekStart <= W[1])).toBe(true);
  });
  it('counts a non-variant task for students enrolled that day only (left / joined later)', () => {
    const ds = dataset();
    ds.students[0].leftOn = W[2];
    ds.students[1].joinedOn = W[1];
    ds.work = ds.work.filter((x) => !(x.studentId === 's0' && x.taskId === 'w2') && !(x.studentId === 's1' && x.taskId === 'w0'));
    const items = assignedItems(ds);
    expect(items.find((i) => i.studentId === 's0' && i.task.id === 'w2')).toBeUndefined();
    expect(items.find((i) => i.studentId === 's1' && i.task.id === 'w0')).toBeUndefined();
    expect(items.find((i) => i.studentId === 's2' && i.task.id === 'w2')?.status).toBe('graded');
  });
  it('a released task without a submission row counts as not started', () => {
    const ds = dataset();
    ds.work = ds.work.filter((x) => !(x.studentId === 's2' && x.taskId === 'w1'));
    expect(assignedItems(ds).find((i) => i.studentId === 's2' && i.task.id === 'w1')?.status).toBe('not_started');
  });
});

describe('pairedComparison', () => {
  it('gives a 95% CI and a verdict only with enough pairs', () => {
    const c = pairedComparison('completionPct', [
      { before: 50, after: 70 }, { before: 60, after: 75 }, { before: 40, after: 70 }, { before: 80, after: 90 }, { before: null, after: 90 },
    ]);
    expect(c.n).toBe(4);
    expect(c.before).toBe(57.5);
    expect(c.after).toBe(79);
    expect(c.meanDiff).toBe(18.8);
    expect(c.ciLow).toBeGreaterThan(0);
    expect(c.verdict).toBe('improved');
    expect(c.improved).toBe(4);
    const few = pairedComparison('wsBand', [{ before: 5, after: 6 }, { before: 5, after: 5.5 }]);
    expect(few.verdict).toBe('insufficient_data');
    expect(pairedComparison('wsBand', []).meanDiff).toBeNull();
  });
  it('declined and no clear change', () => {
    const down = pairedComparison('quizStdPct', [{ before: 80, after: 60 }, { before: 70, after: 55 }, { before: 75, after: 50 }, { before: 90, after: 70 }]);
    expect(down.verdict).toBe('declined');
    expect(down.declined).toBe(4);
    const flat = pairedComparison('quizStdPct', [{ before: 80, after: 90 }, { before: 70, after: 60 }, { before: 75, after: 76 }, { before: 90, after: 88 }]);
    expect(flat.verdict).toBe('no_clear_change');
    expect(flat.unchanged).toBe(2);
  });
  it('t quantiles', () => {
    expect(t95(1)).toBe(12.706);
    expect(t95(30)).toBe(2.042);
    expect(t95(100)).toBe(1.96);
    expect(t95(0)).toBeNaN();
  });
});

describe('analyzePersonalization', () => {
  it('splits at the detected start week and compares per student', () => {
    const a = analyzePersonalization(dataset());
    expect(a.startWeek).toBe(W[1]);
    expect(a.startSource).toBe('detected');
    expect(a.periods.before).toEqual({ from: W[0], to: addDays(W[0], 6), weeks: 1 });
    expect(a.periods.after.weeks).toBe(2);
    // listed by name, never ranked
    expect(a.students.map((s) => s.name)).toEqual(['An', 'Bảo', 'Chi', 'Dung']);
    const dung = a.students.find((s) => s.name === 'Dung')!;
    expect(dung.before.completionPct).toBe(50);
    expect(dung.after.completionPct).toBe(100);
    expect(dung.delta.completionPct).toBe(50);
    const completion = a.comparisons.find((c) => c.metric === 'completionPct')!;
    expect(completion.n).toBe(4);
    const ws = a.comparisons.find((c) => c.metric === 'wsBand')!;
    expect(ws.meanDiff).toBe(0.5);
  });

  it('uses only standard-level quizzes for the comparable quiz score', () => {
    const a = analyzePersonalization(dataset());
    const bao = a.students.find((s) => s.name === 'Bảo')!; // s0, easier after the start
    expect(bao.levels.easier).toBe(2);
    expect(bao.after.quizStdPct).toBeNull();
    expect(bao.after.quizPct).toBe(80);
    const an = a.students.find((s) => s.name === 'An')!; // s1, standard
    expect(an.delta.quizStdPct).toBe(10);
    expect(a.caveats.map((c) => c.code)).toContain('difficulty_changed');
    const easier = a.levels.find((l) => l.level === 'easier')!;
    expect(easier).toMatchObject({ items: 2, students: 1, completionPct: 100, meanScorePct: 80 });
  });

  it('exam band: latest before vs latest after the start', () => {
    const a = analyzePersonalization(dataset());
    const bao = a.students.find((s) => s.name === 'Bảo')!;
    expect(bao.before.examBand).toBe(5.5);
    expect(bao.after.examBand).toBe(6);
    expect(bao.delta.examBand).toBe(0.5);
    expect(a.students.find((s) => s.name === 'Chi')!.flags).toContain('no_baseline');
  });

  it('weekly trend marks phases and level mix', () => {
    const a = analyzePersonalization(dataset());
    expect(a.weekly.map((x) => x.phase)).toEqual(['before', 'after', 'after']);
    expect(a.weekly[0].levels).toEqual({ easier: 0, standard: 4, harder: 0 });
    expect(a.weekly[1].levels).toEqual({ easier: 1, standard: 2, harder: 1 });
    expect(a.weekly[0].completionPct).toBe(88);
  });

  it('caveats: no control group, small sample, unbalanced periods, cold start, left', () => {
    const ds = dataset();
    ds.students.push({ id: 's9', name: 'Mới', joinedOn: W[1], leftOn: null });
    ds.work.push(w('w1', 's9', 'submitted', { evidenceAt: early(W[1]) }));
    ds.students[2].leftOn = '2026-11-28';
    const a = analyzePersonalization(ds);
    const codes = a.caveats.map((c) => c.code);
    expect(codes).toEqual(expect.arrayContaining(['no_control_group', 'small_sample', 'unbalanced_periods', 'cold_start_students', 'students_left']));
    expect(a.students.find((s) => s.name === 'Mới')!.flags).toContain('joined_after_start');
  });

  it('a chosen start week wins and is snapped to Monday', () => {
    const a = analyzePersonalization(dataset(), { startWeek: '2026-11-26' });
    expect(a.startWeek).toBe(W[2]);
    expect(a.startSource).toBe('chosen');
    expect(a.periods.before.weeks).toBe(2);
  });

  it('without any differentiation there is no after period', () => {
    const ds = dataset();
    ds.tasks = ds.tasks.map((t) => (t.groupId ? { ...t, groupId: null, level: null } : t));
    const a = analyzePersonalization(ds);
    expect(a.startWeek).toBeNull();
    expect(a.startSource).toBe('none');
    expect(a.caveats.map((c) => c.code)).toEqual(['no_start']);
    expect(a.comparisons.every((c) => c.n === 0)).toBe(true);
  });

  it('flags a mostly excused student and no after data', () => {
    const ds = dataset();
    ds.work = ds.work.map((x) => (x.studentId === 's3' ? { ...x, status: 'excused' as const } : x));
    const a = analyzePersonalization({ ...ds, asOf: '2026-11-15T00:00:00Z' }, { startWeek: W[1] });
    expect(a.students.find((s) => s.name === 'Dung')!.flags).toContain('mostly_excused');
    expect(a.caveats.map((c) => c.code)).toContain('no_after_data');
  });
});

describe('pseudonymize', () => {
  it('removes names and ids, and restores names in the answer', () => {
    const a = analyzePersonalization(dataset());
    const p = pseudonymize(a);
    const json = JSON.stringify(p.data);
    for (const n of ['An', 'Bảo', 'Chi', 'Dung', 'IELTS 6.0', '"s0"', 'c1']) expect(json).not.toContain(n);
    expect(p.data.students[0].name).toBe('HS-01');
    expect(p.restore('HS-01 và HS-04 tiến bộ; HS-99 không có.')).toBe('An và Dung tiến bộ; HS-99 không có.');
  });
  it('hides full and unique given names in the question', () => {
    const ds = dataset();
    ds.students[0].name = 'Nguyễn Gia Bảo';
    ds.students[1].name = 'Trần Thu An';
    ds.students[2].name = 'Lê Minh An';
    const p = pseudonymize(analyzePersonalization(ds));
    const codeOf = (n: string) => [...p.codes].find(([, v]) => v === n)![0];
    expect(p.hide('Vì sao Nguyễn Gia Bảo và bảo giảm? Còn Trần Thu An, An, Antony?'))
      .toBe(`Vì sao ${codeOf('Nguyễn Gia Bảo')} và ${codeOf('Nguyễn Gia Bảo')} giảm? Còn ${codeOf('Trần Thu An')}, An, Antony?`);
  });
});

describe('demo dataset', () => {
  it('is deterministic and splits after three weeks', () => {
    const input = { classId: 'c', className: 'Demo', today: '2026-12-16', students: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((n, i) => ({ id: `d${i}`, name: n })) };
    const ds = demoPersonalizationDataset(input);
    expect(JSON.stringify(demoPersonalizationDataset(input))).toBe(JSON.stringify(ds));
    const a = analyzePersonalization(ds);
    expect(a.startWeek).toBe('2026-11-23');
    expect(a.periods.before.weeks).toBe(3);
    expect(a.periods.after.weeks).toBe(3);
    expect(a.comparisons.find((c) => c.metric === 'completionPct')!.n).toBe(8);
    expect(a.levels.reduce((s, l) => s + l.items, 0)).toBe(8 * 3 * 3);
  });
});
