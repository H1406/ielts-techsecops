// Ports used by the routed API. Real implementations: repo/supabase.ts + zalo/client.ts.
// In-memory implementations (tests and the local Swagger demo): dev/memory.ts.
import type { ChatKind, LinkTargetKind, OutboxKind } from '../_shared/domain/zalo.ts';

export type LogLevel = 'info' | 'warn' | 'error';
export type Log = (level: LogLevel, msg: string, fields?: Record<string, unknown>) => void;

export interface Config {
  /** Web app origin, used for guardian links (`/r#token`) and "open app" links. */
  appBaseUrl: string;
  /** Public base URL of the functions gateway, e.g. https://<ref>.supabase.co/functions/v1 (Swagger "servers"). */
  publicApiUrl: string | null;
  schedulerSecret: string | null;
  opsSecret: string | null;
  zaloWebhookSecret: string | null;
  /** Zalo Bot group chats are an internal preview on Zalo's side; this switch turns group features off. */
  zaloGroupsEnabled: boolean;
}

// ----------------------------------------------------------------------------- Zalo Bot API port

export interface ZaloBotInfo { id: string; accountName: string | null; canJoinGroups: boolean | null; raw: unknown }
export interface ZaloWebhookInfo { url: string | null; updatedAt: string | number | null }

export interface ZaloBot {
  getMe(): Promise<ZaloBotInfo>;
  sendMessage(chatId: string, text: string): Promise<{ messageId: string | null }>;
  setWebhook(url: string, secretToken: string): Promise<ZaloWebhookInfo>;
  getWebhookInfo(): Promise<ZaloWebhookInfo>;
  deleteWebhook(): Promise<ZaloWebhookInfo>;
}

// ----------------------------------------------------------------------------- service-role repository

export interface TenantRow { id: string; settings: unknown }

export type RedeemResult =
  | { status: 'invalid' | 'needs_group' | 'needs_private' }
  | { status: 'linked'; targetKind: LinkTargetKind; tenantId: string; zaloChatId: string; label: string | null; needsConsent: boolean };

export interface OutboxItem {
  id: string;
  tenantId: string;
  kind: OutboxKind;
  body: string;
  linkKind: 'guardian_token' | 'app' | null;
  guardianLinkId: string | null;
  reportDeliveryId: string | null;
  attempts: number;
  chatId: string;
  chatKind: ChatKind;
  chatActive: boolean;
  settings: unknown;
}

export type OutboxOutcome =
  | { outcome: 'sent'; messageIds: string[] }
  | { outcome: 'retry'; error: string; nextAt: Date }
  | { outcome: 'deferred'; nextAt: Date }
  | { outcome: 'failed' | 'cancelled'; error: string };

export interface ReportCandidate {
  reportId: string;
  reportStatus: 'draft' | 'held' | 'approved' | 'sent';
  studentId: string;
  birthYear: number | null;
  adultOptIn: boolean;
  recipient: 'guardian' | 'student';
  guardianLinkId: string | null;
  consentAt: string | null;
  linkRevoked: boolean;
  zaloChatId: string;
  data: Record<string, unknown>;
  teacherNote: string | null;
}

export interface StudentReminderCandidate {
  studentId: string;
  zaloChatId: string;
  reminderPrefs: { morning?: boolean; evening?: boolean } | null;
  enrolledActive: boolean;
  sentToday: number;
  tasks: { title: string; dueAt: string; open: boolean }[];
}

export interface GroupReminderCandidate {
  zaloChatId: string;
  classId: string;
  className: string;
  tasks: { title: string; dueAt: string }[];
  openCount: number;
}

export type GuardianReportResult =
  | { status: 'ok'; tenantId: string; body: Record<string, unknown> }
  | { status: 'invalid' }
  | { status: 'no_report'; tenantId: string };

export type AcceptInviteResult =
  | { status: 'ok'; kind: string; tenantId: string }
  | { status: 'invalid' | 'consent_required' | 'already_used' | 'conflict' };

export interface AdminRepo {
  // jobs
  listTenants(): Promise<TenantRow[]>;
  claimJob(job: string, runKey: string): Promise<boolean>;
  finishJob(job: string, runKey: string, ok: boolean, error?: string): Promise<void>;
  releaseTasks(tenantId: string, localDate: string): Promise<number>;
  freezeWeek(tenantId: string, weekStart: string): Promise<number>;
  draftReports(tenantId: string, weekStart: string): Promise<number>;
  listWeekReports(tenantId: string, weekStart: string): Promise<{ id: string; status: ReportCandidate['reportStatus'] }[]>;
  markReportsSent(reportIds: string[]): Promise<number>;

  // guardians and invitations (moved from the old single-purpose functions)
  guardianReport(tokenSha256Hex: string): Promise<GuardianReportResult>;
  acceptInvitation(input: { userId: string; tokenSha256Hex: string; consent: boolean; consentTextVersion: string }): Promise<AcceptInviteResult>;

  // zalo webhook
  inboundOnce(messageId: string, chatId: string): Promise<boolean>;
  redeemLinkCode(codeSha256Hex: string, chatId: string, kind: ChatKind, displayName: string | null, zaloUserId: string): Promise<RedeemResult>;
  recordConsent(chatId: string, zaloUserId: string, displayName: string | null, textVersion: string): Promise<number>;
  unlinkByChat(chatId: string): Promise<number>;

  // zalo outbox
  claimOutbox(limit: number): Promise<OutboxItem[]>;
  outboxResult(id: string, result: OutboxOutcome): Promise<void>;
  issueGuardianToken(guardianLinkId: string, tokenSha256Hex: string): Promise<string | null>;
  reportCandidates(tenantId: string, weekStart: string): Promise<ReportCandidate[]>;
  reportGroups(tenantId: string, weekStart: string): Promise<{ zaloChatId: string; classId: string; className: string }[]>;
  enqueueReport(input: {
    tenantId: string; reportId: string; guardianLinkId: string | null; zaloChatId: string;
    kind: 'report_guardian' | 'report_student'; body: string; linkKind: 'guardian_token' | 'app'; dedupeKey: string;
  }): Promise<boolean>;
  studentReminderCandidates(tenantId: string, localDate: string): Promise<StudentReminderCandidate[]>;
  groupReminderCandidates(tenantId: string, localDate: string): Promise<GroupReminderCandidate[]>;
  enqueueMessage(input: {
    tenantId: string; zaloChatId: string; kind: 'reminder_student' | 'reminder_group' | 'reports_ready_group';
    body: string; dedupeKey: string;
    /** Student reminders: canonical BR-08 notification row (shared 2/day cap across channels). */
    notification?: { studentId: string; kind: 'reminder_morning' | 'reminder_evening'; localDate: string; dedupeKey: string };
  }): Promise<boolean>;
}

// ----------------------------------------------------------------------------- caller-scoped repository (RLS)

export interface ZaloChatRow {
  id: string;
  tenantId: string;
  chatKind: ChatKind;
  targetKind: LinkTargetKind;
  guardianLinkId: string | null;
  studentId: string | null;
  classId: string | null;
  displayName: string | null;
  linkedAt: string;
  lastInboundAt: string | null;
}

export interface DeliveryRow {
  id: string;
  reportId: string;
  weekStart: string;
  studentId: string;
  studentName: string | null;
  guardianLinkId: string | null;
  status: 'pending' | 'sent' | 'delivered' | 'opened' | 'failed';
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  openedAt: string | null;
}

export interface UserRepo {
  userId(): Promise<string | null>;
  hasPerm(tenantId: string, perm: string): Promise<boolean>;
  createLinkCode(targetKind: LinkTargetKind, targetId: string, codeSha256Hex: string): Promise<{ id: string; expiresAt: string }>;
  listChats(filter: { tenantId: string; classId?: string; studentId?: string }): Promise<ZaloChatRow[]>;
  unlinkChat(id: string): Promise<void>;
  listDeliveries(tenantId: string, weekStart: string): Promise<DeliveryRow[]>;
  retryDelivery(id: string): Promise<number>;
}

export interface Deps {
  admin: AdminRepo;
  /** Repository acting as the caller (their JWT, RLS applies). */
  asUser(authorization: string | null): UserRepo;
  /** Null when ZALO_BOT_TOKEN is not configured. */
  bot: ZaloBot | null;
  config: Config;
  now(): Date;
  randomBytes(n: number): Uint8Array;
  log: Log;
}
