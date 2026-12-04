// BR-03 — the ONE completion formula used by every report and dashboard.
import { isCompleted, type SubmissionStatus } from './submission.ts';

export interface CompletionItem {
  status: SubmissionStatus;
  /** First qualifying evidence time (FR-D05). */
  evidenceAt?: Date | null;
  dueAt: Date;
}

export interface CompletionStats {
  assigned: number;
  excused: number;
  completed: number;
  onTime: number;
  /** null when nothing is assignable (all excused / none assigned): display as "—". */
  completionPct: number | null;
  onTimePct: number | null;
}

export function pct(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((100 * numerator) / denominator);
}

export function completionStats(items: readonly CompletionItem[]): CompletionStats {
  let excused = 0, completed = 0, onTime = 0;
  for (const it of items) {
    if (it.status === 'excused') { excused++; continue; }
    if (isCompleted(it.status)) {
      completed++;
      if (it.evidenceAt && it.evidenceAt.getTime() <= it.dueAt.getTime()) onTime++;
    }
  }
  const denom = items.length - excused;
  return {
    assigned: items.length,
    excused,
    completed,
    onTime,
    completionPct: pct(completed, denom),
    onTimePct: pct(onTime, denom),
  };
}
