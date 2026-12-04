// Week calendar shaping for the student and class calendars (BR-01, BR-02, BR-03). Pure, no I/O.
import type { TenantSettings } from './config.ts';
import { completionStats } from './completion.ts';
import { isCompleted, SUBMISSION_STATUSES, type SubmissionStatus } from './submission.ts';
import { addDays, isoDowOf, isTaskDay, weekStartOf, type LocalDate } from './time.ts';

export interface CalendarDay<T> {
  date: LocalDate;
  isoDow: number;
  /** BR-01: tasks only Monday–Saturday. */
  isTaskDay: boolean;
  /** BR-05: the day the weekly cutoff falls on (default Sunday 12:00). */
  isCutoffDay: boolean;
  isToday: boolean;
  isPast: boolean;
  items: T[];
}

/** The 7 days Monday → Sunday of the week starting `weekStart`, with items bucketed by `taskDate`. */
export function buildWeekCalendar<T extends { taskDate: LocalDate }>(
  weekStart: LocalDate, today: LocalDate, items: readonly T[], s: Pick<TenantSettings, 'cutoff'>,
): CalendarDay<T>[] {
  if (weekStartOf(weekStart) !== weekStart) throw new Error(`weekStart ${weekStart} is not a Monday`);
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(weekStart, i);
    const isoDow = isoDowOf(date);
    return {
      date, isoDow,
      isTaskDay: isTaskDay(date),
      isCutoffDay: isoDow === s.cutoff.isoDow,
      isToday: date === today,
      isPast: date < today,
      items: items.filter((t) => t.taskDate === date),
    };
  });
}

/** Monday of the week `delta` weeks away from `weekStart`. */
export const shiftWeek = (weekStart: LocalDate, delta: number): LocalDate => addDays(weekStartOf(weekStart), 7 * delta);

/** Parse a `?week=` value; anything that is not a valid date snaps to the Monday of `fallback`'s week. */
export function parseWeekParam(raw: string | null | undefined, fallback: LocalDate): LocalDate {
  if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(`${raw}T00:00:00Z`))
      && new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) === raw) {
    return weekStartOf(raw);
  }
  return weekStartOf(fallback);
}

export type StatusCounts = Record<SubmissionStatus, number>;

export function statusCounts(statuses: readonly SubmissionStatus[]): StatusCounts {
  const out = Object.fromEntries(SUBMISSION_STATUSES.map((s) => [s, 0])) as StatusCounts;
  for (const s of statuses) out[s]++;
  return out;
}

/** "done of assignable" for one day or one task column: excused work is not assignable (BR-03). */
export function doneOf(statuses: readonly SubmissionStatus[]): { done: number; total: number } {
  let done = 0, total = 0;
  for (const s of statuses) {
    if (s === 'excused') continue;
    total++;
    if (isCompleted(s)) done++;
  }
  return { done, total };
}

/**
 * Week figures for one student, from tasks whose day has arrived (released up to `today`), using
 * the single BR-03 formula. Future tasks are not yet assignable, so they don't drag the rate down.
 */
export function weekFigures(
  items: readonly { taskDate: LocalDate; status: SubmissionStatus; dueAt: string; evidenceAt?: string | null }[],
  today: LocalDate,
) {
  return completionStats(items.filter((i) => i.taskDate <= today).map((i) => ({
    status: i.status, dueAt: new Date(i.dueAt), evidenceAt: i.evidenceAt ? new Date(i.evidenceAt) : null,
  })));
}

/** Students who had work due on `date` and have not completed any of it — "who didn't submit yesterday" (FR-I01). */
export function notSubmittedOn<R extends { cells: { date: LocalDate; statuses: SubmissionStatus[] }[] }>(rows: readonly R[], date: LocalDate): R[] {
  return rows.filter((r) => {
    const st = r.cells.find((c) => c.date === date)?.statuses.filter((s) => s !== 'excused') ?? [];
    return st.length > 0 && st.some((s) => !isCompleted(s));
  });
}
