// FR-C01/C02/C03/C05 authoring validation.
import type { TenantSettings } from './config.ts';
import { addDays, cutoffInstant, isTaskDay, isoDowOf, weekStartOf } from './time.ts';
import { allowedEvidence, type EvidenceType, type Skill } from './submission.ts';

export interface TaskDraft {
  taskDate?: string;
  skill?: Skill;
  evidenceType?: EvidenceType;
  estMinutes?: number;
  dueAt?: Date;
  title?: string;
}

export type TaskError =
  | 'missing_skill' | 'missing_evidence' | 'missing_due' | 'missing_date' | 'missing_title'
  | 'sunday_not_allowed' | 'outside_week' | 'due_after_cutoff' | 'evidence_not_allowed' | 'invalid_minutes';

/** FR-C02 + BR-01 + BR-04 + BR-05. `weekStart` is the challenge's Monday. */
export function validateTask(t: TaskDraft, weekStart: string, s: TenantSettings): TaskError[] {
  const e: TaskError[] = [];
  if (!t.title?.trim()) e.push('missing_title');
  if (!t.skill) e.push('missing_skill');
  if (!t.evidenceType) e.push('missing_evidence');
  if (!t.dueAt) e.push('missing_due');
  if (!t.taskDate) e.push('missing_date');
  if (t.estMinutes === undefined || t.estMinutes < 1 || t.estMinutes > 240) e.push('invalid_minutes');
  if (t.taskDate) {
    if (!isTaskDay(t.taskDate)) e.push('sunday_not_allowed');
    else if (weekStartOf(t.taskDate) !== weekStart) e.push('outside_week');
  }
  if (t.dueAt && t.dueAt.getTime() > cutoffInstant(weekStart, s).getTime()) e.push('due_after_cutoff');
  if (t.skill && t.evidenceType && !allowedEvidence(t.skill).includes(t.evidenceType)) e.push('evidence_not_allowed');
  return e;
}

/** FR-C05: days whose estimated total is outside the configured range (warn, never block). */
export function dailyLoadWarnings(tasks: readonly { taskDate: string; estMinutes: number }[], s: TenantSettings) {
  const totals = new Map<string, number>();
  for (const t of tasks) totals.set(t.taskDate, (totals.get(t.taskDate) ?? 0) + t.estMinutes);
  return [...totals.entries()]
    .filter(([, m]) => m < s.dailyLoadMinutes.min || m > s.dailyLoadMinutes.max)
    .map(([date, minutes]) => ({ date, minutes, kind: minutes < s.dailyLoadMinutes.min ? 'under' as const : 'over' as const }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** FR-C03: shift template tasks (dayOffset 0 = Monday … 5 = Saturday) into a target week. */
export function shiftToWeek<T extends { dayOffset: number }>(tasks: readonly T[], weekStart: string): (T & { taskDate: string })[] {
  if (isoDowOf(weekStart) !== 1) throw new Error('weekStart must be a Monday');
  return tasks.map((t) => {
    if (t.dayOffset < 0 || t.dayOffset > 5) throw new Error('dayOffset must be 0..5 (Mon–Sat)');
    return { ...t, taskDate: addDays(weekStart, t.dayOffset) };
  });
}
