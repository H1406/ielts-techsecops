// BR-11 teacher alerts.
import { completionStats } from './completion.ts';
import type { TenantSettings } from './config.ts';
import { isCompleted, type SubmissionStatus } from './submission.ts';
import { addDays, zonedToInstant } from './time.ts';

export interface TaskDay {
  date: string;           // YYYY-MM-DD (Mon–Sat)
  hasTasks: boolean;
  /** true when every task of that day reached a completed status (or was excused). */
  allDone: boolean;
  /** true once the day's due time has passed. */
  duePassed: boolean;
}

/**
 * True when the student has not submitted on `n` consecutive task days (days with no tasks are skipped,
 * days whose due time hasn't passed don't count yet).
 */
export function hasConsecutiveMissed(days: readonly TaskDay[], n: number): boolean {
  let run = 0;
  for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!d.hasTasks || !d.duePassed) continue;
    run = d.allDone ? 0 : run + 1;
    if (run >= n) return true;
  }
  return false;
}

/** Thursday 23:59 check: completion below threshold (null completion = nothing assignable → no alert). */
export function isLowCompletion(completionPct: number | null, s: TenantSettings): boolean {
  return completionPct !== null && completionPct < s.alerts.lowCompletion.thresholdPct;
}

export type AlertKind = 'consecutive_missed' | 'low_completion';

/** Unique key (BR-11: max 1 alert per type per student per week). */
export const alertKey = (studentId: string, kind: AlertKind, weekStart: string) => `${kind}:${studentId}:${weekStart}`;

// ---------------------------------------------------------------------------------------------
// detect_alerts job: one pass over a week's released tasks per student (BR-11).
// ---------------------------------------------------------------------------------------------

export interface AlertTaskRow {
  studentId: string;
  classId: string;
  taskDate: string;     // YYYY-MM-DD
  dueAt: Date;
  status: SubmissionStatus;
}

export interface DetectedAlert {
  studentId: string;
  classId: string;
  kind: AlertKind;
  /** Facts the teacher sees in the dashboard; never shown to students or guardians. */
  detail: Record<string, unknown>;
}

/**
 * Evaluates both BR-11 rules for a week as of `now`.
 * • consecutive_missed: `consecutiveMissedDays` task days in a row whose due time passed with work not done.
 * • low_completion: only once the threshold moment (default Thursday 23:59) has passed, over tasks dated up to it.
 * Excused tasks count as done for the day rule and are excluded by the BR-03 formula for the rate.
 */
export function detectAlerts(rows: readonly AlertTaskRow[], weekStart: string, now: Date, s: TenantSettings): DetectedAlert[] {
  const byStudent = new Map<string, AlertTaskRow[]>();
  for (const r of rows) {
    const key = `${r.studentId}|${r.classId}`;
    (byStudent.get(key) ?? byStudent.set(key, []).get(key)!).push(r);
  }
  const lowAt = zonedToInstant(addDays(weekStart, s.alerts.lowCompletion.isoDow - 1), s.alerts.lowCompletion.time, s.timezone);
  const lowCutDate = addDays(weekStart, s.alerts.lowCompletion.isoDow - 1);
  const out: DetectedAlert[] = [];

  for (const list of byStudent.values()) {
    const { studentId, classId } = list[0];
    const days = new Map<string, TaskDay>();
    for (const r of list) {
      const d = days.get(r.taskDate) ?? { date: r.taskDate, hasTasks: true, allDone: true, duePassed: true };
      const done = isCompleted(r.status) || r.status === 'excused';
      d.allDone &&= done;
      d.duePassed &&= r.dueAt.getTime() <= now.getTime();
      days.set(r.taskDate, d);
    }
    const ordered = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
    const n = s.alerts.consecutiveMissedDays;
    if (hasConsecutiveMissed(ordered, n)) {
      const missedDays = ordered.filter((d) => d.duePassed && !d.allDone).map((d) => d.date);
      out.push({ studentId, classId, kind: 'consecutive_missed', detail: { days: missedDays } });
    }
    if (now.getTime() > lowAt.getTime()) {
      const upto = list.filter((r) => r.taskDate <= lowCutDate);
      const stats = completionStats(upto.map((r) => ({ status: r.status, dueAt: r.dueAt })));
      if (isLowCompletion(stats.completionPct, s)) {
        out.push({ studentId, classId, kind: 'low_completion', detail: { completed: stats.completed, assignable: stats.assigned - stats.excused } });
      }
    }
  }
  return out;
}
