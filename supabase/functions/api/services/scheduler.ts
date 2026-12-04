// Cron tick (pg_cron → POST /api/scheduler/tick every 5 min). Runs each due job once per tenant
// (job_runs claim, NFR-R02), then drains the Zalo outbox and the notification queue.
import { resolveSettings, type TenantSettings } from '../../_shared/domain/config.ts';
import { dueJobs, type DueJob, type JobName } from '../../_shared/domain/schedule.ts';
import type { Deps } from '../deps.ts';
import { dispatchOutbox, type DispatchSummary } from './dispatcher.ts';
import { detectTeacherAlerts, reviewReminder, teacherDigest } from './alerts.ts';
import { dispatchNotifications, type NotifySummary } from './notify.ts';
import { enqueueReminders, sendWeeklyReports } from './weekly.ts';

type Handler = (deps: Deps, tenantId: string, s: TenantSettings, job: DueJob) => Promise<Record<string, unknown>>;

export const JOB_HANDLERS: Partial<Record<JobName, Handler>> = {
  release_tasks: async (d, t, _s, j) => ({ released: await d.admin.releaseTasks(t, j.localDate) }),           // FR-C04
  freeze_week: async (d, t, _s, j) => ({ snapshots: await d.admin.freezeWeek(t, j.weekStart) }),             // BR-05/BR-10
  draft_reports: async (d, t, _s, j) => ({ created: await d.admin.draftReports(t, j.weekStart) }),           // FR-H01
  remind_morning: async (d, t, s, j) => ({ ...(await enqueueReminders(d, t, s, 'morning', j.localDate)) }), // BR-08 #1
  remind_evening: async (d, t, s, j) => ({ ...(await enqueueReminders(d, t, s, 'evening', j.localDate)) }), // BR-08 #2
  send_reports: async (d, t, s, j) => ({ ...(await sendWeeklyReports(d, t, s, j.weekStart)) }),             // BR-10, FR-H05
  detect_alerts: async (d, t, s, j) => ({ ...(await detectTeacherAlerts(d, t, s, j.weekStart, j.localDate)) }), // BR-11
  teacher_digest: async (d, t, _s, j) => teacherDigest(d, t, j.localDate),                                       // FR-G04
  review_reminder: async (d, t, _s, j) => reviewReminder(d, t, j.weekStart, j.localDate),                        // BR-10
};

export interface TickResult { ran: { tenant: string; job: JobName; ok: boolean; out?: Record<string, unknown> }[]; dispatch: DispatchSummary; notifications: NotifySummary }

export async function tick(deps: Deps): Promise<TickResult> {
  const now = deps.now();
  const ran: TickResult['ran'] = [];
  for (const t of await deps.admin.listTenants()) {
    const s = resolveSettings(t.settings as never);
    for (const job of dueJobs(now, t.id, s)) {
      const handler = JOB_HANDLERS[job.job];
      if (!handler) continue;
      if (!(await deps.admin.claimJob(job.job, job.runKey))) continue; // already ran
      try {
        const out = await handler(deps, t.id, s, job);
        await deps.admin.finishJob(job.job, job.runKey, true);
        deps.log('info', 'job succeeded', { tenant_id: t.id, job: job.job, run_key: job.runKey, ...out });
        ran.push({ tenant: t.id, job: job.job, ok: true, out });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        await deps.admin.finishJob(job.job, job.runKey, false, message);
        deps.log('error', 'job failed', { tenant_id: t.id, job: job.job, run_key: job.runKey, error: message });
        ran.push({ tenant: t.id, job: job.job, ok: false });
      }
    }
  }
  // Drain after the jobs so reports enqueued at 19:00 leave in the same tick.
  const dispatch = await dispatchOutbox(deps);
  const notifications = await dispatchNotifications(deps);
  return { ran, dispatch, notifications };
}
