import { addDays, DEFAULT_TENANT_SETTINGS, localToday, weekStartOf, zonedParts } from '@domain/mod.ts';

export const TZ = DEFAULT_TENANT_SETTINGS.timezone;

export function currentWeek(now = new Date()) {
  const today = localToday(now, DEFAULT_TENANT_SETTINGS);
  const weekStart = weekStartOf(today);
  const days = Array.from({ length: 6 }, (_, i) => addDays(weekStart, i)); // Mon–Sat (BR-01)
  return { today, weekStart, days };
}

/** "05/01" for a business date (dd/mm, as written in Vietnam; built by hand so every ICU build agrees). */
export function formatDate(date: string): string {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

/** "30/11 – 06/12" for a Monday. */
export function formatWeekRange(weekStart: string): string {
  return `${formatDate(weekStart)} – ${formatDate(addDays(weekStart, 6))}`;
}

export function formatTime(iso: string): string {
  return new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', weekday: 'short', timeZone: TZ }).format(new Date(iso));
}

export function formatClock(iso: string): string {
  return new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(new Date(iso));
}

/** "23:59 03/12" in the tenant timezone. */
export function formatDateTime(iso: string): string {
  const p = zonedParts(new Date(iso), TZ);
  return `${p.time} ${formatDate(p.date)}`;
}

/** Trigger a browser download of text content (FR-K01 export). */
export function downloadText(filename: string, text: string, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
