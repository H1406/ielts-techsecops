// Which scheduled jobs are due for a tenant right now (NFR-R02).
// A job is due once its local day/time has been reached; the run key contains the local date, and
// job_runs(job, run_key) is unique, so a late or repeated tick never runs a job twice.
import type { TenantSettings } from './config.ts';
import { parseHHMM, weekStartOf, zonedParts } from './time.ts';

export type JobName =
  | 'release_tasks' | 'remind_morning' | 'remind_evening' | 'teacher_digest' | 'detect_alerts'
  | 'freeze_week' | 'draft_reports' | 'review_reminder' | 'send_reports';

export interface DueJob { job: JobName; runKey: string; localDate: string; weekStart: string }

interface JobSpec { job: JobName; time: string; isoDow?: number; when?: (s: TenantSettings) => boolean }

function specs(s: TenantSettings): JobSpec[] {
  const sunday = s.cutoff.isoDow;
  return [
    { job: 'release_tasks', time: '00:00' },
    { job: 'detect_alerts', time: '00:05' },
    { job: 'remind_morning', time: s.reminderTimes.morning },
    { job: 'teacher_digest', time: s.alerts.digestTime },
    { job: 'remind_evening', time: s.reminderTimes.evening },
    { job: 'freeze_week', time: s.cutoff.time, isoDow: sunday },
    { job: 'draft_reports', time: s.report.draftTime, isoDow: sunday },
    { job: 'review_reminder', time: s.report.reviewReminderTime, isoDow: sunday, when: (x) => x.report.mode === 'review_first' },
    { job: 'send_reports', time: s.report.sendTime, isoDow: sunday },
  ];
}

export function dueJobs(now: Date, tenantId: string, s: TenantSettings): DueJob[] {
  const local = zonedParts(now, s.timezone);
  const weekStart = weekStartOf(local.date);
  return specs(s)
    .filter((j) => (j.isoDow === undefined || j.isoDow === local.isoDow) && local.minutesOfDay >= parseHHMM(j.time))
    .filter((j) => !j.when || j.when(s))
    .map((j) => ({ job: j.job, localDate: local.date, weekStart, runKey: `${tenantId}:${local.date}` }));
}
