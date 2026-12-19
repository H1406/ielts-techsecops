// Personalization impact analysis: how did a class perform BEFORE vs AFTER the teacher started giving students
// different difficulty levels (personalization.variant_groups / variant_assignments)?
//
// Pure functions only (no I/O). The same code runs in the web app (demo mode) and in the `api` Edge Function,
// which also hands a pseudonymised copy of the result to the DA agent.
//
// Rules this module keeps:
// - Completion and on-time rates use the ONE BR-03 formula (completionStats).
// - Progress is measured per student against their own earlier figures, never against peers (N8, BR-06).
//   Students are listed by name, never ranked (FR-I05 "no ranking").
// - Quiz scores of an easier/harder variant are not comparable with the standard version, so the headline quiz
//   metric uses standard-level (or non-variant) quizzes only; the raw score is reported separately with a caveat.
// - Diagnostic (entrance exam) tasks are not part of either period.
// - Every class-level verdict carries its sample size; with no control group it is correlation, not causation (FR-I04).
import { completionStats } from './completion.ts';
import type { AssessmentRow } from './bands.ts';
import type { Skill, SubmissionStatus } from './submission.ts';
import { addDays, weekStartOf, type LocalDate } from './time.ts';

export const VARIANT_LEVELS = ['easier', 'standard', 'harder'] as const;
export type VariantLevel = (typeof VARIANT_LEVELS)[number];

export interface PaStudent { id: string; name: string; joinedOn: LocalDate | null; leftOn: LocalDate | null }

export interface PaTask {
  id: string;
  weekStart: LocalDate;
  taskDate: LocalDate;
  /** ISO instant. */
  dueAt: string;
  skill: Skill;
  /** Entrance exam part: excluded from both periods. */
  diagnostic: boolean;
  /** Variant group when the task is one level of a differentiated exercise. */
  groupId: string | null;
  level: VariantLevel | null;
}

export interface PaWork {
  taskId: string;
  studentId: string;
  status: SubmissionStatus;
  /** ISO instant of the first qualifying evidence (FR-D05). */
  evidenceAt: string | null;
  /** Counted (latest) quiz attempt, 0–100. */
  scorePct: number | null;
  /** W/S overall band of the grade (0–9). */
  band: number | null;
}

export interface PaAssignment { taskId: string; studentId: string; level: VariantLevel }
export interface PaAssessment extends AssessmentRow { studentId: string }

export interface PaDataset {
  classId: string;
  className: string;
  /** ISO instant: tasks due after it are not counted yet. */
  asOf: string;
  students: PaStudent[];
  tasks: PaTask[];
  work: PaWork[];
  assignments: PaAssignment[];
  assessments: PaAssessment[];
}

export const PA_METRICS = ['completionPct', 'onTimePct', 'quizStdPct', 'quizPct', 'wsBand', 'examBand'] as const;
export type PaMetric = (typeof PA_METRICS)[number];

export interface PeriodMetrics {
  weeks: number;
  assigned: number;
  completed: number;
  excused: number;
  completionPct: number | null;
  onTimePct: number | null;
  /** Mean counted score of standard-level and non-variant quizzes: comparable across periods. */
  quizStdPct: number | null;
  /** Mean counted score of every quiz, any level: NOT comparable once levels differ. */
  quizPct: number | null;
  quizCount: number;
  /** Mean W/S overall band of graded work, 1 decimal. */
  wsBand: number | null;
  wsCount: number;
  /** Latest assessment overall band in the period (baseline / mock / real exam). */
  examBand: number | null;
}

export type StudentFlag = 'joined_after_start' | 'left_class' | 'no_baseline' | 'mostly_excused';

export interface StudentImpact {
  studentId: string;
  name: string;
  before: PeriodMetrics;
  after: PeriodMetrics;
  /** after − before, null when either side is missing. */
  delta: Record<PaMetric, number | null>;
  /** Level assignments in the after period. */
  levels: Record<VariantLevel, number>;
  flags: StudentFlag[];
}

export type Verdict = 'improved' | 'declined' | 'no_clear_change' | 'insufficient_data';

export interface MetricComparison {
  metric: PaMetric;
  /** Mean over students who have a value in that period. */
  before: number | null;
  after: number | null;
  /** Paired: only students with a value in both periods. */
  n: number;
  meanDiff: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  improved: number;
  declined: number;
  unchanged: number;
  verdict: Verdict;
}

export interface WeekPoint {
  weekStart: LocalDate;
  phase: 'before' | 'after';
  students: number;
  assigned: number;
  completionPct: number | null;
  onTimePct: number | null;
  quizStdPct: number | null;
  wsBand: number | null;
  levels: Record<VariantLevel, number>;
}

export interface LevelSummary {
  level: VariantLevel;
  items: number;
  students: number;
  completionPct: number | null;
  meanScorePct: number | null;
}

export type CaveatCode =
  | 'no_start' | 'no_control_group' | 'small_sample' | 'unbalanced_periods' | 'difficulty_changed'
  | 'cold_start_students' | 'students_left' | 'no_after_data';

export interface Caveat { code: CaveatCode; count?: number }

export interface ImpactAnalysis {
  classId: string;
  className: string;
  asOf: string;
  /** Monday of the first personalized week; null when none was found and none was given. */
  startWeek: LocalDate | null;
  startSource: 'detected' | 'chosen' | 'none';
  periods: { before: { from: LocalDate | null; to: LocalDate | null; weeks: number }; after: { from: LocalDate | null; to: LocalDate | null; weeks: number } };
  comparisons: MetricComparison[];
  weekly: WeekPoint[];
  levels: LevelSummary[];
  students: StudentImpact[];
  caveats: Caveat[];
}

// ----------------------------------------------------------------------------- helpers

const round1 = (v: number) => Math.round(v * 10) / 10;
const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const emptyLevels = (): Record<VariantLevel, number> => ({ easier: 0, standard: 0, harder: 0 });

/** Two-sided 95% Student t quantiles for df 1..30 (beyond: normal 1.96). */
const T95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145, 2.131,
  2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042];
export function t95(df: number): number {
  if (df < 1) return Number.NaN;
  return df <= 30 ? T95[df - 1] : 1.96;
}

/** Below this many paired students a verdict is not given. */
export const MIN_PAIRED = 4;
/** Below this many paired students the result carries a small-sample caveat. */
export const SMALL_SAMPLE = 8;
/** A per-student change smaller than this counts as "unchanged" (percentage points / band). */
const UNCHANGED: Record<PaMetric, number> = { completionPct: 5, onTimePct: 5, quizStdPct: 5, quizPct: 5, wsBand: 0.25, examBand: 0.25 };

/** Paired comparison of per-student values; higher is better for every metric here. */
export function pairedComparison(metric: PaMetric, pairs: readonly { before: number | null; after: number | null }[]): MetricComparison {
  const b = pairs.flatMap((p) => (p.before == null ? [] : [p.before]));
  const a = pairs.flatMap((p) => (p.after == null ? [] : [p.after]));
  const diffs = pairs.flatMap((p) => (p.before == null || p.after == null ? [] : [p.after - p.before]));
  const n = diffs.length;
  const md = mean(diffs);
  let ciLow: number | null = null, ciHigh: number | null = null;
  if (n >= 2 && md != null) {
    const sd = Math.sqrt(diffs.reduce((s, d) => s + (d - md) ** 2, 0) / (n - 1));
    const half = t95(n - 1) * (sd / Math.sqrt(n));
    ciLow = md - half;
    ciHigh = md + half;
  }
  const eps = UNCHANGED[metric];
  const improved = diffs.filter((d) => d >= eps).length;
  const declined = diffs.filter((d) => d <= -eps).length;
  let verdict: Verdict = 'insufficient_data';
  if (n >= MIN_PAIRED && ciLow != null && ciHigh != null) {
    verdict = ciLow > 0 ? 'improved' : ciHigh < 0 ? 'declined' : 'no_clear_change';
  }
  const r = (v: number | null) => (v == null ? null : round1(v));
  return { metric, before: r(mean(b)), after: r(mean(a)), n, meanDiff: r(md), ciLow: r(ciLow), ciHigh: r(ciHigh), improved, declined, unchanged: n - improved - declined, verdict };
}

/**
 * Monday of the first week in which one exercise was given in two or more levels: the point where every student
 * no longer does the same work. Null when the class has never been differentiated.
 */
export function detectStartWeek(tasks: readonly PaTask[]): LocalDate | null {
  const levelsByGroup = new Map<string, { week: LocalDate; levels: Set<VariantLevel> }>();
  for (const t of tasks) {
    if (!t.groupId || !t.level) continue;
    const g = levelsByGroup.get(t.groupId) ?? { week: t.weekStart, levels: new Set() };
    g.levels.add(t.level);
    if (t.weekStart < g.week) g.week = t.weekStart;
    levelsByGroup.set(t.groupId, g);
  }
  let start: LocalDate | null = null;
  for (const g of levelsByGroup.values()) if (g.levels.size >= 2 && (start == null || g.week < start)) start = g.week;
  return start;
}

const enrolledOn = (s: PaStudent, d: LocalDate) => (!s.joinedOn || s.joinedOn <= d) && (!s.leftOn || d < s.leftOn);

interface Item { task: PaTask; studentId: string; status: SubmissionStatus; evidenceAt: string | null; scorePct: number | null; band: number | null; level: VariantLevel | null }

/** Every (task, student) pair that counts: variant tasks only for their assignees, other tasks for everyone enrolled that day. */
export function assignedItems(ds: PaDataset): Item[] {
  const asOf = new Date(ds.asOf).getTime();
  const work = new Map(ds.work.map((w) => [`${w.taskId}:${w.studentId}`, w]));
  const assigned = new Map(ds.assignments.map((a) => [`${a.taskId}:${a.studentId}`, a.level]));
  const out: Item[] = [];
  for (const task of ds.tasks) {
    if (task.diagnostic || new Date(task.dueAt).getTime() > asOf) continue;
    for (const s of ds.students) {
      const key = `${task.id}:${s.id}`;
      const w = work.get(key);
      const isAssigned = task.groupId ? assigned.has(key) || !!w : !!w || enrolledOn(s, task.taskDate);
      if (!isAssigned) continue;
      out.push({
        task, studentId: s.id, status: w?.status ?? 'not_started', evidenceAt: w?.evidenceAt ?? null,
        scorePct: w?.scorePct ?? null, band: w?.band ?? null, level: task.groupId ? (assigned.get(key) ?? task.level) : null,
      });
    }
  }
  return out;
}

function periodMetrics(items: readonly Item[], exam: number | null): PeriodMetrics {
  const stats = completionStats(items.map((i) => ({ status: i.status, evidenceAt: i.evidenceAt ? new Date(i.evidenceAt) : null, dueAt: new Date(i.task.dueAt) })));
  const quiz = items.filter((i) => i.scorePct != null && i.task.skill !== 'writing' && i.task.skill !== 'speaking');
  const std = quiz.filter((i) => i.level == null || i.level === 'standard');
  const ws = items.filter((i) => i.band != null && (i.task.skill === 'writing' || i.task.skill === 'speaking'));
  const r = (v: number | null, f: (x: number) => number) => (v == null ? null : f(v));
  return {
    weeks: new Set(items.map((i) => i.task.weekStart)).size,
    assigned: stats.assigned, completed: stats.completed, excused: stats.excused,
    completionPct: stats.completionPct, onTimePct: stats.onTimePct,
    quizStdPct: r(mean(std.map((i) => i.scorePct!)), Math.round),
    quizPct: r(mean(quiz.map((i) => i.scorePct!)), Math.round),
    quizCount: quiz.length,
    wsBand: r(mean(ws.map((i) => i.band!)), round1),
    wsCount: ws.length,
    examBand: exam,
  };
}

function latestBand(rows: readonly PaAssessment[]): number | null {
  const withOverall = rows.filter((r) => r.overall != null).sort((a, b) => a.takenOn.localeCompare(b.takenOn));
  return withOverall.length ? withOverall[withOverall.length - 1].overall! : null;
}

// ----------------------------------------------------------------------------- main entry

export function analyzePersonalization(ds: PaDataset, opts: { startWeek?: LocalDate | null } = {}): ImpactAnalysis {
  const chosen = opts.startWeek ? weekStartOf(opts.startWeek) : null;
  const detected = chosen ? null : detectStartWeek(ds.tasks);
  const startWeek = chosen ?? detected;
  const startSource: ImpactAnalysis['startSource'] = chosen ? 'chosen' : detected ? 'detected' : 'none';
  const phaseOf = (week: LocalDate): 'before' | 'after' => (startWeek && week >= startWeek ? 'after' : 'before');

  const items = assignedItems(ds);
  const byStudent = new Map<string, Item[]>();
  for (const it of items) byStudent.set(it.studentId, [...(byStudent.get(it.studentId) ?? []), it]);

  const students: StudentImpact[] = [...ds.students]
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'))
    .map((s) => {
      const mine = byStudent.get(s.id) ?? [];
      const before = mine.filter((i) => phaseOf(i.task.weekStart) === 'before');
      const after = startWeek ? mine.filter((i) => phaseOf(i.task.weekStart) === 'after') : [];
      const exams = ds.assessments.filter((a) => a.studentId === s.id);
      const examBefore = latestBand(exams.filter((a) => !startWeek || a.takenOn < startWeek));
      const examAfter = startWeek ? latestBand(exams.filter((a) => a.takenOn >= startWeek)) : null;
      const pb = periodMetrics(before, examBefore);
      const pa = periodMetrics(after, examAfter);
      const delta = Object.fromEntries(PA_METRICS.map((m) => {
        const x = pb[m], y = pa[m];
        return [m, x == null || y == null ? null : round1(y - x)];
      })) as Record<PaMetric, number | null>;
      const levels = emptyLevels();
      for (const i of after) if (i.level) levels[i.level]++;
      const flags: StudentFlag[] = [];
      if (startWeek && before.length === 0 && after.length > 0) flags.push('joined_after_start');
      if (s.leftOn) flags.push('left_class');
      if (!exams.some((a) => a.kind === 'baseline')) flags.push('no_baseline');
      if (mine.length > 0 && mine.filter((i) => i.status === 'excused').length * 2 >= mine.length) flags.push('mostly_excused');
      return { studentId: s.id, name: s.name, before: pb, after: pa, delta, levels, flags };
    });

  const comparisons = PA_METRICS.map((m) => pairedComparison(m, students.map((s) => ({ before: s.before[m], after: s.after[m] }))));

  // Weekly class trend (BR-03 over all items of the week).
  const weeks = [...new Set(items.map((i) => i.task.weekStart))].sort();
  const weekly: WeekPoint[] = weeks.map((w) => {
    const wi = items.filter((i) => i.task.weekStart === w);
    const m = periodMetrics(wi, null);
    const levels = emptyLevels();
    for (const i of wi) if (i.level) levels[i.level]++;
    return {
      weekStart: w, phase: phaseOf(w), students: new Set(wi.map((i) => i.studentId)).size, assigned: m.assigned,
      completionPct: m.completionPct, onTimePct: m.onTimePct, quizStdPct: m.quizStdPct, wsBand: m.wsBand, levels,
    };
  });

  // By level, after period only (where levels actually differ).
  const afterVariant = items.filter((i) => i.level && phaseOf(i.task.weekStart) === 'after');
  const levels: LevelSummary[] = VARIANT_LEVELS.map((level) => {
    const li = afterVariant.filter((i) => i.level === level);
    const m = periodMetrics(li, null);
    return { level, items: li.length, students: new Set(li.map((i) => i.studentId)).size, completionPct: m.completionPct, meanScorePct: m.quizPct };
  });

  const beforeWeeks = weekly.filter((w) => w.phase === 'before');
  const afterWeeks = weekly.filter((w) => w.phase === 'after');
  const caveats: Caveat[] = [];
  if (!startWeek) caveats.push({ code: 'no_start' });
  else {
    caveats.push({ code: 'no_control_group' });
    if (afterWeeks.length === 0) caveats.push({ code: 'no_after_data' });
    const paired = Math.max(...comparisons.slice(0, 2).map((c) => c.n));
    if (paired < SMALL_SAMPLE) caveats.push({ code: 'small_sample', count: paired });
    if (beforeWeeks.length < 2 || afterWeeks.length < 2 || Math.max(beforeWeeks.length, afterWeeks.length) > 2 * Math.min(beforeWeeks.length, afterWeeks.length)) {
      caveats.push({ code: 'unbalanced_periods' });
    }
    if (afterVariant.some((i) => i.level !== 'standard')) caveats.push({ code: 'difficulty_changed' });
    const cold = students.filter((s) => s.flags.includes('joined_after_start')).length;
    if (cold) caveats.push({ code: 'cold_start_students', count: cold });
  }
  const left = students.filter((s) => s.flags.includes('left_class')).length;
  if (left) caveats.push({ code: 'students_left', count: left });

  const range = (ws: WeekPoint[]) => ({ from: ws[0]?.weekStart ?? null, to: ws.length ? addDays(ws[ws.length - 1].weekStart, 6) : null, weeks: ws.length });

  return {
    classId: ds.classId, className: ds.className, asOf: ds.asOf, startWeek, startSource,
    periods: { before: range(beforeWeeks), after: range(afterWeeks) },
    comparisons, weekly, levels, students, caveats,
  };
}

// ----------------------------------------------------------------------------- privacy for the DA agent

/**
 * Copy of an analysis without names or ids, for an external model: students become HS-01, HS-02, … (in the
 * name order above, which is not a ranking). `hide` replaces the class's student names in the teacher's question
 * (full name, or the given name when only one student has it); `restore` turns the codes in the model's answer
 * back into names, which only the teacher sees.
 */
export function pseudonymize(a: ImpactAnalysis): {
  data: ImpactAnalysis; codes: Map<string, string>; hide: (text: string) => string; restore: (text: string) => string;
} {
  const codes = new Map<string, string>(); // code → name
  const students = a.students.map((s, i) => {
    const code = `HS-${String(i + 1).padStart(2, '0')}`;
    codes.set(code, s.name);
    return { ...s, studentId: code, name: code };
  });
  const data: ImpactAnalysis = { ...a, classId: 'class', className: 'class', students };
  const restore = (text: string) => text.replace(/\bHS-(\d{2,3})\b/g, (m) => codes.get(m) ?? m);

  const given = new Map<string, string[]>();
  for (const [code, name] of codes) {
    const g = name.trim().normalize('NFC').split(/\s+/).pop()!.toLocaleLowerCase('vi');
    given.set(g, [...(given.get(g) ?? []), code]);
  }
  const terms: [string, string][] = [
    ...[...codes].map(([code, name]) => [name.trim().normalize('NFC'), code] as [string, string]),
    ...[...given].filter(([, cs]) => cs.length === 1).map(([g, cs]) => [g, cs[0]] as [string, string]),
  ].filter(([t]) => t.length >= 2).sort((x, y) => y[0].length - x[0].length);
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hide = (text: string) => terms.reduce(
    (acc, [term, code]) => acc.replace(new RegExp(`(^|[^\\p{L}])${esc(term)}(?![\\p{L}])`, 'giu'), (_m, pre: string) => `${pre}${code}`),
    text.normalize('NFC'),
  );
  return { data, codes, hide, restore };
}
