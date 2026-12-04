import { addDays, DEFAULT_TENANT_SETTINGS, localToday, weekStartOf } from '@domain/mod.ts';

export const TZ = DEFAULT_TENANT_SETTINGS.timezone;

export function currentWeek(now = new Date()) {
  const today = localToday(now, DEFAULT_TENANT_SETTINGS);
  const weekStart = weekStartOf(today);
  const days = Array.from({ length: 6 }, (_, i) => addDays(weekStart, i)); // Mon–Sat (BR-01)
  return { today, weekStart, days };
}

export function formatDate(date: string): string {
  return new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}

export function formatTime(iso: string): string {
  return new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', weekday: 'short', timeZone: TZ }).format(new Date(iso));
}
