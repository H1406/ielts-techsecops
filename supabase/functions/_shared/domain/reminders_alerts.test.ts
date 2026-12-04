import { describe, expect, it } from 'vitest';
import { DEFAULT_TENANT_SETTINGS as S, resolveSettings } from './config.ts';
import { assertNoScores, decideReminder, inWindow, isQuietTime, reminderDedupeKey, validateReminderSettings, type ReminderContext } from './reminders.ts';
import { alertKey, hasConsecutiveMissed, isLowCompletion } from './alerts.ts';

const base: ReminderContext = {
  kind: 'morning', localTime: '07:00', sentToday: 0, tasksToday: 2, unsubmittedToday: 2,
  prefs: { morning: true, evening: true }, enrolledActive: true,
};

describe('BR-08 reminders', () => {
  it('quiet hours wrap midnight', () => {
    expect(inWindow('23:00', '22:00', '07:00')).toBe(true);
    expect(inWindow('06:59', '22:00', '07:00')).toBe(true);
    expect(inWindow('07:00', '22:00', '07:00')).toBe(false);
    expect(inWindow('12:00', '09:00', '17:00')).toBe(true);
    expect(isQuietTime('21:59', S)).toBe(false);
    expect(isQuietTime('22:00', S)).toBe(true);
    // a tenant cannot shrink the hard window
    expect(isQuietTime('22:30', resolveSettings({ quietHours: { start: '23:00', end: '06:00' } }))).toBe(true);
  });
  it('sends morning and evening within limits', () => {
    expect(decideReminder(base, S)).toEqual({ send: true });
    expect(decideReminder({ ...base, kind: 'evening', localTime: '20:00', sentToday: 1, unsubmittedToday: 1 }, S)).toEqual({ send: true });
  });
  it('blocks per rule', () => {
    expect(decideReminder({ ...base, enrolledActive: false }, S)).toEqual({ send: false, reason: 'not_enrolled' });
    expect(decideReminder({ ...base, prefs: { morning: false, evening: true } }, S)).toEqual({ send: false, reason: 'opted_out' });
    expect(decideReminder({ ...base, localTime: '22:15' }, S)).toEqual({ send: false, reason: 'quiet_hours' });
    expect(decideReminder({ ...base, sentToday: 2 }, S)).toEqual({ send: false, reason: 'daily_cap' });
    expect(decideReminder({ ...base, sentToday: 2 }, resolveSettings({ maxRemindersPerDay: 5 }))).toEqual({ send: false, reason: 'daily_cap' });
    expect(decideReminder({ ...base, tasksToday: 0 }, S)).toEqual({ send: false, reason: 'no_tasks' });
    expect(decideReminder({ ...base, kind: 'evening', localTime: '20:00', unsubmittedToday: 0 }, S)).toEqual({ send: false, reason: 'all_submitted' });
  });
  it('validates teacher settings against limits', () => {
    expect(validateReminderSettings(S)).toEqual([]);
    expect(validateReminderSettings(resolveSettings({ maxRemindersPerDay: 3, reminderTimes: { evening: '22:30' } })))
      .toEqual(['max_reminders_exceeded', 'reminder_evening_in_quiet_hours']);
    expect(validateReminderSettings(resolveSettings({ reminderTimes: { morning: '21:00', evening: '20:00' } })))
      .toEqual(['morning_after_evening']);
  });
  it('dedupe key and no-score payloads (FR-G02)', () => {
    expect(reminderDedupeKey('s1', 'evening', '2026-12-07')).toBe('reminder:evening:s1:2026-12-07');
    expect(() => assertNoScores({ taskTitle: 'Essay', link: '/t/1' })).not.toThrow();
    expect(() => assertNoScores({ task: { title: 'Essay', band: 6 } })).toThrow(/FR-G02/);
  });
});

describe('BR-11 alerts', () => {
  const d = (date: string, hasTasks: boolean, allDone: boolean, duePassed = true) => ({ date, hasTasks, allDone, duePassed });
  it('detects 2 consecutive task days without submission, skipping empty days', () => {
    expect(hasConsecutiveMissed([d('2026-12-07', true, false), d('2026-12-08', false, false), d('2026-12-09', true, false)], 2)).toBe(true);
    expect(hasConsecutiveMissed([d('2026-12-07', true, false), d('2026-12-08', true, true), d('2026-12-09', true, false)], 2)).toBe(false);
    expect(hasConsecutiveMissed([d('2026-12-07', true, false), d('2026-12-08', true, false, false)], 2)).toBe(false);
  });
  it('flags < 50% by Thursday', () => {
    expect(isLowCompletion(49, S)).toBe(true);
    expect(isLowCompletion(50, S)).toBe(false);
    expect(isLowCompletion(null, S)).toBe(false);
    expect(alertKey('s1', 'low_completion', '2026-12-07')).toBe('low_completion:s1:2026-12-07');
  });
});
