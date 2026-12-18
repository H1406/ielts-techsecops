// Supabase implementations of the repository ports. The admin repo uses the service role (bypasses
// RLS) and is only called after the route has authorised the request; the user repo acts as the caller.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { addDays } from '../../_shared/domain/time.ts';
import { renderReportVi, type ReportData } from '../../_shared/domain/report.ts';
import { fromPgError } from '../../_shared/domain/errors.ts';
import type { PaDataset } from '../../_shared/domain/personalization.ts';
import type {
  AcceptInviteResult, AdminRepo, DeliveryRow, GuardianReportResult, NotificationItem, OutboxItem, RedeemResult, ReportCandidate, UserRepo, ZaloChatRow,
} from '../deps.ts';
import { ApiError, forbidden } from '../lib/errors.ts';

const bytea = (hex: string) => `\\x${hex}`;

/**
 * Database error → API error (DB audit item 4). Catalogued business rules (app.raise_error) and generic
 * client errors keep their stable code and 4xx status; anything else stays a 500 whose `cause` carries the
 * SQLSTATE, constraint and detail for the log line (app.ts onError).
 */
// deno-lint-ignore no-explicit-any
export function dbError(error: any, what: string): Error {
  const m = fromPgError(error ?? {});
  if (m.code === 'permission.denied') return forbidden();
  if (m.status < 500) return new ApiError(m.status as 401 | 403 | 404 | 409 | 422, m.code, m.message);
  return new Error(`${what}: ${error?.message ?? 'unknown database error'}`, {
    cause: { pg_code: m.pgCode, constraint: m.constraint, details: error?.details, hint: error?.hint, mapped: m.code },
  });
}

// deno-lint-ignore no-explicit-any
function check<T>(r: { data: T; error: any }, what: string): T {
  if (r.error) throw dbError(r.error, what);
  return r.data;
}

export function supabaseAdminRepo(db: SupabaseClient): AdminRepo {
  const rpc = async <T>(fn: string, args: Record<string, unknown>) => check<T>(await db.rpc(fn, args) as never, fn);

  return {
    // Only active tenants get scheduled work (suspended / closed tenants are skipped, DB audit item 1).
    async listTenants() {
      return check(await db.rpc('job_tenants') as never, 'job_tenants') ?? [];
    },
    claimJob: (job, runKey) => rpc<boolean>('job_claim', { p_job: job, p_run_key: runKey }),
    async finishJob(job, runKey, ok, error) {
      await rpc('job_finish', { p_job: job, p_run_key: runKey, p_ok: ok, p_error: error ?? null });
    },
    releaseTasks: (tenantId, localDate) => rpc<number>('job_release_tasks', { p_tenant: tenantId, p_local_date: localDate }),
    freezeWeek: (tenantId, weekStart) => rpc<number>('job_freeze_week', { p_tenant: tenantId, p_week_start: weekStart }),

    // FR-H01 / FR-H03: drafts built only from frozen snapshots (moved from the old scheduler function).
    async draftReports(tenantId, weekStart) {
      // deno-lint-ignore no-explicit-any
      const rows = (check(await db.from('weekly_snapshots')
        .select('student_id, week_start, completion_pct, on_time_pct, completed, assigned, excused, by_skill, missed_task_ids, student:students(full_name)')
        .eq('tenant_id', tenantId).gte('week_start', addDays(weekStart, -21)).lte('week_start', weekStart), 'snapshots') ?? []) as any[];
      let created = 0;
      for (const s of rows.filter((r) => r.week_start === weekStart)) {
        const trend = rows.filter((r) => r.student_id === s.student_id)
          .sort((a, b) => a.week_start.localeCompare(b.week_start))
          .map((r) => ({ weekStart: r.week_start, completionPct: r.completion_pct }));
        const missed = check(await db.from('tasks').select('title').in('id', s.missed_task_ids ?? []), 'tasks') ?? [];
        const data: ReportData = {
          studentName: s.student.full_name, weekStart, completionPct: s.completion_pct, onTimePct: s.on_time_pct,
          completed: s.completed, assignable: s.assigned - s.excused, bySkill: s.by_skill ?? {}, trend,
          gradedThisWeek: [],        // TODO(FR-H02): grades with graded_at in this week
          gradedSinceLastReport: [], // TODO(BR-12): grades after the previous report was sent
          missedTitles: missed.map((m: { title: string }) => m.title),
        };
        const { error } = await db.from('weekly_reports').insert({
          tenant_id: tenantId, student_id: s.student_id, week_start: weekStart, data, body_text: renderReportVi(data),
        });
        if (!error) created++;
        else if (!error.message.includes('duplicate')) throw new Error(error.message);
      }
      return created;
    },
    async listWeekReports(tenantId, weekStart) {
      return check(await db.from('weekly_reports').select('id, status').eq('tenant_id', tenantId).eq('week_start', weekStart), 'reports') ?? [];
    },
    async markReportsSent(ids) {
      const data = check(await db.from('weekly_reports').update({ status: 'sent', sent_at: new Date().toISOString() })
        .in('id', ids).neq('status', 'sent').neq('status', 'held').select('id'), 'mark sent');
      return data?.length ?? 0;
    },

    async guardianReport(tokenHex): Promise<GuardianReportResult> {
      const { data: tok } = await db.from('guardian_access_tokens')
        .select('id, tenant_id, expires_at, revoked_at, guardian_link:guardian_links(id, student_id, consent_at, revoked_at)')
        .eq('token_hash', bytea(tokenHex)).maybeSingle();
      // deno-lint-ignore no-explicit-any
      const link = (tok as any)?.guardian_link as { id: string; student_id: string; consent_at: string | null; revoked_at: string | null } | undefined;
      const valid = tok && !tok.revoked_at && new Date(tok.expires_at) > new Date() && link && link.consent_at && !link.revoked_at;
      if (!valid) return { status: 'invalid' };
      const { data: report } = await db.from('weekly_reports')
        .select('id, week_start, data, body_text, teacher_note, sent_at')
        .eq('student_id', link.student_id).eq('status', 'sent')
        .order('week_start', { ascending: false }).limit(1).maybeSingle();
      await db.from('guardian_access_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', tok.id);
      if (!report) return { status: 'no_report', tenantId: tok.tenant_id };
      await db.from('report_deliveries').update({ opened_at: new Date().toISOString(), status: 'opened' })
        .eq('report_id', report.id).eq('guardian_link_id', link.id).is('opened_at', null);
      return { status: 'ok', tenantId: tok.tenant_id, body: { ...report.data, teacherNote: report.teacher_note, bodyText: report.body_text, weekStart: report.week_start } };
    },

    // Moved from the old accept-invite function.
    async acceptInvitation({ userId, tokenSha256Hex, consent, consentTextVersion }): Promise<AcceptInviteResult> {
      const { data: inv } = await db.from('invitations').select('*').eq('token_hash', bytea(tokenSha256Hex)).maybeSingle();
      if (!inv || inv.accepted_at || new Date(inv.expires_at) <= new Date()) return { status: 'invalid' };
      if (inv.kind === 'guardian' && !consent) return { status: 'consent_required' };
      const { data: role } = await db.from('roles').select('id').is('tenant_id', null).eq('key', inv.kind).single();
      if (!role) throw new Error('role missing');
      const { data: claimed } = await db.from('invitations').update({ accepted_at: new Date().toISOString(), accepted_by: userId })
        .eq('id', inv.id).is('accepted_at', null).select('id');
      if (!claimed?.length) return { status: 'already_used' };
      if (inv.kind === 'student') {
        const { error } = await db.from('students').update({ user_id: userId }).eq('id', inv.student_id).is('user_id', null);
        if (error) return { status: 'conflict' };
      }
      if (inv.kind === 'guardian') {
        const { data: gl } = await db.from('guardian_links').select('guardian_id').eq('id', inv.guardian_link_id).single();
        if (gl) await db.from('guardians').update({ user_id: userId }).eq('id', gl.guardian_id);
        await db.from('guardian_links').update({
          consent_at: new Date().toISOString(),
          consent_record: { by_user: userId, via: 'invite_link', text_version: consentTextVersion, at: new Date().toISOString() },
        }).eq('id', inv.guardian_link_id);
      }
      const membership = check(await db.from('memberships')
        .upsert({ tenant_id: inv.tenant_id, user_id: userId, role_id: role.id, class_scoped: inv.kind === 'assistant' }, { onConflict: 'tenant_id,user_id,role_id' })
        .select('id').single(), 'membership') as { id: string } | null;
      if (!membership) throw new Error('membership not created');
      if (inv.kind === 'assistant') {
        // Class scope of the invitation lives in invitation_class_scopes (FK-checked; class_ids is deprecated).
        const scopes = (check(await db.from('invitation_class_scopes').select('class_id').eq('invitation_id', inv.id), 'invitation scopes') ?? []) as { class_id: string }[];
        if (scopes.length) await db.from('membership_class_scopes').upsert(scopes.map((x) => ({ membership_id: membership.id, class_id: x.class_id })));
      }
      return { status: 'ok', kind: inv.kind, tenantId: inv.tenant_id };
    },

    inboundOnce: (messageId, chatId) => rpc<boolean>('zalo_inbound_once', { p_message_id: messageId, p_chat_id: chatId }),
    async redeemLinkCode(hex, chatId, kind, displayName, zaloUserId): Promise<RedeemResult> {
      // deno-lint-ignore no-explicit-any
      const r = await rpc<any>('zalo_redeem_link_code', {
        p_code_sha256: bytea(hex), p_chat_id: chatId, p_chat_kind: kind, p_display_name: displayName, p_zalo_user_id: zaloUserId,
      });
      if (r.status !== 'linked') return { status: r.status };
      return { status: 'linked', targetKind: r.target_kind, tenantId: r.tenant_id, zaloChatId: r.zalo_chat_id, label: r.label, needsConsent: !!r.needs_consent };
    },
    recordConsent: (chatId, zaloUserId, displayName, version) =>
      rpc<number>('zalo_record_consent', { p_chat_id: chatId, p_zalo_user_id: zaloUserId, p_display_name: displayName, p_text_version: version }),
    unlinkByChat: (chatId) => rpc<number>('zalo_unlink_by_chat', { p_chat_id: chatId }),

    async claimOutbox(limit): Promise<OutboxItem[]> {
      // deno-lint-ignore no-explicit-any
      const rows = await rpc<any[]>('zalo_claim_outbox', { p_limit: limit, p_lease_seconds: 120 });
      return (rows ?? []).map((r) => ({
        id: r.id, tenantId: r.tenant_id, kind: r.kind, body: r.body, linkKind: r.link_kind, guardianLinkId: r.guardian_link_id,
        reportDeliveryId: r.report_delivery_id, attempts: r.attempts, chatId: r.chat_id, chatKind: r.chat_kind,
        chatActive: r.chat_active, settings: r.settings,
      }));
    },
    async outboxResult(id, r) {
      await rpc('zalo_outbox_result', {
        p_id: id, p_outcome: r.outcome,
        p_message_ids: r.outcome === 'sent' ? r.messageIds : [],
        p_error: 'error' in r ? r.error : null,
        p_next_at: 'nextAt' in r ? r.nextAt.toISOString() : null,
      });
    },
    issueGuardianToken: (linkId, hex) => rpc<string | null>('zalo_issue_guardian_token', { p_guardian_link: linkId, p_token_sha256: bytea(hex) }),
    async reportCandidates(tenantId, weekStart): Promise<ReportCandidate[]> {
      // deno-lint-ignore no-explicit-any
      const rows = await rpc<any[]>('zalo_report_candidates', { p_tenant: tenantId, p_week_start: weekStart });
      return (rows ?? []).map((r) => ({
        reportId: r.report_id, reportStatus: r.report_status, studentId: r.student_id, birthYear: r.birth_year, adultOptIn: r.adult_opt_in,
        recipient: r.recipient, guardianLinkId: r.guardian_link_id, consentAt: r.consent_at, linkRevoked: r.link_revoked,
        zaloChatId: r.zalo_chat_id, data: r.data, teacherNote: r.teacher_note,
      }));
    },
    async reportGroups(tenantId, weekStart) {
      // deno-lint-ignore no-explicit-any
      const rows = await rpc<any[]>('zalo_report_groups', { p_tenant: tenantId, p_week_start: weekStart });
      return (rows ?? []).map((r) => ({ zaloChatId: r.zalo_chat_id, classId: r.class_id, className: r.class_name }));
    },
    enqueueReport: (i) => rpc<boolean>('zalo_enqueue_report', {
      p_tenant: i.tenantId, p_report: i.reportId, p_guardian_link: i.guardianLinkId, p_zalo_chat: i.zaloChatId,
      p_kind: i.kind, p_body: i.body, p_link_kind: i.linkKind, p_dedupe: i.dedupeKey,
    }),
    async studentReminderCandidates(tenantId, localDate) {
      // deno-lint-ignore no-explicit-any
      const rows = await rpc<any[]>('zalo_student_reminder_candidates', { p_tenant: tenantId, p_local_date: localDate });
      return (rows ?? []).map((r) => ({
        studentId: r.student_id, zaloChatId: r.zalo_chat_id, reminderPrefs: r.reminder_prefs, enrolledActive: r.enrolled_active,
        sentToday: r.sent_today,
        tasks: (r.tasks ?? []).map((t: { title: string; due_at: string; open: boolean }) => ({ title: t.title, dueAt: t.due_at, open: t.open })),
      }));
    },
    async groupReminderCandidates(tenantId, localDate) {
      // deno-lint-ignore no-explicit-any
      const rows = await rpc<any[]>('zalo_group_reminder_candidates', { p_tenant: tenantId, p_local_date: localDate });
      return (rows ?? []).map((r) => ({
        zaloChatId: r.zalo_chat_id, classId: r.class_id, className: r.class_name, openCount: r.open_count,
        tasks: (r.tasks ?? []).map((t: { title: string; due_at: string }) => ({ title: t.title, dueAt: t.due_at })),
      }));
    },
    enqueueMessage: (i) => rpc<boolean>('zalo_enqueue_reminder', {
      p_tenant: i.tenantId, p_zalo_chat: i.zaloChatId, p_kind: i.kind, p_body: i.body, p_dedupe: i.dedupeKey,
      p_student: i.notification?.studentId ?? null, p_notification_kind: i.notification?.kind ?? null,
      p_local_date: i.notification?.localDate ?? null, p_notification_key: i.notification?.dedupeKey ?? null,
    }),

    // BR-11 / FR-G04 / BR-10 -------------------------------------------------------------------
    async alertCandidates(tenantId, weekStart, localDate) {
      // deno-lint-ignore no-explicit-any
      const rows = await rpc<any[]>('job_alert_candidates', { p_tenant: tenantId, p_week_start: weekStart, p_local_date: localDate });
      return (rows ?? []).map((r) => ({ studentId: r.student_id, classId: r.class_id, taskDate: r.task_date, dueAt: r.due_at, status: r.status }));
    },
    recordAlert: (a) => rpc<boolean>('job_record_alert', {
      p_tenant: a.tenantId, p_student: a.studentId, p_class: a.classId, p_kind: a.kind, p_week_start: a.weekStart, p_detail: a.detail,
    }),
    teacherDigest: (tenantId, localDate) => rpc<number>('job_teacher_digest', { p_tenant: tenantId, p_local_date: localDate }),
    reviewReminder: (tenantId, weekStart, localDate) =>
      rpc<number>('job_review_reminder', { p_tenant: tenantId, p_week_start: weekStart, p_local_date: localDate }),

    // Notifications ----------------------------------------------------------------------------
    async claimNotifications(limit): Promise<NotificationItem[]> {
      // deno-lint-ignore no-explicit-any
      const rows = await rpc<any[]>('notif_claim', { p_limit: limit, p_lease_seconds: 120 });
      return (rows ?? []).map((r) => ({
        id: r.id, tenantId: r.tenant_id, recipientUser: r.recipient_user, studentId: r.student_id, kind: r.kind,
        payload: r.payload ?? {}, attempts: r.attempts, settings: r.settings, email: r.email, push: r.push ?? [], zaloChat: r.zalo_chat,
      }));
    },
    async notificationResult(id, r) {
      await rpc('notif_result', {
        p_id: id, p_outcome: r.outcome, p_channel: r.outcome === 'sent' ? r.channel : null,
        p_next_at: 'nextAt' in r ? r.nextAt.toISOString() : null, p_error: 'error' in r ? r.error : null,
      });
    },
    async pushSubscriptionGone(endpoint) {
      await rpc('push_subscription_gone', { p_endpoint: endpoint });
    },

    // FR-H04 send one ---------------------------------------------------------------------------
    async getReport(id) {
      const r = check(await db.from('weekly_reports').select('id, tenant_id, student_id, week_start, status').eq('id', id).maybeSingle(), 'report');
      return r ? { id: r.id, tenantId: r.tenant_id, studentId: r.student_id, weekStart: r.week_start, status: r.status } : null;
    },
    async approveReport(id, reviewerId) {
      check(await db.from('weekly_reports').update({ status: 'approved', reviewed_by: reviewerId }).eq('id', id).neq('status', 'sent'), 'approve');
    },

    // FR-K02 deletion ----------------------------------------------------------------------------
    async getStudent(id) {
      const r = check(await db.from('students').select('id, tenant_id, user_id').eq('id', id).maybeSingle(), 'student');
      return r ? { id: r.id, tenantId: r.tenant_id, userId: r.user_id } : null;
    },
    async listStudentFiles(tenantId, studentId) {
      // Walks <tenant>/<student>/<submission>/<file> (also catches uploads that were never submitted).
      const out: string[] = [];
      const walk = async (prefix: string, depth: number): Promise<void> => {
        for (let offset = 0; ; offset += 1000) {
          const { data, error } = await db.storage.from('submissions').list(prefix, { limit: 1000, offset });
          if (error) throw new Error(`storage list: ${error.message}`);
          for (const e of data ?? []) {
            const path = `${prefix}/${e.name}`;
            if (e.id) out.push(path); else if (depth < 3) await walk(path, depth + 1);
          }
          if (!data || data.length < 1000) break;
        }
      };
      await walk(`${tenantId}/${studentId}`, 0);
      return out;
    },
    async removeFiles(paths) {
      let removed = 0;
      for (let i = 0; i < paths.length; i += 100) {
        const { data, error } = await db.storage.from('submissions').remove(paths.slice(i, i + 100));
        if (error) throw new ApiError(502, 'storage_error', 'Files could not be removed; nothing else was deleted. Try again.');
        removed += data?.length ?? 0;
      }
      return removed;
    },
    deleteStudentData: (studentId, actorId, files) =>
      rpc<string | null>('delete_student_data', { p_student: studentId, p_actor: actorId, p_files_deleted: files }),
    async deleteUserIfOrphan(userId) {
      const { count } = await db.from('memberships').select('id', { count: 'exact', head: true }).eq('user_id', userId);
      if ((count ?? 1) > 0) return false;
      const { error } = await db.auth.admin.deleteUser(userId);
      if (error) throw new Error(`delete user: ${error.message}`);
      return true;
    },

    // ------------------------------------------------------------------ web homework (FR-HW)
    async homeworkForStaff(taskId) {
      // deno-lint-ignore no-explicit-any
      const r = check(await db.from('tasks').select(`id, tenant_id, title, prompt, prompt_media, skill, evidence_type, task_date, due_at, est_minutes,
          min_words, max_attempts, answer_reveal, released_at, challenge:challenges!inner(class_id, week_start, class:classes(name)),
          task_questions(id, position, kind, prompt, options, answer, word_limit, explanation, points)`)
        .eq('id', taskId).maybeSingle(), 'homework') as any;
      if (!r) return null;
      const cutoff = await rpc<string>('hw_cutoff', { p_tenant: r.tenant_id, p_week_start: r.challenge.week_start }).catch(() => null);
      return {
        task: {
          id: r.id, tenantId: r.tenant_id, classId: r.challenge.class_id, className: r.challenge.class?.name ?? '', weekStart: r.challenge.week_start,
          taskDate: r.task_date, dueAt: r.due_at, cutoffAt: cutoff ?? r.due_at, skill: r.skill, evidenceType: r.evidence_type, title: r.title,
          prompt: r.prompt, promptMedia: r.prompt_media ?? [], estMinutes: r.est_minutes, minWords: r.min_words, maxAttempts: r.max_attempts,
          answerReveal: r.answer_reveal, releasedAt: r.released_at,
        },
        // deno-lint-ignore no-explicit-any
        questions: (r.task_questions ?? []).sort((a: any, b: any) => a.position - b.position).map((q: any) => ({
          id: q.id, kind: q.kind, prompt: q.prompt, options: q.options ?? undefined, answer: q.answer, wordLimit: q.word_limit,
          explanation: q.explanation, points: q.points,
        })),
      };
    },
    async homeworkResults(taskId) {
      // deno-lint-ignore no-explicit-any
      const rows = (check(await db.from('submissions')
        .select('student_id, status, evidence_at, student:students(full_name), submission_versions(id, created_at, is_draft, answers, score, max_score, word_count, file_paths)')
        .eq('task_id', taskId), 'results') ?? []) as any[];
      return rows.map((r) => {
        // deno-lint-ignore no-explicit-any
        const finals = (r.submission_versions ?? []).filter((v: any) => !v.is_draft).sort((a: any, b: any) => a.created_at.localeCompare(b.created_at));
        const last = finals[finals.length - 1];
        return {
          studentId: r.student_id, studentName: r.student?.full_name ?? '', status: r.status, evidenceAt: r.evidence_at,
          // deno-lint-ignore no-explicit-any
          attempts: finals.filter((v: any) => v.answers).map((v: any) => ({ id: v.id, createdAt: v.created_at, answers: v.answers, score: v.score, maxScore: v.max_score })),
          wordCount: last?.word_count ?? null, fileCount: last?.file_paths?.length ?? 0,
        };
      }).sort((a, b) => a.studentName.localeCompare(b.studentName, 'vi'));
    },
    async rescoreAttempts(updates) {
      let n = 0;
      for (const u of updates) {
        check(await db.from('submission_versions').update({ score: u.score, max_score: u.maxScore }).eq('id', u.attemptId), 'rescore');
        n++;
      }
      return n;
    },
    async studentQuiz(taskId, userId) {
      // deno-lint-ignore no-explicit-any
      const r = await rpc<any>('hw_student_context', { p_task: taskId, p_user: userId });
      return r ?? null;
    },
    async markQuizStarted(taskId, userId) {
      await rpc('hw_mark_started', { p_task: taskId, p_user: userId });
    },
    async recordAttempt({ taskId, userId, answers, score, maxScore }) {
      const { data, error } = await db.rpc('hw_record_attempt', { p_task: taskId, p_user: userId, p_answers: answers, p_score: score, p_max_score: maxScore });
      if (error) {
        // Catalog codes raised by hw_record_attempt (20261205000200).
        if (error.message === 'homework.attempts_exhausted') return { ok: false, reason: 'attempts_exhausted' };
        if (error.message === 'homework.no_questions') return { ok: false, reason: 'no_questions' };
        if (error.message === 'homework.closed') return { ok: false, reason: 'closed' };
        if (error.message === 'homework.not_available' || error.code === '42501') return { ok: false, reason: 'not_available' };
        throw dbError(error, 'hw_record_attempt');
      }
      return { ok: true, status: data.status, attemptNo: data.attemptNo, submittedAt: data.submittedAt };
    },
  };
}

/** SQL errors from the homework RPCs: permission → 403, constraint / bad value → 422 (e.g. Sunday, due after cutoff). */
// deno-lint-ignore no-explicit-any
function homeworkError(error: any): never {
  if (error.code === '42501') throw forbidden();
  if (['23514', '22023', '22P02', '22007', '22008', '23502'].includes(error.code)) throw new ApiError(422, 'invalid_homework', error.message);
  throw dbError(error, 'homework');
}

export function supabaseUserRepo(url: string, anonKey: string, authorization: string | null): UserRepo {
  const db = createClient(url, anonKey, { auth: { persistSession: false }, global: { headers: { Authorization: authorization ?? '' } } });
  let cachedUser: Promise<string | null> | null = null;
  const rpc = async <T>(fn: string, args: Record<string, unknown>) => check<T>(await db.rpc(fn, args) as never, fn);

  return {
    userId() {
      if (!authorization?.toLowerCase().startsWith('bearer ')) return Promise.resolve(null);
      cachedUser ??= db.auth.getUser().then(({ data }) => data.user?.id ?? null);
      return cachedUser;
    },
    hasPerm: (tenantId, perm) => rpc<boolean>('my_has_perm', { p_tenant: tenantId, p_perm: perm }),
    async createLinkCode(targetKind, targetId, hex) {
      const rows = await rpc<{ id: string; expires_at: string }[]>('zalo_create_link_code', {
        p_target_kind: targetKind, p_target_id: targetId, p_code_sha256: bytea(hex),
      });
      if (!rows?.length) throw new ApiError(500, 'internal', 'Code not created');
      return { id: rows[0].id, expiresAt: rows[0].expires_at };
    },
    async listChats({ tenantId, classId, studentId }): Promise<ZaloChatRow[]> {
      let q = db.from('zalo_chats')
        .select('id, tenant_id, chat_kind, target_kind, guardian_link_id, student_id, class_id, display_name, linked_at, last_inbound_at')
        .eq('tenant_id', tenantId).is('unlinked_at', null).order('linked_at', { ascending: false });
      if (classId) q = q.eq('class_id', classId);
      if (studentId) q = q.eq('student_id', studentId);
      // deno-lint-ignore no-explicit-any
      return ((check(await q, 'zalo_chats') ?? []) as any[]).map((r) => ({
        id: r.id, tenantId: r.tenant_id, chatKind: r.chat_kind, targetKind: r.target_kind, guardianLinkId: r.guardian_link_id,
        studentId: r.student_id, classId: r.class_id, displayName: r.display_name, linkedAt: r.linked_at, lastInboundAt: r.last_inbound_at,
      }));
    },
    async unlinkChat(id) {
      await rpc('zalo_unlink_chat', { p_id: id });
    },
    async listDeliveries(tenantId, weekStart): Promise<DeliveryRow[]> {
      const data = check(await db.from('report_deliveries')
        .select('id, report_id, guardian_link_id, status, attempts, last_error, sent_at, opened_at, report:weekly_reports!inner(week_start, student_id, student:students(full_name))')
        .eq('tenant_id', tenantId).eq('channel', 'zalo').eq('report.week_start', weekStart), 'deliveries');
      // deno-lint-ignore no-explicit-any
      return ((data ?? []) as any[]).map((r) => ({
        id: r.id, reportId: r.report_id, weekStart: r.report.week_start, studentId: r.report.student_id,
        studentName: r.report.student?.full_name ?? null, guardianLinkId: r.guardian_link_id, status: r.status, attempts: r.attempts,
        lastError: r.last_error, sentAt: r.sent_at, openedAt: r.opened_at,
      }));
    },
    retryDelivery: (id) => rpc<number>('zalo_retry_delivery', { p_delivery: id }),
    canClass: (classId, perm) => rpc<boolean>('my_can_class', { p_class: classId, p_perm: perm }),
    async createHomework(input) {
      const { data, error } = await db.rpc('hw_create_homework', { p: input });
      if (error) homeworkError(error);
      return data as { classId: string; taskId: string; released: boolean }[];
    },
    async updateHomework(taskId, patch) {
      const { error } = await db.rpc('hw_update_homework', { p_task: taskId, p: patch });
      if (error) homeworkError(error);
    },
    // jsonb already in the PaDataset shape (see migration 20261218000100); numeric bands arrive as JSON numbers.
    personalizationDataset: (classId) => rpc<PaDataset>('pa_dataset', { p_class: classId }),
  };
}
