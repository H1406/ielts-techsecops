// Tenant configuration for every time rule (NFR-M02). Mirrors the default of tenants.settings in SQL.

export type HHMM = `${number}${number}:${number}${number}` | string;

export interface TenantSettings {
  timezone: string;
  locale: string;
  defaultDueTime: HHMM;
  cutoff: { isoDow: number; time: HHMM };
  reminderTimes: { morning: HHMM; evening: HHMM };
  maxRemindersPerDay: number;
  quietHours: { start: HHMM; end: HHMM };
  report: { mode: 'auto_send' | 'review_first'; draftTime: HHMM; reviewReminderTime: HHMM; sendTime: HHMM };
  alerts: {
    digestTime: HHMM;
    consecutiveMissedDays: number;
    lowCompletion: { isoDow: number; time: HHMM; thresholdPct: number };
  };
  dailyLoadMinutes: { min: number; max: number };
  minAudioSeconds: number;
}

/** Hard limits that tenant configuration may not exceed (BR-08). */
export const LIMITS = {
  maxRemindersPerDay: 2,
  quietHours: { start: '22:00', end: '07:00' },
} as const;

export const DEFAULT_TENANT_SETTINGS: TenantSettings = {
  timezone: 'Asia/Ho_Chi_Minh',
  locale: 'vi',
  defaultDueTime: '23:59',
  cutoff: { isoDow: 7, time: '12:00' },
  reminderTimes: { morning: '07:00', evening: '20:00' },
  maxRemindersPerDay: 2,
  quietHours: { start: '22:00', end: '07:00' },
  report: { mode: 'auto_send', draftTime: '12:05', reviewReminderTime: '18:00', sendTime: '19:00' },
  alerts: {
    digestTime: '07:00',
    consecutiveMissedDays: 2,
    lowCompletion: { isoDow: 4, time: '23:59', thresholdPct: 50 },
  },
  dailyLoadMinutes: { min: 30, max: 60 },
  minAudioSeconds: 30,
};

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObject(patch) || !isObject(base)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = isObject(v) && isObject(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

/** Merge stored tenant settings over defaults (unknown keys are kept, missing ones defaulted). */
export function resolveSettings(stored?: DeepPartial<TenantSettings> | null): TenantSettings {
  return deepMerge(DEFAULT_TENANT_SETTINGS, stored ?? {});
}
