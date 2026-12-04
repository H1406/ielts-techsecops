// Zalo Bot channel rules (Q2 answered: reports go to parents through Zalo, in class groups and 1:1).
// Pure: no I/O. Used by the `api` Edge Function (webhook, dispatcher) and covered by zalo.test.ts.
//
// Privacy model (BR-06, FR-I03, Law 91/2025/QH15):
//   • A class GROUP only ever receives class-level, non-identifying messages: task reminders that name
//     tasks, and a "reports have been sent privately" notice. Never a student's name, figures or grades.
//   • A student's weekly report goes only to a PRIVATE chat linked to a consenting guardian (or the student).
//   • Anything that is not explicitly a private chat is treated as a group (fail closed).
import { LIMITS, type TenantSettings } from './config.ts';
import { renderReportVi, type ReportData } from './report.ts';
import { isQuietTime } from './reminders.ts';
import { addDays, zonedParts, zonedToInstant } from './time.ts';

// ---------------------------------------------------------------------------------------------
// Link codes: a teacher creates a one-time code for a guardian, a student or a class group; the
// parent sends it to the bot (or @mentions the bot with it inside the class group).
// ---------------------------------------------------------------------------------------------

/** Unambiguous alphabet (no 0/O, 1/I/L). 31 symbols × 10 chars ≈ 49.5 bits; single use, 72 h expiry. */
export const LINK_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const LINK_CODE_LENGTH = 10;
export const LINK_CODE_TTL_HOURS = 72;

export type LinkTargetKind = 'guardian' | 'student' | 'class_group';

/**
 * Build a code from random bytes with rejection sampling (no modulo bias). Returns null when the
 * bytes ran out before 10 symbols were drawn; callers pass ≥ 32 random bytes, which makes that
 * practically impossible, and retry otherwise.
 */
export function linkCodeFromBytes(bytes: Uint8Array): string | null {
  const n = LINK_CODE_ALPHABET.length;
  const limit = Math.floor(256 / n) * n; // 248
  let out = '';
  for (const b of bytes) {
    if (b >= limit) continue;
    out += LINK_CODE_ALPHABET[b % n];
    if (out.length === LINK_CODE_LENGTH) return `${out.slice(0, 5)}-${out.slice(5)}`;
  }
  return null;
}

/** Canonical form used for hashing: upper-case, separators removed. Null when it cannot be a code. */
export function normalizeLinkCode(raw: string): string | null {
  const s = raw.normalize('NFKC').toUpperCase().replace(/[\s\-_.]/g, '');
  if (s.length !== LINK_CODE_LENGTH) return null;
  for (const ch of s) if (!LINK_CODE_ALPHABET.includes(ch)) return null;
  return s;
}

// ---------------------------------------------------------------------------------------------
// Inbound updates (Zalo Bot API webhook) and bot commands.
// ---------------------------------------------------------------------------------------------

export type ChatKind = 'private' | 'group';

/** Only an explicit PRIVATE chat counts as 1:1; anything else (incl. missing) is a group. */
export function chatKind(chatType: unknown): ChatKind {
  return typeof chatType === 'string' && chatType.toUpperCase() === 'PRIVATE' ? 'private' : 'group';
}

export interface InboundMessage {
  eventName: string;
  messageId: string;
  chatId: string;
  chatKind: ChatKind;
  fromId: string;
  fromName: string | null;
  fromIsBot: boolean;
  text: string | null;
  date: number | null;
}

function str(v: unknown): string | null {
  if (typeof v === 'string' && v.length) return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/**
 * Parse a webhook body. Zalo sends `{ ok, result: { event_name, message } }`; `getUpdates` returns the
 * inner object, so both shapes are accepted. Returns null for anything that is not a usable message.
 */
export function parseZaloUpdate(body: unknown): InboundMessage | null {
  if (!body || typeof body !== 'object') return null;
  // deno-lint-ignore no-explicit-any
  const b = body as any;
  const inner = b.result && typeof b.result === 'object' && !Array.isArray(b.result) ? b.result : b;
  const m = inner?.message;
  if (!m || typeof m !== 'object') return null;
  const chatId = str(m.chat?.id);
  const fromId = str(m.from?.id);
  const messageId = str(m.message_id);
  if (!chatId || !fromId || !messageId) return null;
  return {
    eventName: str(inner.event_name) ?? 'unknown',
    messageId,
    chatId,
    chatKind: chatKind(m.chat?.chat_type),
    fromId,
    fromName: str(m.from?.display_name),
    fromIsBot: m.from?.is_bot === true,
    text: typeof m.text === 'string' ? m.text : null,
    date: typeof m.date === 'number' ? m.date : null,
  };
}

export type BotCommand =
  | { cmd: 'link'; code: string }
  | { cmd: 'consent' }
  | { cmd: 'stop' }
  | { cmd: 'help' }
  | { cmd: 'unknown' };

const COMMAND_ALIASES: Record<string, BotCommand['cmd']> = {
  link: 'link', lienket: 'link', 'liênkết': 'link', ma: 'link', 'mã': 'link',
  dongy: 'consent', 'đồngý': 'consent', consent: 'consent', agree: 'consent',
  stop: 'stop', huy: 'stop', 'hủy': 'stop', unlink: 'stop', dung: 'stop', 'dừng': 'stop',
  help: 'help', start: 'help', trogiup: 'help', 'trợgiúp': 'help', batdau: 'help',
};

const fold = (s: string) => s.normalize('NFC').toLowerCase().replace(/\s+/g, '');

function findCode(tokens: string[]): string | null {
  for (let i = 0; i < tokens.length; i++) {
    const one = normalizeLinkCode(tokens[i]);
    if (one) return one;
    if (i + 1 < tokens.length) {
      const two = normalizeLinkCode(tokens[i] + tokens[i + 1]);
      if (two) return two;
    }
  }
  return null;
}

/**
 * Parse a chat message into a command. Works with a leading @mention (groups: the bot only receives
 * messages that mention it or reply to it), with or without a slash, and with Vietnamese aliases.
 * A message that is just a valid code is treated as `/link <code>`.
 */
export function parseBotCommand(text: string | null): BotCommand {
  if (!text) return { cmd: 'unknown' };
  const tokens = text.trim().split(/\s+/u).filter(Boolean);
  const slash = tokens.findIndex((t) => t.startsWith('/'));
  if (slash >= 0) {
    const cmd = COMMAND_ALIASES[fold(tokens[slash].slice(1))];
    if (cmd === 'link') {
      const code = findCode(tokens.slice(slash + 1));
      return code ? { cmd: 'link', code } : { cmd: 'unknown' };
    }
    if (cmd) return { cmd } as BotCommand;
    return { cmd: 'unknown' };
  }
  const folded = fold(text);
  // "đồng ý" / "dong y" at the end of the message (consent is only asked in private chats).
  if (folded.endsWith('đồngý') || folded.endsWith('dongy')) return { cmd: 'consent' };
  const code = findCode(tokens);
  if (code) return { cmd: 'link', code };
  const last = tokens.length ? COMMAND_ALIASES[fold(tokens[tokens.length - 1])] : undefined;
  if (last && last !== 'link') return { cmd: last } as BotCommand;
  return { cmd: 'unknown' };
}

/** A code meant for a class group must be redeemed in a group and vice versa (never leak a report). */
export function linkAllowedInChat(target: LinkTargetKind, kind: ChatKind): boolean {
  return target === 'class_group' ? kind === 'group' : kind === 'private';
}

// ---------------------------------------------------------------------------------------------
// BR-09 recipients.
// ---------------------------------------------------------------------------------------------

export interface RecipientCheck {
  recipient: 'guardian' | 'student';
  studentBirthYear: number | null;
  adultOptIn: boolean;
  consentAt: string | null;
  linkRevoked: boolean;
  localYear: number;
}

/** Adult when (year − birth year) ≥ 18. Unknown birth year is treated as a minor (consent path). */
export function isAdult(birthYear: number | null, localYear: number): boolean {
  return birthYear !== null && localYear - birthYear >= 18;
}

/**
 * BR-09 / FR-B03: the student always gets their own copy; a guardian only with a consent record and,
 * for an adult student, only when the student opted in.
 */
export function reportRecipientAllowed(c: RecipientCheck): boolean {
  if (c.recipient === 'student') return true;
  if (!c.consentAt || c.linkRevoked) return false;
  return !isAdult(c.studentBirthYear, c.localYear) || c.adultOptIn;
}

// ---------------------------------------------------------------------------------------------
// Delivery: retries (FR-H05) and quiet hours (BR-08 22:00–07:00 applies to every proactive message).
// ---------------------------------------------------------------------------------------------

/** FR-H05: 3 retries within 2 h of the first attempt (10 + 30 + 80 = 120 min). */
export const RETRY_DELAYS_MIN = [10, 30, 80] as const;
export const MAX_ATTEMPTS = 1 + RETRY_DELAYS_MIN.length;

/** Earliest instant ≥ `at` outside quiet hours (tenant window ∪ hard BR-08 window). */
export function deferOutOfQuietHours(at: Date, s: TenantSettings): Date {
  const local = zonedParts(at, s.timezone);
  if (!isQuietTime(local.time, s)) return at;
  const ends = [s.quietHours.end, LIMITS.quietHours.end];
  const candidates: Date[] = [];
  for (const day of [0, 1]) {
    for (const end of ends) candidates.push(zonedToInstant(addDays(local.date, day), end, s.timezone));
  }
  candidates.sort((a, b) => a.getTime() - b.getTime());
  for (const c of candidates) {
    if (c.getTime() > at.getTime() && !isQuietTime(zonedParts(c, s.timezone).time, s)) return c;
  }
  /* c8 ignore next */
  return candidates[candidates.length - 1];
}

export type RetryPlan = { retry: true; at: Date } | { retry: false };

/** After a failed attempt number `attempts` (1-based), when to try again, if at all. */
export function planRetry(attempts: number, failedAt: Date, s: TenantSettings): RetryPlan {
  if (attempts >= MAX_ATTEMPTS) return { retry: false };
  const delay = RETRY_DELAYS_MIN[Math.max(0, attempts - 1)];
  return { retry: true, at: deferOutOfQuietHours(new Date(failedAt.getTime() + delay * 60_000), s) };
}

/** Zalo Bot API limit: 2000 characters per text message. Splits on line breaks where possible. */
export const ZALO_TEXT_LIMIT = 2000;
export function splitMessage(text: string, limit = ZALO_TEXT_LIMIT): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    let rest = line;
    while (rest.length > limit) {
      if (current) { chunks.push(current); current = ''; }
      chunks.push(rest.slice(0, limit));
      rest = rest.slice(limit);
    }
    const candidate = current ? `${current}\n${rest}` : rest;
    if (candidate.length > limit) { chunks.push(current); current = rest; } else current = candidate;
  }
  if (current || !chunks.length) chunks.push(current);
  return chunks;
}

// ---------------------------------------------------------------------------------------------
// Outbox kinds and message templates. Group kinds take only class-level inputs by type.
// ---------------------------------------------------------------------------------------------

export type OutboxKind = 'report_guardian' | 'report_student' | 'reminder_student' | 'reminder_group' | 'reports_ready_group';
export const GROUP_KINDS: ReadonlySet<OutboxKind> = new Set(['reminder_group', 'reports_ready_group']);

/** Guard used by the dispatcher: personal kinds never go to a group, group kinds never to a person. */
export function kindMatchesChat(kind: OutboxKind, chat: ChatKind): boolean {
  return GROUP_KINDS.has(kind) ? chat === 'group' : chat === 'private';
}

export const zaloDedupeKey = (kind: OutboxKind, ...parts: string[]) => `zalo:${kind}:${parts.join(':')}`;

export const CONSENT_TEXT_VERSION = 'zalo-v1';

/** Bot strings. Vietnamese in R1; another locale is a new entry here, no code change (NFR-L01 spirit). */
export const ZALO_TEXT = {
  vi: {
    help:
      'Xin chào! Đây là bot báo cáo học tập IELTS.\n' +
      '• Gửi mã liên kết giáo viên đưa cho bạn (ví dụ: /link ABCDE-FGHJK).\n' +
      '• Trong nhóm lớp: nhắc @bot kèm mã lớp.\n' +
      '• /dongy: đồng ý nhận báo cáo tuần.\n' +
      '• /stop: ngừng nhận tin qua Zalo.',
    invalidCode: 'Mã không hợp lệ hoặc đã hết hạn. Vui lòng xin giáo viên mã mới.',
    codeNeedsGroup: 'Mã này dành cho nhóm lớp. Hãy thêm bot vào nhóm Zalo của lớp rồi nhắc @bot kèm mã trong nhóm.',
    codeNeedsPrivate: 'Mã này là mã cá nhân. Vì lý do riêng tư, hãy nhắn riêng cho bot, không gửi trong nhóm.',
    groupsDisabled: 'Tính năng nhóm của bot hiện chưa được bật.',
    linkedGroup: (className: string) =>
      `Đã liên kết nhóm với lớp ${className}. Nhóm sẽ nhận lời nhắc nhiệm vụ và thông báo khi báo cáo tuần đã gửi riêng cho phụ huynh. Nhóm không bao giờ nhận điểm hay tên học viên.`,
    linkedStudent: (studentName: string) =>
      `Đã liên kết Zalo với học viên ${studentName}. Bạn sẽ nhận lời nhắc nhiệm vụ và báo cáo tuần của mình.`,
    linkedGuardian: (studentName: string) => `Đã liên kết với học viên ${studentName}.`,
    consentPrompt: (studentName: string) =>
      `Để nhận báo cáo tuần của ${studentName} qua Zalo, giáo viên cần sự đồng ý của bạn. ` +
      'Chúng tôi chỉ dùng tên hiển thị và mã Zalo của bạn để gửi báo cáo học tập hằng tuần; bạn có thể ngừng bất cứ lúc nào bằng /stop. ' +
      'Trả lời /dongy để đồng ý.',
    consentRecorded: 'Cảm ơn bạn. Đã ghi nhận sự đồng ý. Báo cáo sẽ được gửi vào tối Chủ nhật.',
    consentNothing: 'Không có liên kết nào đang chờ đồng ý.',
    stopped: 'Đã ngừng gửi tin qua Zalo cho cuộc trò chuyện này. Liên hệ giáo viên nếu muốn rút hẳn sự đồng ý hoặc liên kết lại.',
    notLinked: 'Cuộc trò chuyện này chưa được liên kết.',
    detailLink: 'Xem chi tiết',
    openApp: 'Mở ứng dụng',
    reportsReadyGroup: (className: string, weekStart: string) =>
      `Lớp ${className}: báo cáo tuần ${weekStart} đã được gửi riêng tới từng phụ huynh qua tin nhắn cá nhân. ` +
      'Phụ huynh chưa nhận được, vui lòng liên hệ giáo viên.',
    reminderGroupMorning: (className: string) => `Lớp ${className}: nhiệm vụ hôm nay`,
    reminderGroupEvening: (className: string) => `Lớp ${className}: nhắc nộp bài, hạn hôm nay`,
    reminderStudentMorning: 'Nhiệm vụ hôm nay của bạn',
    reminderStudentEvening: 'Bạn còn nhiệm vụ chưa nộp hôm nay',
    due: 'hạn',
  },
} as const;

export interface TaskLine { title: string; dueLocalTime: string }

function taskLines(tasks: readonly TaskLine[]): string {
  return tasks.map((t) => `• ${t.title} (${ZALO_TEXT.vi.due} ${t.dueLocalTime})`).join('\n');
}

/** Group reminder (BR-08 times). Inputs are class-level only: class name and task titles. */
export function renderGroupReminder(kind: 'morning' | 'evening', className: string, tasks: readonly TaskLine[], appUrl: string): string {
  const head = kind === 'morning' ? ZALO_TEXT.vi.reminderGroupMorning(className) : ZALO_TEXT.vi.reminderGroupEvening(className);
  return `${head}:\n${taskLines(tasks)}\n${ZALO_TEXT.vi.openApp}: ${appUrl}`;
}

/** FR-G02: names the task, links to it, never carries scores. */
export function renderStudentReminder(kind: 'morning' | 'evening', tasks: readonly TaskLine[], appUrl: string): string {
  const head = kind === 'morning' ? ZALO_TEXT.vi.reminderStudentMorning : ZALO_TEXT.vi.reminderStudentEvening;
  return `${head}:\n${taskLines(tasks)}\n${ZALO_TEXT.vi.openApp}: ${appUrl}`;
}

export function renderGroupReportsReady(className: string, weekStart: string): string {
  return ZALO_TEXT.vi.reportsReadyGroup(className, weekStart);
}

/** FR-H02/H03: the frozen report text; the detail link (fresh guardian token) is appended at send time. */
export function renderReportMessage(data: ReportData): string {
  return renderReportVi(data);
}

export function appendLink(body: string, label: string, url: string): string {
  return `${body}\n${label}: ${url}`;
}

/**
 * BR-10: which weekly reports go out at send time. `held` never; `review_first` only approved ones.
 * `sent` stays sendable so a retried job can enqueue recipients it missed (dedupe keys stop doubles).
 */
export function reportSendable(status: 'draft' | 'held' | 'approved' | 'sent', mode: TenantSettings['report']['mode']): boolean {
  if (status === 'held') return false;
  if (status === 'sent' || status === 'approved') return true;
  return mode === 'auto_send';
}
