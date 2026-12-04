// BR-08 reminders (max 2/day, quiet hours) and FR-F04 grading notifications.
import { LIMITS, type HHMM, type TenantSettings } from './config.ts';
import { parseHHMM } from './time.ts';

/** True when `time` falls inside [start, end) — handles windows that wrap midnight (22:00–07:00). */
export function inWindow(time: HHMM, start: HHMM, end: HHMM): boolean {
  const t = parseHHMM(time), s = parseHHMM(start), e = parseHHMM(end);
  return s <= e ? t >= s && t < e : t >= s || t < e;
}

/** Quiet hours are the union of the tenant setting and the hard BR-08 window. */
export function isQuietTime(time: HHMM, s: TenantSettings): boolean {
  return inWindow(time, s.quietHours.start, s.quietHours.end) ||
    inWindow(time, LIMITS.quietHours.start, LIMITS.quietHours.end);
}

/** Validate teacher-edited reminder settings: they may move times but never exceed BR-08 limits. */
export function validateReminderSettings(s: TenantSettings): string[] {
  const errors: string[] = [];
  if (s.maxRemindersPerDay > LIMITS.maxRemindersPerDay) errors.push('max_reminders_exceeded');
  for (const [k, t] of Object.entries(s.reminderTimes)) {
    if (isQuietTime(t, s)) errors.push(`reminder_${k}_in_quiet_hours`);
  }
  if (parseHHMM(s.reminderTimes.morning) >= parseHHMM(s.reminderTimes.evening)) errors.push('morning_after_evening');
  return errors;
}

export type ReminderKind = 'morning' | 'evening';

export interface ReminderContext {
  kind: ReminderKind;
  localTime: HHMM;             // time the job is evaluating, tenant-local
  sentToday: number;           // BR-08 reminders already sent to this student today
  tasksToday: number;          // released tasks for today
  unsubmittedToday: number;    // of those, not yet completed
  prefs: { morning: boolean; evening: boolean }; // FR-G03
  enrolledActive: boolean;     // FR-B04: none after leaving
}

export type ReminderDecision = { send: true } | { send: false; reason: string };

export function decideReminder(c: ReminderContext, s: TenantSettings): ReminderDecision {
  if (!c.enrolledActive) return { send: false, reason: 'not_enrolled' };
  if (!c.prefs[c.kind]) return { send: false, reason: 'opted_out' };
  if (isQuietTime(c.localTime, s)) return { send: false, reason: 'quiet_hours' };
  if (c.sentToday >= Math.min(s.maxRemindersPerDay, LIMITS.maxRemindersPerDay)) return { send: false, reason: 'daily_cap' };
  if (c.tasksToday === 0) return { send: false, reason: 'no_tasks' };
  if (c.kind === 'evening' && c.unsubmittedToday === 0) return { send: false, reason: 'all_submitted' };
  return { send: true };
}

/** Idempotency key for notifications.dedupe_key (NFR-R02). */
export function reminderDedupeKey(studentId: string, kind: ReminderKind, localDate: string): string {
  return `reminder:${kind}:${studentId}:${localDate}`;
}

/** FR-G02: reminder payloads must never carry scores. Throws if a score-like field is present. */
export function assertNoScores(payload: Record<string, unknown>): void {
  const banned = /^(band|score|overall|grade|criteria|points?)$/i;
  const walk = (o: unknown) => {
    if (o && typeof o === 'object') {
      for (const [k, v] of Object.entries(o)) {
        if (banned.test(k)) throw new Error(`notification payload must not contain "${k}" (FR-G02)`);
        walk(v);
      }
    }
  };
  walk(payload);
}
