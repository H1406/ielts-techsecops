// BR-11 teacher alerts.
import type { TenantSettings } from './config.ts';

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
