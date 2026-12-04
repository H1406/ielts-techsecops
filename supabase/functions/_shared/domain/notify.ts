// Personal notifications other than BR-08 reminders: graded (FR-F04), teacher digest (FR-G04),
// review reminder (BR-10), failed report delivery (FR-H05). Pure rendering + channel choice.
// Texts never carry scores (FR-G02); the digest names students because it only goes to staff.
import type { AlertKind } from './alerts.ts';

export type NotificationKind = 'graded' | 'teacher_digest' | 'report_review' | 'report_failed' | 'task_edited' | 'custom';
export type NotifyChannel = 'web_push' | 'zalo' | 'email';

export interface RenderedNotification {
  title: string;
  body: string;
  /** Path inside the web app the notification opens (deep link, FR-D01 "1 tap"). */
  path: string;
  /** Collapses repeated notices of the same kind on the device. */
  tag: string;
}

/** Server-side strings. Vietnamese in R1; another locale is a new entry here. */
export const NOTIFY_TEXT = {
  vi: {
    gradedTitle: 'Bài của bạn đã được chấm',
    gradedOne: (title: string) => `Giáo viên đã chấm "${title}". Mở ứng dụng để xem nhận xét.`,
    gradedMany: (n: number) => `Giáo viên đã chấm ${n} bài của bạn. Mở ứng dụng để xem nhận xét.`,
    digestTitle: (n: number) => `${n} học viên cần chú ý`,
    alertKind: { consecutive_missed: '2 ngày liền chưa nộp', low_completion: 'hoàn thành dưới mức đến thứ Năm' } as Record<AlertKind, string>,
    digestMore: (n: number) => `… và ${n} học viên khác`,
    reviewTitle: 'Báo cáo tuần chờ duyệt',
    reviewBody: (n: number) => `Còn ${n} báo cáo chưa duyệt. Chỉ báo cáo đã duyệt được gửi lúc 19:00.`,
    failedTitle: 'Không gửi được báo cáo',
    failedBody: 'Một báo cáo tuần không gửi được qua Zalo sau 3 lần thử. Mở màn hình báo cáo để gửi lại.',
    editedTitle: 'Nhiệm vụ đã thay đổi',
    editedBody: 'Giáo viên vừa sửa một nhiệm vụ của bạn. Mở ứng dụng để xem.',
    editedOne: (title: string) => `Giáo viên vừa sửa nhiệm vụ "${title}". Mở để xem nội dung và hạn nộp mới.`,
    customTitle: 'Thông báo từ giáo viên',
    openApp: 'Mở ứng dụng',
  },
} as const;

const asNumber = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const asStrings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export function renderNotification(kind: NotificationKind, payload: Record<string, unknown>, locale: 'vi' = 'vi'): RenderedNotification {
  const t = NOTIFY_TEXT[locale];
  switch (kind) {
    case 'graded': {
      const titles = asStrings(payload.titles);
      const n = Math.max(asNumber(payload.count, titles.length), titles.length);
      return { title: t.gradedTitle, body: n === 1 && titles[0] ? t.gradedOne(titles[0]) : t.gradedMany(n), path: '/calendar', tag: 'graded' };
    }
    case 'teacher_digest': {
      const items = Array.isArray(payload.items) ? (payload.items as Record<string, unknown>[]) : [];
      const shown = items.slice(0, 8).map((i) => `• ${String(i.student ?? '')} (${String(i.class ?? '')}): ${t.alertKind[i.kind as AlertKind] ?? String(i.kind)}`);
      if (items.length > shown.length) shown.push(t.digestMore(items.length - shown.length));
      const students = new Set(items.map((i) => `${String(i.student)}|${String(i.class)}`)).size;
      return { title: t.digestTitle(students || asNumber(payload.count)), body: shown.join('\n'), path: '/teacher', tag: 'digest' };
    }
    case 'report_review':
      return { title: t.reviewTitle, body: t.reviewBody(asNumber(payload.count)), path: '/teacher/reports', tag: 'review' };
    case 'report_failed':
      return { title: t.failedTitle, body: t.failedBody, path: '/teacher/reports', tag: 'report_failed' };
    case 'task_edited': { // FR-C07
      const id = typeof payload.task_id === 'string' && /^[0-9a-f-]{36}$/i.test(payload.task_id) ? payload.task_id : null;
      const title = typeof payload.title === 'string' ? payload.title : null;
      return { title: t.editedTitle, body: title ? t.editedOne(title) : t.editedBody, path: id ? `/task/${id}` : '/', tag: `task_edited:${id ?? ''}` };
    }
    default:
      return { title: t.customTitle, body: typeof payload.text === 'string' ? payload.text : '', path: '/', tag: 'custom' };
  }
}

export interface ChannelAvailability { webPush: boolean; zalo: boolean; email: boolean }

/**
 * Order in which to try channels. Web push first (free, instant, NFR-C02); Zalo for students who linked the bot
 * (Q2); email last. Only channels that are both configured on the server and reachable for the recipient count.
 */
export function channelOrder(a: ChannelAvailability): NotifyChannel[] {
  const out: NotifyChannel[] = [];
  if (a.webPush) out.push('web_push');
  if (a.zalo) out.push('zalo');
  if (a.email) out.push('email');
  return out;
}

/** Plain-text message for Zalo / email: title, body, link. */
export function toPlainText(n: RenderedNotification, appBaseUrl: string, locale: 'vi' = 'vi'): string {
  return `${n.title}\n${n.body}\n${NOTIFY_TEXT[locale].openApp}: ${appBaseUrl}${n.path}`;
}

/** Escapes text for the email HTML body. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function toEmailHtml(n: RenderedNotification, appBaseUrl: string, locale: 'vi' = 'vi'): string {
  const lines = escapeHtml(n.body).replace(/\n/g, '<br>');
  const href = escapeHtml(`${appBaseUrl}${n.path}`);
  return `<p>${lines}</p><p><a href="${href}">${escapeHtml(NOTIFY_TEXT[locale].openApp)}</a></p>`;
}
