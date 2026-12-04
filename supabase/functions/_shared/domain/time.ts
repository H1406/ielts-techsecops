// Tenant-timezone date helpers. Business dates are 'YYYY-MM-DD' strings in the tenant timezone;
// instants are JS Dates (UTC). Never use the host timezone for business rules.

import type { HHMM, TenantSettings } from './config.ts';

export type LocalDate = string; // 'YYYY-MM-DD'

export interface ZonedParts {
  date: LocalDate;
  time: string; // 'HH:MM'
  isoDow: number; // 1 = Monday … 7 = Sunday
  minutesOfDay: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatterCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    formatterCache.set(tz, f);
  }
  return f;
}

function rawParts(instant: Date, tz: string) {
  const p: Record<string, string> = {};
  for (const part of formatter(tz).formatToParts(instant)) p[part.type] = part.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, s: +p.second };
}

export function parseHHMM(t: HHMM): number {
  const m = /^(\d{2}):(\d{2})$/.exec(t);
  if (!m) throw new Error(`invalid time "${t}"`);
  const h = +m[1], min = +m[2];
  if (h > 23 || min > 59) throw new Error(`invalid time "${t}"`);
  return h * 60 + min;
}

export function isoDowOf(date: LocalDate): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function zonedParts(instant: Date, tz: string): ZonedParts {
  const { y, m, d, h, min } = rawParts(instant, tz);
  const date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return {
    date,
    time: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`,
    isoDow: isoDowOf(date),
    minutesOfDay: h * 60 + min,
  };
}

function offsetMinutes(instant: Date, tz: string): number {
  const { y, m, d, h, min, s } = rawParts(instant, tz);
  const asUtc = Date.UTC(y, m - 1, d, h, min, s);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

/** The instant at local `date` + `time` in `tz`. */
export function zonedToInstant(date: LocalDate, time: HHMM, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const minutes = parseHHMM(time);
  const guess = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  const off1 = offsetMinutes(new Date(guess), tz);
  let t = guess - off1 * 60000;
  const off2 = offsetMinutes(new Date(t), tz);
  if (off2 !== off1) t = guess - off2 * 60000;
  return new Date(t);
}

/** BR-01: Monday of the week containing `date`. */
export function weekStartOf(date: LocalDate): LocalDate {
  return addDays(date, 1 - isoDowOf(date));
}

/** BR-01: tasks only Monday–Saturday. */
export function isTaskDay(date: LocalDate): boolean {
  return isoDowOf(date) <= 6;
}

/** BR-05: weekly cutoff instant (default Sunday 12:00 local) for the week starting `weekStart`. */
export function cutoffInstant(weekStart: LocalDate, s: TenantSettings): Date {
  return zonedToInstant(addDays(weekStart, s.cutoff.isoDow - 1), s.cutoff.time, s.timezone);
}

/** BR-05: default due = 23:59 local on the task day. */
export function defaultDueAt(taskDate: LocalDate, s: TenantSettings): Date {
  return zonedToInstant(taskDate, s.defaultDueTime, s.timezone);
}

/** Today's local date in the tenant timezone. */
export function localToday(now: Date, s: TenantSettings): LocalDate {
  return zonedParts(now, s.timezone).date;
}
