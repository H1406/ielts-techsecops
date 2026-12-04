import { describe, expect, it } from 'vitest';
import { DEFAULT_TENANT_SETTINGS as S, resolveSettings } from './config.ts';
import { dueJobs } from './schedule.ts';

const at = (iso: string) => new Date(iso);
const names = (iso: string, s = S) => dueJobs(at(iso), 't1', s).map((j) => j.job);

describe('scheduler due jobs', () => {
  it('weekday morning: release, alerts, reminder, digest', () => {
    // Tue 2026-12-08 07:02 +07
    expect(names('2026-12-08T00:02:00Z')).toEqual(['release_tasks', 'detect_alerts', 'remind_morning', 'teacher_digest']);
  });
  it('just after midnight only releases', () => {
    expect(names('2026-12-07T17:01:00Z')).toEqual(['release_tasks']);
  });
  it('Sunday 12:06 freezes and drafts; 19:00 sends', () => {
    expect(names('2026-12-13T05:06:00Z')).toContain('freeze_week');
    expect(names('2026-12-13T05:06:00Z')).toContain('draft_reports');
    expect(names('2026-12-13T05:06:00Z')).not.toContain('send_reports');
    expect(names('2026-12-13T12:00:00Z')).toContain('send_reports');
  });
  it('review reminder only in review_first mode', () => {
    expect(names('2026-12-13T11:00:00Z')).not.toContain('review_reminder');
    expect(names('2026-12-13T11:00:00Z', resolveSettings({ report: { mode: 'review_first' } }))).toContain('review_reminder');
  });
  it('run key carries tenant and local date; week start is Monday', () => {
    const [j] = dueJobs(at('2026-12-13T05:06:00Z'), 't1', S);
    expect(j.runKey).toBe('t1:2026-12-13');
    expect(j.weekStart).toBe('2026-12-07');
  });
});
