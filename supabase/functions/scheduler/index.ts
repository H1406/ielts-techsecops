// Cron entry point (pg_cron → every 5 minutes). Computes which jobs are due per tenant and runs each once.
// Auth: header `x-scheduler-secret` must equal the SCHEDULER_SECRET function secret.
import { addDays, dueJobs, renderReportVi, resolveSettings, type DueJob, type JobName, type ReportData } from '../_shared/domain/mod.ts';
import { fail, json, serve, type Logger } from '../_shared/http.ts';
import { adminClient } from '../_shared/supabase.ts';
import type { SupabaseClient } from '@supabase/supabase-js';

type Handler = (db: SupabaseClient, tenantId: string, job: DueJob, log: Logger) => Promise<Record<string, unknown>>;

const handlers: Partial<Record<JobName, Handler>> = {
  // FR-C04
  async release_tasks(db, tenantId, job) {
    const { data, error } = await db.rpc('job_release_tasks', { p_tenant: tenantId, p_local_date: job.localDate });
    if (error) throw new Error(error.message);
    return { released: data };
  },
  // BR-05 / BR-10: Sunday 12:00 freeze
  async freeze_week(db, tenantId, job) {
    const { data, error } = await db.rpc('job_freeze_week', { p_tenant: tenantId, p_week_start: job.weekStart });
    if (error) throw new Error(error.message);
    return { snapshots: data };
  },
  // FR-H01 / FR-H03: drafts built only from frozen snapshots.
  async draft_reports(db, tenantId, job) {
    const { data: snaps, error } = await db.from('weekly_snapshots')
      .select('student_id, week_start, completion_pct, on_time_pct, completed, assigned, excused, by_skill, missed_task_ids, student:students(full_name)')
      .eq('tenant_id', tenantId).gte('week_start', addDays(job.weekStart, -21)).lte('week_start', job.weekStart);
    if (error) throw new Error(error.message);
    let created = 0;
    // deno-lint-ignore no-explicit-any
    const rows = (snaps ?? []) as any[];
    for (const s of rows.filter((r) => r.week_start === job.weekStart)) {
      const trend = rows.filter((r) => r.student_id === s.student_id)
        .sort((a, b) => a.week_start.localeCompare(b.week_start))
        .map((r) => ({ weekStart: r.week_start, completionPct: r.completion_pct }));
      const { data: missed } = await db.from('tasks').select('title').in('id', s.missed_task_ids ?? []);
      const data: ReportData = {
        studentName: s.student.full_name,
        weekStart: job.weekStart,
        completionPct: s.completion_pct,
        onTimePct: s.on_time_pct,
        completed: s.completed,
        assignable: s.assigned - s.excused,
        bySkill: s.by_skill ?? {},
        trend,
        gradedThisWeek: [],          // TODO(FR-H02): grades with graded_at in this week
        gradedSinceLastReport: [],   // TODO(BR-12): grades after the previous report was sent
        missedTitles: (missed ?? []).map((m: { title: string }) => m.title),
      };
      const { error: insErr } = await db.from('weekly_reports').insert({
        tenant_id: tenantId, student_id: s.student_id, week_start: job.weekStart, data, body_text: renderReportVi(data),
      });
      if (!insErr) created++;
      else if (!insErr.message.includes('duplicate')) throw new Error(insErr.message);
    }
    return { created };
  },
  // TODO next PRs: remind_morning / remind_evening (BR-08 via decideReminder + notifications.dedupe_key),
  // detect_alerts + teacher_digest (BR-11), review_reminder and send_reports (BR-09, BR-10, FR-H05 retries).
};

serve('scheduler', async (req, log) => {
  const secret = Deno.env.get('SCHEDULER_SECRET');
  if (!secret || req.headers.get('x-scheduler-secret') !== secret) return fail(401, 'unauthorized', 'Bad scheduler secret');

  const db = adminClient();
  const now = new Date();
  const { data: tenants, error } = await db.from('tenants').select('id, settings');
  if (error) return fail(500, 'internal', error.message);

  const results: Record<string, unknown>[] = [];
  for (const t of tenants ?? []) {
    const settings = resolveSettings(t.settings);
    for (const job of dueJobs(now, t.id, settings)) {
      const handler = handlers[job.job];
      if (!handler) continue;
      const { data: claimed } = await db.rpc('job_claim', { p_job: job.job, p_run_key: job.runKey });
      if (!claimed) continue; // already ran (idempotent, NFR-R02)
      try {
        const out = await handler(db, t.id, job, log);
        await db.rpc('job_finish', { p_job: job.job, p_run_key: job.runKey, p_ok: true });
        log('info', 'job succeeded', { tenant_id: t.id, job: job.job, run_key: job.runKey, ...out });
        results.push({ tenant: t.id, job: job.job, ok: true });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        await db.rpc('job_finish', { p_job: job.job, p_run_key: job.runKey, p_ok: false, p_error: message });
        log('error', 'job failed', { tenant_id: t.id, job: job.job, run_key: job.runKey, error: message });
        results.push({ tenant: t.id, job: job.job, ok: false });
      }
    }
  }
  return json({ ok: true, ran: results });
});
