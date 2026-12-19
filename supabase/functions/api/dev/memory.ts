// In-memory implementations of the ports: used by the tests and by the local Swagger demo
// (dev/server.ts), so every route can be tried without Supabase or a Zalo bot token.
// Semantics follow the SQL in migrations/20261204000800_zalo_bot.sql; SQL tests cover the real thing.
import { resolveSettings } from '../../_shared/domain/config.ts';
import type { PaDataset } from '../../_shared/domain/personalization.ts';
import { demoPersonalizationDataset } from '../../_shared/domain/personalization_demo.ts';
import { localToday } from '../../_shared/domain/time.ts';
import { normalizeLinkCode } from '../../_shared/domain/zalo.ts';
import type { ChatKind, LinkTargetKind, OutboxKind } from '../../_shared/domain/zalo.ts';
import type {
  AdminRepo, AlertCandidateRow, Config, DeliveryRow, Deps, EmailSender, Log, NotificationItem, OutboxItem, PushResult, PushSender,
  PushSubscriptionRow, ReportCandidate, UserRepo, ZaloBot, ZaloChatRow,
} from '../deps.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { forbidden } from '../lib/errors.ts';
import { memoryHomeworkAdmin, memoryHomeworkUser, type MemHwSub, type MemHwTask } from './homework_memory.ts';

type ReportStatus = ReportCandidate['reportStatus'];

export interface MemTenant { id: string; settings: Record<string, unknown> }
export interface MemClass { id: string; tenantId: string; name: string }
export interface MemStudent { id: string; tenantId: string; classId: string; fullName: string; birthYear: number | null; adultOptIn: boolean; enrolled: boolean; reminderPrefs: { morning?: boolean; evening?: boolean } | null }
export interface MemGuardianLink { id: string; tenantId: string; studentId: string; consentAt: string | null; consentRecord: Record<string, unknown> | null; revoked: boolean }
export interface MemCode { id: string; tenantId: string; targetKind: LinkTargetKind; targetId: string; hash: string; expiresAt: Date; usedAt: Date | null; revokedAt: Date | null }
export interface MemChat { id: string; tenantId: string; chatId: string; chatKind: ChatKind; displayName: string | null; zaloUserId: string | null; targetKind: LinkTargetKind; targetId: string; linkedAt: Date; unlinkedAt: Date | null; lastInboundAt: Date | null }
export interface MemOutbox { id: string; tenantId: string; zaloChatId: string; kind: OutboxKind; body: string; linkKind: 'guardian_token' | 'app' | null; guardianLinkId: string | null; reportDeliveryId: string | null; dedupeKey: string; status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled'; attempts: number; nextAttemptAt: Date; lockedUntil: Date | null; lastError: string | null; messageIds: string[]; sentAt: Date | null }
export interface MemDelivery { id: string; tenantId: string; reportId: string; guardianLinkId: string | null; status: DeliveryRow['status']; attempts: number; lastError: string | null; sentAt: Date | null; openedAt: Date | null }
export interface MemReport { id: string; tenantId: string; studentId: string; weekStart: string; status: ReportStatus; data: Record<string, unknown>; teacherNote: string | null }
export interface MemTask { tenantId: string; classId: string; localDate: string; title: string; dueAt: string; openStudentIds: string[] }
export interface MemUser { userId: string; perms: Record<string, string[]>; classScope?: string[] }
export interface MemNotification { tenantId: string; studentId: string | null; kind: string; localDate: string; dedupeKey: string; recipientUser?: string }

export interface MemAlert { tenantId: string; studentId: string; classId: string; kind: 'consecutive_missed' | 'low_completion'; weekStart: string; detail: Record<string, unknown>; digested: boolean }
export interface MemQueued {
  id: string; tenantId: string; recipientUser: string | null; studentId: string | null; kind: NotificationItem['kind'];
  payload: Record<string, unknown>; dedupeKey: string; status: 'pending' | 'sent' | 'failed'; attempts: number;
  scheduledFor: Date; lockedUntil: Date | null; channel: string | null; lastError: string | null;
}

export class MemoryStore {
  alertRows: (AlertCandidateRow & { tenantId: string; weekStart: string })[] = [];
  alerts: MemAlert[] = [];
  queue: MemQueued[] = [];
  emails = new Map<string, string>();            // userId → email
  pushSubs = new Map<string, PushSubscriptionRow[]>(); // userId → subscriptions
  files = new Set<string>();                     // storage paths in the submissions bucket
  memberships: { userId: string; tenantId: string; role: string }[] = [];
  deletedUsers: string[] = [];
  deletionLog: { id: string; tenantId: string; studentId: string; actor: string; files: number }[] = [];
  studentUsers = new Map<string, string>();      // studentId → userId
  tenants: MemTenant[] = [];
  classes: MemClass[] = [];
  students: MemStudent[] = [];
  guardianLinks: MemGuardianLink[] = [];
  codes: MemCode[] = [];
  chats: MemChat[] = [];
  inbound = new Set<string>();
  outbox: MemOutbox[] = [];
  deliveries: MemDelivery[] = [];
  reports: MemReport[] = [];
  tasks: MemTask[] = [];
  notifications: MemNotification[] = [];
  guardianTokens: { hash: string; guardianLinkId: string }[] = [];
  jobRuns = new Map<string, 'running' | 'succeeded' | 'failed'>();
  users = new Map<string, MemUser>(); // bearer token → user
  hwTasks: MemHwTask[] = [];
  hwSubs: MemHwSub[] = [];
  paDatasets = new Map<string, PaDataset>(); // classId → personalization analysis data
  private seq = 0;

  constructor(readonly now: () => Date = () => new Date()) {}

  /** UUID-shaped ids (the API validates UUIDs); the prefix is only for readability in the last group. */
  id(_prefix: string): string {
    this.seq++;
    return `00000000-0000-4000-8000-${String(this.seq).padStart(12, '0')}`;
  }

  /** Store a known code (demo/tests). */
  async addCode(targetKind: LinkTargetKind, targetId: string, tenantId: string, code: string, ttlHours = 72): Promise<MemCode> {
    const c: MemCode = {
      id: this.id('code'), tenantId, targetKind, targetId, hash: await sha256Hex(normalizeLinkCode(code)!),
      expiresAt: new Date(this.now().getTime() + ttlHours * 3_600_000), usedAt: null, revokedAt: null,
    };
    this.codes.push(c);
    return c;
  }

  /** Queue a personal notification (tests); dedupe like the SQL unique key. */
  enqueue(n: Omit<MemQueued, 'id' | 'status' | 'attempts' | 'lockedUntil' | 'channel' | 'lastError' | 'scheduledFor'> & { scheduledFor?: Date }): boolean {
    if (this.queue.some((q) => q.dedupeKey === n.dedupeKey)) return false;
    this.queue.push({ ...n, id: this.id('notif'), status: 'pending', attempts: 0, lockedUntil: null, channel: null, lastError: null, scheduledFor: n.scheduledFor ?? this.now() });
    return true;
  }

  staffWith(tenantId: string, perm: string): string[] {
    return [...this.users.values()].filter((u) => u.perms[tenantId]?.includes(perm)).map((u) => u.userId);
  }

  activeChats(): MemChat[] {
    return this.chats.filter((c) => !c.unlinkedAt);
  }
}

const chatRow = (c: MemChat): ZaloChatRow => ({
  id: c.id, tenantId: c.tenantId, chatKind: c.chatKind, targetKind: c.targetKind,
  guardianLinkId: c.targetKind === 'guardian' ? c.targetId : null,
  studentId: c.targetKind === 'student' ? c.targetId : null,
  classId: c.targetKind === 'class_group' ? c.targetId : null,
  displayName: c.displayName, linkedAt: c.linkedAt.toISOString(), lastInboundAt: c.lastInboundAt?.toISOString() ?? null,
});

export function memoryAdminRepo(s: MemoryStore): AdminRepo {
  const studentOf = (id: string) => s.students.find((x) => x.id === id);

  function deliveryFor(reportId: string, guardianLinkId: string | null, tenantId: string): MemDelivery {
    let d = s.deliveries.find((x) => x.reportId === reportId && x.guardianLinkId === guardianLinkId);
    if (!d) {
      d = { id: s.id('delivery'), tenantId, reportId, guardianLinkId, status: 'pending', attempts: 0, lastError: null, sentAt: null, openedAt: null };
      s.deliveries.push(d);
    }
    return d;
  }

  function addOutbox(o: Omit<MemOutbox, 'id' | 'status' | 'attempts' | 'nextAttemptAt' | 'lockedUntil' | 'lastError' | 'messageIds' | 'sentAt'>): boolean {
    if (s.outbox.some((x) => x.dedupeKey === o.dedupeKey)) return false;
    s.outbox.push({ ...o, id: s.id('outbox'), status: 'pending', attempts: 0, nextAttemptAt: s.now(), lockedUntil: null, lastError: null, messageIds: [], sentAt: null });
    return true;
  }

  return {
    ...memoryHomeworkAdmin(s),
    async listTenants() { return s.tenants.map((t) => ({ id: t.id, settings: t.settings })); },
    async claimJob(job, runKey) {
      const k = `${job}|${runKey}`;
      const st = s.jobRuns.get(k);
      if (st && st !== 'failed') return false;
      s.jobRuns.set(k, 'running');
      return true;
    },
    async finishJob(job, runKey, ok) { s.jobRuns.set(`${job}|${runKey}`, ok ? 'succeeded' : 'failed'); },
    async releaseTasks() { return 0; },
    async freezeWeek() { return 0; },
    async draftReports() { return 0; },
    async listWeekReports(tenantId, weekStart) {
      return s.reports.filter((r) => r.tenantId === tenantId && r.weekStart === weekStart).map((r) => ({ id: r.id, status: r.status }));
    },
    async markReportsSent(ids) {
      let n = 0;
      for (const r of s.reports) if (ids.includes(r.id) && r.status !== 'sent' && r.status !== 'held') { r.status = 'sent'; n++; }
      return n;
    },

    async guardianReport(hex) {
      const tok = s.guardianTokens.find((t) => t.hash === hex);
      const link = tok && s.guardianLinks.find((l) => l.id === tok.guardianLinkId);
      if (!tok || !link || !link.consentAt || link.revoked) return { status: 'invalid' };
      const report = s.reports.filter((r) => r.studentId === link.studentId && r.status === 'sent').sort((a, b) => b.weekStart.localeCompare(a.weekStart))[0];
      if (!report) return { status: 'no_report', tenantId: link.tenantId };
      const d = s.deliveries.find((x) => x.reportId === report.id && x.guardianLinkId === link.id && !x.openedAt);
      if (d) { d.openedAt = s.now(); d.status = 'opened'; }
      return { status: 'ok', tenantId: link.tenantId, body: { ...report.data, teacherNote: report.teacherNote, weekStart: report.weekStart } };
    },
    async acceptInvitation() { return { status: 'invalid' }; },

    async inboundOnce(messageId, chatId) {
      if (s.inbound.has(messageId)) return false;
      s.inbound.add(messageId);
      for (const c of s.activeChats()) if (c.chatId === chatId) c.lastInboundAt = s.now();
      return true;
    },
    async redeemLinkCode(hex, chatId, kind, displayName, zaloUserId) {
      const code = s.codes.find((c) => c.hash === hex);
      if (!code || code.usedAt || code.revokedAt || code.expiresAt <= s.now()) return { status: 'invalid' };
      if (code.targetKind === 'class_group' && kind !== 'group') return { status: 'needs_group' };
      if (code.targetKind !== 'class_group' && kind !== 'private') return { status: 'needs_private' };
      code.usedAt = s.now();
      if (code.targetKind !== 'class_group') {
        for (const c of s.activeChats()) if (c.targetKind === code.targetKind && c.targetId === code.targetId && c.chatId !== chatId) c.unlinkedAt = s.now();
      }
      let chat = s.activeChats().find((c) => c.targetKind === code.targetKind && c.targetId === code.targetId && c.chatId === chatId);
      if (!chat) {
        chat = { id: s.id('chat'), tenantId: code.tenantId, chatId, chatKind: kind, displayName, zaloUserId, targetKind: code.targetKind, targetId: code.targetId, linkedAt: s.now(), unlinkedAt: null, lastInboundAt: null };
        s.chats.push(chat);
      }
      let label: string | null = null;
      let needsConsent = false;
      if (code.targetKind === 'guardian') {
        const gl = s.guardianLinks.find((l) => l.id === code.targetId)!;
        label = studentOf(gl.studentId)?.fullName ?? null;
        needsConsent = !gl.consentAt;
      } else if (code.targetKind === 'student') label = studentOf(code.targetId)?.fullName ?? null;
      else label = s.classes.find((c) => c.id === code.targetId)?.name ?? null;
      return { status: 'linked', targetKind: code.targetKind, tenantId: code.tenantId, zaloChatId: chat.id, label, needsConsent };
    },
    async recordConsent(chatId, zaloUserId, displayName, version) {
      let n = 0;
      for (const c of s.activeChats()) {
        if (c.chatId !== chatId || c.chatKind !== 'private' || c.targetKind !== 'guardian') continue;
        const gl = s.guardianLinks.find((l) => l.id === c.targetId);
        if (gl && !gl.consentAt && !gl.revoked) {
          gl.consentAt = s.now().toISOString();
          gl.consentRecord = { via: 'zalo_bot', zalo_user_id: zaloUserId, display_name: displayName, text_version: version, at: gl.consentAt };
          n++;
        }
      }
      return n;
    },
    async unlinkByChat(chatId) {
      const chats = s.activeChats().filter((c) => c.chatId === chatId);
      for (const o of s.outbox) if (chats.some((c) => c.id === o.zaloChatId) && (o.status === 'pending' || o.status === 'sending')) o.status = 'cancelled';
      for (const c of chats) c.unlinkedAt = s.now();
      return chats.length;
    },

    async claimOutbox(limit) {
      const now = s.now();
      const due = s.outbox
        .filter((o) => (o.status === 'pending' && o.nextAttemptAt <= now) || (o.status === 'sending' && o.lockedUntil && o.lockedUntil < now))
        .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
        .slice(0, limit);
      return due.map((o): OutboxItem => {
        o.status = 'sending';
        o.lockedUntil = new Date(now.getTime() + 120_000);
        const chat = s.chats.find((c) => c.id === o.zaloChatId)!;
        return {
          id: o.id, tenantId: o.tenantId, kind: o.kind, body: o.body, linkKind: o.linkKind, guardianLinkId: o.guardianLinkId,
          reportDeliveryId: o.reportDeliveryId, attempts: o.attempts, chatId: chat.chatId, chatKind: chat.chatKind,
          chatActive: !chat.unlinkedAt, settings: s.tenants.find((t) => t.id === o.tenantId)?.settings ?? {},
        };
      });
    },
    async outboxResult(id, r) {
      const o = s.outbox.find((x) => x.id === id);
      if (!o) return;
      const d = o.reportDeliveryId ? s.deliveries.find((x) => x.id === o.reportDeliveryId) : undefined;
      o.lockedUntil = null;
      switch (r.outcome) {
        case 'sent':
          Object.assign(o, { status: 'sent', attempts: o.attempts + 1, sentAt: s.now(), messageIds: r.messageIds, lastError: null });
          if (d && (d.status === 'pending' || d.status === 'failed')) Object.assign(d, { status: 'sent', sentAt: s.now(), attempts: d.attempts + 1, lastError: null });
          break;
        case 'retry':
          Object.assign(o, { status: 'pending', attempts: o.attempts + 1, nextAttemptAt: r.nextAt, lastError: r.error });
          if (d) Object.assign(d, { attempts: d.attempts + 1, lastError: r.error });
          break;
        case 'deferred':
          Object.assign(o, { status: 'pending', nextAttemptAt: r.nextAt });
          break;
        default:
          Object.assign(o, { status: r.outcome, attempts: o.attempts + (r.outcome === 'failed' ? 1 : 0), lastError: r.error });
          if (d) {
            Object.assign(d, { status: 'failed', attempts: d.attempts + (r.outcome === 'failed' ? 1 : 0), lastError: r.error });
            s.notifications.push({ tenantId: o.tenantId, studentId: null, kind: 'report_failed', localDate: s.now().toISOString().slice(0, 10), dedupeKey: `report_failed:${d.id}` });
          }
      }
    },
    async issueGuardianToken(linkId, hex) {
      const gl = s.guardianLinks.find((l) => l.id === linkId && !l.revoked);
      if (!gl) return null;
      s.guardianTokens.push({ hash: hex, guardianLinkId: linkId });
      return s.id('token');
    },
    async reportCandidates(tenantId, weekStart) {
      const out: ReportCandidate[] = [];
      for (const r of s.reports.filter((x) => x.tenantId === tenantId && x.weekStart === weekStart)) {
        const st = studentOf(r.studentId)!;
        const base = { reportId: r.id, reportStatus: r.status, studentId: st.id, birthYear: st.birthYear, adultOptIn: st.adultOptIn, data: r.data, teacherNote: r.teacherNote };
        for (const gl of s.guardianLinks.filter((l) => l.studentId === st.id)) {
          for (const c of s.activeChats().filter((c) => c.targetKind === 'guardian' && c.targetId === gl.id)) {
            out.push({ ...base, recipient: 'guardian', guardianLinkId: gl.id, consentAt: gl.consentAt, linkRevoked: gl.revoked, zaloChatId: c.id });
          }
        }
        for (const c of s.activeChats().filter((c) => c.targetKind === 'student' && c.targetId === st.id)) {
          out.push({ ...base, recipient: 'student', guardianLinkId: null, consentAt: null, linkRevoked: false, zaloChatId: c.id });
        }
      }
      return out;
    },
    async reportGroups(tenantId, weekStart) {
      const classIds = new Set(s.reports.filter((r) => r.tenantId === tenantId && r.weekStart === weekStart).map((r) => studentOf(r.studentId)?.classId));
      return s.activeChats()
        .filter((c) => c.tenantId === tenantId && c.targetKind === 'class_group' && classIds.has(c.targetId))
        .map((c) => ({ zaloChatId: c.id, classId: c.targetId, className: s.classes.find((k) => k.id === c.targetId)?.name ?? '' }));
    },
    async enqueueReport(i) {
      const d = deliveryFor(i.reportId, i.guardianLinkId, i.tenantId);
      return addOutbox({ tenantId: i.tenantId, zaloChatId: i.zaloChatId, kind: i.kind, body: i.body, linkKind: i.linkKind, guardianLinkId: i.guardianLinkId, reportDeliveryId: d.id, dedupeKey: i.dedupeKey });
    },
    async studentReminderCandidates(tenantId, localDate) {
      return s.activeChats().filter((c) => c.tenantId === tenantId && c.targetKind === 'student').map((c) => {
        const st = studentOf(c.targetId)!;
        return {
          studentId: st.id, zaloChatId: c.id, reminderPrefs: st.reminderPrefs, enrolledActive: st.enrolled,
          sentToday: s.notifications.filter((n) => n.studentId === st.id && n.localDate === localDate && (n.kind === 'reminder_morning' || n.kind === 'reminder_evening')).length,
          tasks: s.tasks.filter((t) => t.classId === st.classId && t.localDate === localDate)
            .map((t) => ({ title: t.title, dueAt: t.dueAt, open: t.openStudentIds.includes(st.id) })),
        };
      });
    },
    async groupReminderCandidates(tenantId, localDate) {
      return s.activeChats().filter((c) => c.tenantId === tenantId && c.targetKind === 'class_group').map((c) => {
        const tasks = s.tasks.filter((t) => t.classId === c.targetId && t.localDate === localDate);
        return {
          zaloChatId: c.id, classId: c.targetId, className: s.classes.find((k) => k.id === c.targetId)?.name ?? '',
          tasks: tasks.map((t) => ({ title: t.title, dueAt: t.dueAt })),
          openCount: tasks.reduce((n, t) => n + t.openStudentIds.length, 0),
        };
      });
    },
    async enqueueMessage(i) {
      if (i.notification) {
        if (s.notifications.some((n) => n.dedupeKey === i.notification!.dedupeKey)) return false;
        s.notifications.push({ tenantId: i.tenantId, studentId: i.notification.studentId, kind: i.notification.kind, localDate: i.notification.localDate, dedupeKey: i.notification.dedupeKey });
      }
      return addOutbox({ tenantId: i.tenantId, zaloChatId: i.zaloChatId, kind: i.kind, body: i.body, linkKind: null, guardianLinkId: null, reportDeliveryId: null, dedupeKey: i.dedupeKey });
    },

    async alertCandidates(tenantId, weekStart, localDate) {
      return s.alertRows.filter((r) => r.tenantId === tenantId && r.weekStart === weekStart && r.taskDate <= localDate)
        .map(({ studentId, classId, taskDate, dueAt, status }) => ({ studentId, classId, taskDate, dueAt, status }));
    },
    async recordAlert(a) {
      if (s.alerts.some((x) => x.studentId === a.studentId && x.kind === a.kind && x.weekStart === a.weekStart)) return false;
      s.alerts.push({ ...a, digested: false });
      return true;
    },
    async teacherDigest(tenantId, localDate) {
      const open = s.alerts.filter((a) => a.tenantId === tenantId && !a.digested);
      let n = 0;
      if (open.length) {
        for (const userId of s.staffWith(tenantId, 'alert.read')) {
          const scope = [...s.users.values()].find((u) => u.userId === userId)?.classScope;
          const mine = open.filter((a) => !scope || scope.includes(a.classId));
          if (!mine.length) continue;
          const items = mine.map((a) => ({ student: studentOf(a.studentId)?.fullName ?? '', class: s.classes.find((c) => c.id === a.classId)?.name ?? '', kind: a.kind }));
          if (s.enqueue({ tenantId, recipientUser: userId, studentId: null, kind: 'teacher_digest', payload: { count: items.length, items }, dedupeKey: `teacher_digest:${userId}:${localDate}` })) n++;
        }
      }
      for (const a of open) a.digested = true;
      return n;
    },
    async reviewReminder(tenantId, weekStart) {
      const pending = s.reports.filter((r) => r.tenantId === tenantId && r.weekStart === weekStart && r.status === 'draft').length;
      if (!pending) return 0;
      let n = 0;
      for (const userId of s.staffWith(tenantId, 'report.review')) {
        if (s.enqueue({ tenantId, recipientUser: userId, studentId: null, kind: 'report_review', payload: { count: pending, week_start: weekStart }, dedupeKey: `report_review:${userId}:${weekStart}` })) n++;
      }
      return n;
    },

    async claimNotifications(limit) {
      const now = s.now();
      const due = s.queue.filter((q) => q.status === 'pending' && q.scheduledFor <= now && (!q.lockedUntil || q.lockedUntil < now)).slice(0, limit);
      return due.map((q): NotificationItem => {
        q.lockedUntil = new Date(now.getTime() + 120_000);
        const userId = q.recipientUser ?? (q.studentId ? s.studentUsers.get(q.studentId) ?? null : null);
        const chat = q.studentId ? s.activeChats().find((c) => c.targetKind === 'student' && c.targetId === q.studentId && c.chatKind === 'private') : undefined;
        return {
          id: q.id, tenantId: q.tenantId, recipientUser: q.recipientUser, studentId: q.studentId, kind: q.kind, payload: q.payload, attempts: q.attempts,
          settings: s.tenants.find((t) => t.id === q.tenantId)?.settings ?? {},
          email: userId ? s.emails.get(userId) ?? null : null, push: userId ? s.pushSubs.get(userId) ?? [] : [], zaloChat: chat?.chatId ?? null,
        };
      });
    },
    async notificationResult(id, r) {
      const q = s.queue.find((x) => x.id === id)!;
      q.lockedUntil = null;
      if (r.outcome === 'sent') { q.status = 'sent'; q.channel = r.channel; q.attempts++; }
      else if (r.outcome === 'retry') { q.attempts++; q.scheduledFor = r.nextAt; q.lastError = r.error; }
      else if (r.outcome === 'deferred') q.scheduledFor = r.nextAt;
      else { q.status = 'failed'; q.attempts++; q.lastError = r.error; }
    },
    async pushSubscriptionGone(endpoint) {
      for (const [k, v] of s.pushSubs) s.pushSubs.set(k, v.filter((x) => x.endpoint !== endpoint));
    },

    async getReport(id) {
      const r = s.reports.find((x) => x.id === id);
      return r ? { id: r.id, tenantId: r.tenantId, studentId: r.studentId, weekStart: r.weekStart, status: r.status } : null;
    },
    async approveReport(id) {
      const r = s.reports.find((x) => x.id === id);
      if (r && r.status !== 'sent') r.status = 'approved';
    },

    async getStudent(id) {
      const st = studentOf(id);
      return st ? { id: st.id, tenantId: st.tenantId, userId: s.studentUsers.get(st.id) ?? null } : null;
    },
    async listStudentFiles(tenantId, studentId) {
      return [...s.files].filter((f) => f.startsWith(`${tenantId}/${studentId}/`));
    },
    async removeFiles(paths) {
      let n = 0;
      for (const p of paths) if (s.files.delete(p)) n++;
      return n;
    },
    async deleteStudentData(studentId, actor, files) {
      const st = studentOf(studentId);
      if (!st) return null;
      s.students = s.students.filter((x) => x.id !== studentId);
      s.reports = s.reports.filter((x) => x.studentId !== studentId);
      s.guardianLinks = s.guardianLinks.filter((x) => x.studentId !== studentId);
      s.alerts = s.alerts.filter((x) => x.studentId !== studentId);
      s.queue = s.queue.filter((x) => x.studentId !== studentId);
      s.chats = s.chats.filter((c) => !(c.targetKind === 'student' && c.targetId === studentId));
      const userId = s.studentUsers.get(studentId);
      if (userId) s.memberships = s.memberships.filter((m) => !(m.userId === userId && m.tenantId === st.tenantId && m.role === 'student'));
      const id = s.id('deletion');
      s.deletionLog.push({ id, tenantId: st.tenantId, studentId, actor, files });
      return id;
    },
    async deleteUserIfOrphan(userId) {
      if (s.memberships.some((m) => m.userId === userId)) return false;
      s.deletedUsers.push(userId);
      return true;
    },
  };
}

export function memoryUserRepo(s: MemoryStore, authorization: string | null): UserRepo {
  const token = authorization?.replace(/^Bearer\s+/i, '') ?? '';
  const user = s.users.get(token);
  const has = (tenantId: string, perm: string) => !!user?.perms[tenantId]?.includes(perm);
  const inScope = (classId: string | null | undefined) => !user?.classScope || (classId != null && user.classScope.includes(classId));

  function targetTenant(kind: LinkTargetKind, id: string): string | null {
    if (kind === 'guardian') {
      const gl = s.guardianLinks.find((l) => l.id === id && !l.revoked);
      return gl && has(gl.tenantId, 'guardian.write') ? gl.tenantId : null;
    }
    if (kind === 'student') {
      const st = s.students.find((x) => x.id === id);
      return st && has(st.tenantId, 'student.write') && inScope(st.classId) ? st.tenantId : null;
    }
    const c = s.classes.find((x) => x.id === id);
    return c && has(c.tenantId, 'class.write') && inScope(c.id) ? c.tenantId : null;
  }

  function visible(c: MemChat): boolean {
    if (c.targetKind === 'class_group') return has(c.tenantId, 'class.read') && inScope(c.targetId);
    if (c.targetKind === 'guardian') return has(c.tenantId, 'guardian.contact.read');
    const st = s.students.find((x) => x.id === c.targetId);
    return has(c.tenantId, 'student.read') && inScope(st?.classId);
  }

  return {
    ...memoryHomeworkUser(s, has, inScope),
    async userId() { return user?.userId ?? null; },
    async personalizationDataset(classId) {
      const c = s.classes.find((x) => x.id === classId);
      if (!c || !has(c.tenantId, 'report.review') || !inScope(c.id)) throw forbidden();
      return s.paDatasets.get(classId) ?? { classId, className: c.name, asOf: s.now().toISOString(), students: [], tasks: [], work: [], assignments: [], assessments: [] };
    },
    async hasPerm(tenantId, perm) { return has(tenantId, perm); },
    async createLinkCode(kind, targetId, hex) {
      const tenantId = targetTenant(kind, targetId);
      if (!tenantId) throw forbidden();
      for (const c of s.codes) if (!c.usedAt && !c.revokedAt && c.targetKind === kind && c.targetId === targetId) c.revokedAt = s.now();
      const code: MemCode = { id: s.id('code'), tenantId, targetKind: kind, targetId, hash: hex, expiresAt: new Date(s.now().getTime() + 72 * 3_600_000), usedAt: null, revokedAt: null };
      s.codes.push(code);
      return { id: code.id, expiresAt: code.expiresAt.toISOString() };
    },
    async listChats({ tenantId, classId, studentId }) {
      return s.activeChats()
        .filter((c) => c.tenantId === tenantId && visible(c))
        .filter((c) => !classId || (c.targetKind === 'class_group' && c.targetId === classId))
        .filter((c) => !studentId || (c.targetKind === 'student' && c.targetId === studentId))
        .map(chatRow);
    },
    async unlinkChat(id) {
      const c = s.chats.find((x) => x.id === id);
      if (!c || !targetTenant(c.targetKind, c.targetId)) throw forbidden();
      c.unlinkedAt ??= s.now();
      for (const o of s.outbox) if (o.zaloChatId === id && (o.status === 'pending' || o.status === 'sending')) o.status = 'cancelled';
    },
    async listDeliveries(tenantId, weekStart) {
      return s.deliveries.filter((d) => d.tenantId === tenantId).flatMap((d): DeliveryRow[] => {
        const r = s.reports.find((x) => x.id === d.reportId);
        if (!r || r.weekStart !== weekStart) return [];
        return [{
          id: d.id, reportId: d.reportId, weekStart: r.weekStart, studentId: r.studentId,
          studentName: s.students.find((x) => x.id === r.studentId)?.fullName ?? null, guardianLinkId: d.guardianLinkId,
          status: d.status, attempts: d.attempts, lastError: d.lastError, sentAt: d.sentAt?.toISOString() ?? null, openedAt: d.openedAt?.toISOString() ?? null,
        }];
      });
    },
    async retryDelivery(id) {
      const d = s.deliveries.find((x) => x.id === id);
      if (!d || !has(d.tenantId, 'report.send')) throw forbidden();
      let n = 0;
      for (const o of s.outbox) {
        const chat = s.chats.find((c) => c.id === o.zaloChatId);
        if (o.reportDeliveryId === id && o.status === 'failed' && chat && !chat.unlinkedAt) {
          Object.assign(o, { status: 'pending', attempts: 0, nextAttemptAt: s.now(), lastError: null });
          n++;
        }
      }
      if (n) Object.assign(d, { status: 'pending', attempts: 0, lastError: null });
      return n;
    },
  };
}

/** Fake bot: records messages; `failNext` makes the next N sends fail (retry tests). */
export class FakeZaloBot implements ZaloBot {
  sent: { chatId: string; text: string }[] = [];
  failNext = 0;
  webhook: { url: string | null; secret: string | null } = { url: null, secret: null };
  private n = 0;

  async getMe() { return { id: 'bot-demo', accountName: 'IELTS Demo Bot', canJoinGroups: true, raw: {} }; }
  async sendMessage(chatId: string, text: string) {
    if (this.failNext > 0) { this.failNext--; throw new Error('zalo sendMessage failed: 500 simulated'); }
    this.sent.push({ chatId, text });
    return { messageId: `msg-${++this.n}` };
  }
  async setWebhook(url: string, secret: string) { this.webhook = { url, secret }; return { url, updatedAt: Date.now() }; }
  async getWebhookInfo() { return { url: this.webhook.url, updatedAt: null }; }
  async deleteWebhook() { this.webhook = { url: null, secret: null }; return { url: null, updatedAt: Date.now() }; }
}

/** Fake web push: records sends; endpoints listed in `gone` answer 410. */
export class FakePush implements PushSender {
  sent: { endpoint: string; title: string; body: string; url: string }[] = [];
  gone = new Set<string>();
  failAll = false;
  async send(sub: PushSubscriptionRow, p: { title: string; body: string; url: string }): Promise<PushResult> {
    if (this.gone.has(sub.endpoint)) return { ok: false, gone: true, error: '410' };
    if (this.failAll) return { ok: false, gone: false, error: '500' };
    this.sent.push({ endpoint: sub.endpoint, title: p.title, body: p.body, url: p.url });
    return { ok: true };
  }
}

export class FakeEmail implements EmailSender {
  sent: { to: string; subject: string; text: string; html: string }[] = [];
  fail = false;
  async send(m: { to: string; subject: string; text: string; html: string }) {
    if (this.fail) throw new Error('email 500');
    this.sent.push(m);
  }
}

export interface MemoryDeps extends Deps { store: MemoryStore; fakeBot: FakeZaloBot; fakePush: FakePush; fakeEmail: FakeEmail; logs: { level: string; msg: string; fields?: Record<string, unknown> }[] }

export function memoryDeps(opts: { now?: () => Date; config?: Partial<Config>; bot?: boolean; push?: boolean; email?: boolean; quiet?: boolean } = {}): MemoryDeps {
  const now = opts.now ?? (() => new Date());
  const store = new MemoryStore(now);
  const fakeBot = new FakeZaloBot();
  const fakePush = new FakePush();
  const fakeEmail = new FakeEmail();
  const logs: MemoryDeps['logs'] = [];
  const log: Log = (level, msg, fields) => {
    logs.push({ level, msg, fields });
    if (!opts.quiet) console.log(JSON.stringify({ level, msg, ...fields }));
  };
  let counter = 0;
  return {
    store, fakeBot, fakePush, fakeEmail, logs, log, now,
    push: opts.push === false ? null : fakePush,
    email: opts.email === false ? null : fakeEmail,
    admin: memoryAdminRepo(store),
    asUser: (authorization) => memoryUserRepo(store, authorization),
    bot: opts.bot === false ? null : fakeBot,
    config: {
      appBaseUrl: 'https://app.example.test', publicApiUrl: null, schedulerSecret: 'scheduler-secret', opsSecret: 'ops-secret',
      zaloWebhookSecret: 'zalo-webhook-secret', zaloGroupsEnabled: true, vapidPublicKey: 'BDemoVapidPublicKey', ...opts.config,
    },
    // Deterministic but varied bytes so codes and tokens are unique in tests.
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => (i * 37 + ++counter * 101) % 248),
  };
}

/** Fixed ids of the demo data (copy them into Swagger UI). */
export const DEMO = {
  tenant: '10000000-0000-4000-8000-000000000001',
  class: '30000000-0000-4000-8000-000000000001',
  studentMinh: '40000000-0000-4000-8000-000000000001',
  studentHoa: '40000000-0000-4000-8000-000000000002',
  guardianLinkMinh: '50000000-0000-4000-8000-000000000001',
} as const;

/** Demo data for the local Swagger server and tests. */
export async function seedDemo(d: MemoryDeps): Promise<void> {
  const s = d.store;
  const T = DEMO.tenant;
  s.tenants.push({ id: T, settings: {} });
  s.classes.push({ id: DEMO.class, tenantId: T, name: 'IELTS 6.5 Tối 2-4-6' });
  s.students.push(
    { id: DEMO.studentMinh, tenantId: T, classId: DEMO.class, fullName: 'Nguyễn Minh', birthYear: 2010, adultOptIn: false, enrolled: true, reminderPrefs: null },
    { id: DEMO.studentHoa, tenantId: T, classId: DEMO.class, fullName: 'Trần Hoa', birthYear: 1998, adultOptIn: false, enrolled: true, reminderPrefs: null },
  );
  s.guardianLinks.push({ id: DEMO.guardianLinkMinh, tenantId: T, studentId: DEMO.studentMinh, consentAt: null, consentRecord: null, revoked: false });
  const ownerPerms = ['tenant.manage', 'class.read', 'class.write', 'student.read', 'student.write', 'guardian.contact.read', 'guardian.write', 'challenge.write', 'report.review', 'report.send', 'alert.read', 'data.delete'];
  s.users.set('demo-owner', { userId: 'user-owner', perms: { [T]: ownerPerms } });
  s.users.set('demo-assistant', { userId: 'user-ta', perms: { [T]: ['class.read', 'student.read', 'alert.read'] }, classScope: [DEMO.class] });
  // A signed-in student (web homework, FR-HW): Bearer demo-student plays Nguyễn Minh.
  s.users.set('demo-student', { userId: 'user-minh-student', perms: { [T]: ['self.work', 'self.report.read'] } });
  s.studentUsers.set(DEMO.studentMinh, 'user-minh-student');
  s.memberships.push({ userId: 'user-owner', tenantId: T, role: 'owner' }, { userId: 'user-ta', tenantId: T, role: 'assistant' });
  await s.addCode('guardian', DEMO.guardianLinkMinh, T, 'GUARD-22222');
  await s.addCode('student', DEMO.studentMinh, T, 'STUDY-22222');
  await s.addCode('class_group', DEMO.class, T, 'GRPAA-22222');
  // Personalization analysis: the two demo students plus six made-up classmates, 3 weeks before + 3 after.
  const paStudents = [
    { id: DEMO.studentMinh, name: 'Nguyễn Minh' }, { id: DEMO.studentHoa, name: 'Trần Hoa' },
    ...['Lê Thu Trang', 'Phạm Đức Long', 'Võ Ngọc Hân', 'Bùi Gia Bảo', 'Đỗ Khánh Linh', 'Mai Xuân Thịnh']
      .map((name, i) => ({ id: `40000000-0000-4000-8000-0000000000${String(i + 3).padStart(2, '0')}`, name })),
  ];
  s.paDatasets.set(DEMO.class, demoPersonalizationDataset({
    classId: DEMO.class, className: 'IELTS 6.5 Tối 2-4-6', today: localToday(d.now(), resolveSettings(null)), students: paStudents,
  }));
}
