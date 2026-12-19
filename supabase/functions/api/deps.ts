// Ports used by the routed API. Real implementations: repo/supabase.ts + zalo/client.ts.
// In-memory implementations (tests and the local Swagger demo): dev/memory.ts.
import type { PaDataset } from '../_shared/domain/personalization.ts';
import type { AnswerReveal, Answers, Question } from '../_shared/domain/quiz.ts';
import type { EvidenceType, Skill, SubmissionStatus } from '../_shared/domain/submission.ts';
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
  /** Web push (FR-G01): public half of the VAPID key pair, served to the web app. Null = push off. */
  vapidPublicKey: string | null;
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

export interface AlertCandidateRow {
  studentId: string; classId: string; taskDate: string; dueAt: string;
  status: 'not_started' | 'in_progress' | 'submitted' | 'late' | 'self_marked' | 'graded' | 'excused' | 'missed';
}

export interface PushSubscriptionRow { endpoint: string; keys: { p256dh: string; auth: string } }

export interface NotificationItem {
  id: string;
  tenantId: string;
  recipientUser: string | null;
  studentId: string | null;
  kind: 'graded' | 'teacher_digest' | 'report_review' | 'report_failed' | 'task_edited' | 'custom';
  payload: Record<string, unknown>;
  attempts: number;
  settings: unknown;
  email: string | null;
  push: PushSubscriptionRow[];
  /** Zalo chat id of the student's own private, linked chat (never a group). */
  zaloChat: string | null;
}

export type NotificationOutcome =
  | { outcome: 'sent'; channel: 'web_push' | 'zalo' | 'email' }
  | { outcome: 'retry'; error: string; nextAt: Date }
  | { outcome: 'deferred'; nextAt: Date }
  | { outcome: 'failed'; error: string };

export interface ReportRow { id: string; tenantId: string; studentId: string; weekStart: string; status: ReportCandidate['reportStatus'] }
export interface StudentRow { id: string; tenantId: string; userId: string | null }

// ----------------------------------------------------------------------------- web homework (FR-HW)

/** Image stored in the task-media bucket (`<tenant_id>/<file>`) or an external link. */
export type PromptMedia = { type: 'image'; path: string } | { type: 'link'; url: string };

export interface HomeworkTask {
  id: string;
  tenantId: string;
  classId: string;
  className: string;
  weekStart: string;
  taskDate: string;
  dueAt: string;
  cutoffAt: string;
  skill: Skill;
  evidenceType: EvidenceType;
  title: string;
  prompt: string;
  promptMedia: PromptMedia[];
  estMinutes: number;
  minWords: number | null;
  maxAttempts: number | null;
  answerReveal: AnswerReveal;
  releasedAt: string | null;
}

export interface QuizAttempt { id: string; createdAt: string; answers: Answers; score: number; maxScore: number }

/** Staff view of one homework task, answer keys included (never returned to a student). */
export interface StaffHomework { task: HomeworkTask; questions: Question[] }

export interface HomeworkResultRow {
  studentId: string;
  studentName: string;
  status: SubmissionStatus;
  evidenceAt: string | null;
  attempts: QuizAttempt[];
  /** Latest final text/photo version, for W tasks: counts only, the files stay in Storage. */
  wordCount: number | null;
  fileCount: number;
}

/** Everything needed to show or score a quiz for one student (from hw_student_context). */
export interface StudentQuizContext {
  tenantId: string;
  studentId: string;
  submissionId: string;
  status: SubmissionStatus;
  task: Omit<HomeworkTask, 'tenantId' | 'classId' | 'className' | 'promptMedia' | 'minWords' | 'releasedAt'>;
  questions: Question[];
  attempts: QuizAttempt[];
}

export type RecordAttemptResult =
  | { ok: true; status: SubmissionStatus; attemptNo: number; submittedAt: string }
  | { ok: false; reason: 'not_available' | 'closed' | 'attempts_exhausted' | 'no_questions' };

export interface HomeworkInput {
  classIds: string[];
  taskDate: string;
  dueTime: string;
  skill: Skill;
  evidenceType: EvidenceType;
  title: string;
  prompt: string;
  promptMedia: PromptMedia[];
  estMinutes: number;
  minWords: number | null;
  minAudioSeconds: number | null;
  maxAttempts: number | null;
  answerReveal: AnswerReveal;
  releaseNow: boolean;
  theme: string | null;
  questions: Question[];
}

export type HomeworkPatch = Partial<Pick<HomeworkInput,
  'title' | 'prompt' | 'promptMedia' | 'estMinutes' | 'dueTime' | 'minWords' | 'maxAttempts' | 'answerReveal' | 'questions'>>;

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

  // BR-11 alerts, FR-G04 digest, BR-10 review reminder
  alertCandidates(tenantId: string, weekStart: string, localDate: string): Promise<AlertCandidateRow[]>;
  recordAlert(input: { tenantId: string; studentId: string; classId: string; kind: 'consecutive_missed' | 'low_completion'; weekStart: string; detail: Record<string, unknown> }): Promise<boolean>;
  teacherDigest(tenantId: string, localDate: string): Promise<number>;
  reviewReminder(tenantId: string, weekStart: string, localDate: string): Promise<number>;

  // notification dispatch (FR-F04, FR-G01, FR-G04, FR-H05)
  claimNotifications(limit: number): Promise<NotificationItem[]>;
  notificationResult(id: string, result: NotificationOutcome): Promise<void>;
  pushSubscriptionGone(endpoint: string): Promise<void>;

  // single report (FR-H04 "send one")
  getReport(reportId: string): Promise<ReportRow | null>;
  approveReport(reportId: string, reviewerId: string): Promise<void>;

  // FR-K02 deletion
  getStudent(studentId: string): Promise<StudentRow | null>;
  listStudentFiles(tenantId: string, studentId: string): Promise<string[]>;
  removeFiles(paths: string[]): Promise<number>;
  deleteStudentData(studentId: string, actorId: string, filesDeleted: number): Promise<string | null>;
  /** Removes the login when it no longer belongs to any tenant. Returns true when removed. */
  deleteUserIfOrphan(userId: string): Promise<boolean>;

  // web homework (FR-HW): called only after the route has authorised the caller
  homeworkForStaff(taskId: string): Promise<StaffHomework | null>;
  homeworkResults(taskId: string): Promise<HomeworkResultRow[]>;
  rescoreAttempts(updates: { attemptId: string; score: number; maxScore: number }[]): Promise<number>;
  studentQuiz(taskId: string, userId: string): Promise<StudentQuizContext | null>;
  markQuizStarted(taskId: string, userId: string): Promise<void>;
  recordAttempt(input: { taskId: string; userId: string; answers: Answers; score: number; maxScore: number }): Promise<RecordAttemptResult>;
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
  /** Class-aware permission (TA scope), app.can_class. */
  canClass(classId: string, perm: string): Promise<boolean>;
  /** hw_create_homework: one task per class; permission checked per class in SQL. */
  createHomework(input: HomeworkInput): Promise<{ classId: string; taskId: string; released: boolean }[]>;
  /** hw_update_homework: needs challenge.write on the task's class. */
  updateHomework(taskId: string, patch: HomeworkPatch): Promise<void>;
  /** pa_dataset: one class's figures for the personalization impact analysis; needs report.review on the class. */
  personalizationDataset(classId: string): Promise<PaDataset>;
}

// ----------------------------------------------------------------------------- DA agent model (OpenAI-compatible)

export interface LlmToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
  /** Thinking-mode models return their reasoning; it is passed back unchanged within one answer. */
  reasoning_content?: string | null;
}
export interface LlmToolDef { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }
export interface LlmUsage { promptTokens: number; completionTokens: number }

/** Chat-completions client (DeepSeek by default). Null in Deps when no API key is configured. */
export interface LlmClient {
  readonly model: string;
  chat(input: { messages: LlmMessage[]; tools?: LlmToolDef[]; temperature?: number; maxTokens?: number }): Promise<{ message: LlmMessage; usage: LlmUsage | null }>;
}

// ----------------------------------------------------------------------------- notification channels

export type PushResult = { ok: true } | { ok: false; gone: boolean; error: string };
export interface PushSender {
  send(subscription: PushSubscriptionRow, payload: { title: string; body: string; url: string; tag: string }): Promise<PushResult>;
}
export interface EmailSender {
  send(input: { to: string; subject: string; text: string; html: string }): Promise<void>;
}

export interface Deps {
  admin: AdminRepo;
  /** Null when VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not configured. */
  push: PushSender | null;
  /** Null when RESEND_API_KEY / EMAIL_FROM are not configured. */
  email: EmailSender | null;
  /** Repository acting as the caller (their JWT, RLS applies). */
  asUser(authorization: string | null): UserRepo;
  /** Null when ZALO_BOT_TOKEN is not configured. */
  bot: ZaloBot | null;
  /** DA agent model; null when DEEPSEEK_API_KEY is not configured (the analysis itself still works). */
  llm?: LlmClient | null;
  config: Config;
  now(): Date;
  randomBytes(n: number): Uint8Array;
  log: Log;
}
