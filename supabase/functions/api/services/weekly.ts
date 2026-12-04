// Enqueue weekly reports (BR-09, BR-10, FR-H05/H06) and reminders (BR-08, FR-G01/G02) for Zalo.
// Only enqueueing happens here; the dispatcher sends, respecting quiet hours and retries.
import type { TenantSettings } from '../../_shared/domain/config.ts';
import type { ReportData } from '../../_shared/domain/report.ts';
import { decideReminder, isQuietTime, reminderDedupeKey, type ReminderKind } from '../../_shared/domain/reminders.ts';
import { parseHHMM, zonedParts } from '../../_shared/domain/time.ts';
import {
  renderGroupReminder, renderGroupReportsReady, renderReportMessage, renderStudentReminder, reportRecipientAllowed,
  reportSendable, zaloDedupeKey, type TaskLine,
} from '../../_shared/domain/zalo.ts';
import type { Deps } from '../deps.ts';

export interface SendReportsSummary { enqueued: number; skipped: number; groups: number; markedSent: number }

/** BR-10 send step (Sunday 19:00): enqueue Zalo messages, then mark every sendable report as sent. */
export async function sendWeeklyReports(
  deps: Deps, tenantId: string, s: TenantSettings, weekStart: string, opts: { onlyReportId?: string } = {},
): Promise<SendReportsSummary> {
  const only = opts.onlyReportId;
  const summary: SendReportsSummary = { enqueued: 0, skipped: 0, groups: 0, markedSent: 0 };
  const localYear = Number(zonedParts(deps.now(), s.timezone).date.slice(0, 4));

  for (const c of await deps.admin.reportCandidates(tenantId, weekStart)) {
    if (only && c.reportId !== only) continue;
    const allowed = reportSendable(c.reportStatus, s.report.mode) && reportRecipientAllowed({
      recipient: c.recipient, studentBirthYear: c.birthYear, adultOptIn: c.adultOptIn,
      consentAt: c.consentAt, linkRevoked: c.linkRevoked, localYear,
    });
    if (!allowed) { summary.skipped++; continue; }
    const body = renderReportMessage({ ...(c.data as unknown as ReportData), teacherNote: c.teacherNote });
    const guardian = c.recipient === 'guardian';
    const kind = guardian ? 'report_guardian' : 'report_student';
    const created = await deps.admin.enqueueReport({
      tenantId, reportId: c.reportId, guardianLinkId: c.guardianLinkId, zaloChatId: c.zaloChatId, kind, body,
      linkKind: guardian ? 'guardian_token' : 'app',
      dedupeKey: zaloDedupeKey(kind, c.reportId, guardian ? c.guardianLinkId! : c.studentId),
    });
    if (created) summary.enqueued++;
  }

  const toMark = (await deps.admin.listWeekReports(tenantId, weekStart))
    .filter((r) => (!only || r.id === only) && r.status !== 'sent' && reportSendable(r.status, s.report.mode))
    .map((r) => r.id);
  summary.markedSent = toMark.length ? await deps.admin.markReportsSent(toMark) : 0;

  // The class-group notice belongs to the Sunday batch, not to a single early send.
  if (deps.config.zaloGroupsEnabled && !only) {
    for (const g of await deps.admin.reportGroups(tenantId, weekStart)) {
      const created = await deps.admin.enqueueMessage({
        tenantId, zaloChatId: g.zaloChatId, kind: 'reports_ready_group',
        body: renderGroupReportsReady(g.className, weekStart),
        dedupeKey: zaloDedupeKey('reports_ready_group', g.zaloChatId, weekStart),
      });
      if (created) summary.groups++;
    }
  }
  return summary;
}

export interface ReminderSummary { students: number; groups: number; skipped: Record<string, number> }

const dueTime = (iso: string, s: TenantSettings) => zonedParts(new Date(iso), s.timezone).time;

/** BR-08 07:00 / 20:00 reminders to linked students (1:1) and class groups. */
export async function enqueueReminders(deps: Deps, tenantId: string, s: TenantSettings, kind: ReminderKind, localDate: string): Promise<ReminderSummary> {
  const summary: ReminderSummary = { students: 0, groups: 0, skipped: {} };
  const skip = (reason: string) => { summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1; };
  const localTime = zonedParts(deps.now(), s.timezone).time;
  const appUrl = deps.config.appBaseUrl;
  // A morning job that only runs after the evening time (scheduler was down) is stale: the evening one covers it.
  if (kind === 'morning' && parseHHMM(localTime) >= parseHHMM(s.reminderTimes.evening)) {
    summary.skipped.stale = 1;
    return summary;
  }

  for (const st of await deps.admin.studentReminderCandidates(tenantId, localDate)) {
    const open = st.tasks.filter((t) => t.open);
    const decision = decideReminder({
      kind, localTime, sentToday: st.sentToday, tasksToday: st.tasks.length, unsubmittedToday: open.length,
      prefs: { morning: st.reminderPrefs?.morning !== false, evening: st.reminderPrefs?.evening !== false },
      enrolledActive: st.enrolledActive,
    }, s);
    if (!decision.send) { skip(decision.reason); continue; }
    const lines: TaskLine[] = (kind === 'evening' ? open : st.tasks).map((t) => ({ title: t.title, dueLocalTime: dueTime(t.dueAt, s) }));
    const created = await deps.admin.enqueueMessage({
      tenantId, zaloChatId: st.zaloChatId, kind: 'reminder_student',
      body: renderStudentReminder(kind, lines, appUrl),
      dedupeKey: zaloDedupeKey('reminder_student', st.studentId, localDate, kind),
      notification: { studentId: st.studentId, kind: kind === 'morning' ? 'reminder_morning' : 'reminder_evening', localDate, dedupeKey: reminderDedupeKey(st.studentId, kind, localDate) },
    });
    if (created) summary.students++; else skip('already_sent');
  }

  if (!deps.config.zaloGroupsEnabled) return summary;
  for (const g of await deps.admin.groupReminderCandidates(tenantId, localDate)) {
    if (isQuietTime(localTime, s)) { skip('quiet_hours'); continue; }
    if (!g.tasks.length) { skip('no_tasks'); continue; }
    if (kind === 'evening' && g.openCount === 0) { skip('all_submitted'); continue; }
    const lines = g.tasks.map((t) => ({ title: t.title, dueLocalTime: dueTime(t.dueAt, s) }));
    const created = await deps.admin.enqueueMessage({
      tenantId, zaloChatId: g.zaloChatId, kind: 'reminder_group',
      body: renderGroupReminder(kind, g.className, lines, appUrl),
      dedupeKey: zaloDedupeKey('reminder_group', g.zaloChatId, localDate, kind),
    });
    if (created) summary.groups++; else skip('already_sent');
  }
  return summary;
}
