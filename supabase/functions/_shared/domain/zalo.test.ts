import { describe, expect, it } from 'vitest';
import { DEFAULT_TENANT_SETTINGS as S, resolveSettings } from './config.ts';
import { zonedToInstant } from './time.ts';
import {
  appendLink, chatKind, deferOutOfQuietHours, isAdult, kindMatchesChat, LINK_CODE_ALPHABET, linkAllowedInChat, linkCodeFromBytes,
  MAX_ATTEMPTS, normalizeLinkCode, parseBotCommand, parseZaloUpdate, planRetry, renderGroupReminder, renderGroupReportsReady,
  renderReportMessage, renderStudentReminder, reportRecipientAllowed, reportSendable, splitMessage, zaloDedupeKey, ZALO_TEXT,
} from './zalo.ts';
import type { ReportData } from './report.ts';

const at = (date: string, time: string) => zonedToInstant(date, time, 'Asia/Ho_Chi_Minh');

describe('link codes', () => {
  it('builds 10-symbol codes from the unambiguous alphabet, without modulo bias', () => {
    const code = linkCodeFromBytes(Uint8Array.from({ length: 32 }, (_, i) => i * 7))!;
    expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    for (const ch of code.replace('-', '')) expect(LINK_CODE_ALPHABET).toContain(ch);
    // bytes ≥ 248 are rejected, so all-255 input yields no code
    expect(linkCodeFromBytes(new Uint8Array(32).fill(255))).toBeNull();
    expect(linkCodeFromBytes(new Uint8Array(5))).toBeNull();
  });

  it('normalises case, spaces and dashes; rejects ambiguous or wrong-length input', () => {
    expect(normalizeLinkCode(' abcde-fghjk ')).toBe('ABCDEFGHJK');
    expect(normalizeLinkCode('ABCDE FGHJK')).toBe('ABCDEFGHJK');
    expect(normalizeLinkCode('ABCDE-FGHJO')).toBeNull(); // O is not in the alphabet
    expect(normalizeLinkCode('ABCDE-FGHJ1')).toBeNull();
    expect(normalizeLinkCode('ABCD')).toBeNull();
  });
});

describe('bot commands', () => {
  it('parses /link with a code, the bare code, a split code and Vietnamese aliases', () => {
    expect(parseBotCommand('/link ABCDE-FGHJK')).toEqual({ cmd: 'link', code: 'ABCDEFGHJK' });
    expect(parseBotCommand('/lienket abcde fghjk')).toEqual({ cmd: 'link', code: 'ABCDEFGHJK' });
    expect(parseBotCommand('ABCDE-FGHJK')).toEqual({ cmd: 'link', code: 'ABCDEFGHJK' });
    expect(parseBotCommand('/link')).toEqual({ cmd: 'unknown' });
  });

  it('handles a group @mention (the bot only receives messages that mention it)', () => {
    expect(parseBotCommand('@IELTS Bot /link ABCDE-FGHJK')).toEqual({ cmd: 'link', code: 'ABCDEFGHJK' });
    expect(parseBotCommand('@IELTS Bot ABCDE-FGHJK')).toEqual({ cmd: 'link', code: 'ABCDEFGHJK' });
    expect(parseBotCommand('@Bot help')).toEqual({ cmd: 'help' });
  });

  it('parses consent, stop and help', () => {
    expect(parseBotCommand('/dongy')).toEqual({ cmd: 'consent' });
    expect(parseBotCommand('Đồng ý')).toEqual({ cmd: 'consent' });
    expect(parseBotCommand('dong y')).toEqual({ cmd: 'consent' });
    expect(parseBotCommand('/stop')).toEqual({ cmd: 'stop' });
    expect(parseBotCommand('/hủy')).toEqual({ cmd: 'stop' });
    expect(parseBotCommand('/start')).toEqual({ cmd: 'help' });
    expect(parseBotCommand('/whatever')).toEqual({ cmd: 'unknown' });
    expect(parseBotCommand('xin chào')).toEqual({ cmd: 'unknown' });
    expect(parseBotCommand(null)).toEqual({ cmd: 'unknown' });
  });
});

describe('chat kinds and inbound updates', () => {
  it('fails closed: only an explicit PRIVATE chat is 1:1', () => {
    expect(chatKind('PRIVATE')).toBe('private');
    expect(chatKind('private')).toBe('private');
    expect(chatKind('GROUP')).toBe('group');
    expect(chatKind(undefined)).toBe('group');
  });

  it('personal codes only in private chats, class codes only in groups', () => {
    expect(linkAllowedInChat('guardian', 'private')).toBe(true);
    expect(linkAllowedInChat('guardian', 'group')).toBe(false);
    expect(linkAllowedInChat('student', 'group')).toBe(false);
    expect(linkAllowedInChat('class_group', 'group')).toBe(true);
    expect(linkAllowedInChat('class_group', 'private')).toBe(false);
  });

  it('parses the webhook envelope and the bare getUpdates shape', () => {
    const message = { message_id: 42, date: 1, text: 'hi', from: { id: 7, display_name: 'A', is_bot: false }, chat: { id: 7, chat_type: 'PRIVATE' } };
    expect(parseZaloUpdate({ ok: true, result: { event_name: 'message.text.received', message } })).toEqual({
      eventName: 'message.text.received', messageId: '42', chatId: '7', chatKind: 'private', fromId: '7', fromName: 'A', fromIsBot: false, text: 'hi', date: 1,
    });
    expect(parseZaloUpdate({ event_name: 'x', message: { ...message, text: undefined } })?.text).toBeNull();
    expect(parseZaloUpdate({ result: { message: { message_id: '1', from: { id: 'u' }, chat: { id: 'g' } } } })).toMatchObject({ eventName: 'unknown', chatKind: 'group', fromName: null });
    expect(parseZaloUpdate(null)).toBeNull();
    expect(parseZaloUpdate({ result: {} })).toBeNull();
    expect(parseZaloUpdate({ message: { message_id: 1, chat: { id: 1 } } })).toBeNull();
  });
});

describe('BR-09 recipients', () => {
  const base = { studentBirthYear: 2010, adultOptIn: false, consentAt: '2026-12-01T00:00:00Z', linkRevoked: false, localYear: 2026 };
  it('student always gets the own copy', () => {
    expect(reportRecipientAllowed({ ...base, recipient: 'student', consentAt: null })).toBe(true);
  });
  it('guardian of a minor needs a consent record and an active link', () => {
    expect(reportRecipientAllowed({ ...base, recipient: 'guardian' })).toBe(true);
    expect(reportRecipientAllowed({ ...base, recipient: 'guardian', consentAt: null })).toBe(false);
    expect(reportRecipientAllowed({ ...base, recipient: 'guardian', linkRevoked: true })).toBe(false);
  });
  it('guardian of an adult only when the student opted in (default off)', () => {
    expect(isAdult(2008, 2026)).toBe(true);
    expect(isAdult(2009, 2026)).toBe(false);
    expect(isAdult(null, 2026)).toBe(false);
    expect(reportRecipientAllowed({ ...base, recipient: 'guardian', studentBirthYear: 1998 })).toBe(false);
    expect(reportRecipientAllowed({ ...base, recipient: 'guardian', studentBirthYear: 1998, adultOptIn: true })).toBe(true);
  });
  it('BR-10 sendable statuses per mode', () => {
    expect(reportSendable('draft', 'auto_send')).toBe(true);
    expect(reportSendable('draft', 'review_first')).toBe(false);
    expect(reportSendable('approved', 'review_first')).toBe(true);
    expect(reportSendable('held', 'auto_send')).toBe(false);
    expect(reportSendable('sent', 'review_first')).toBe(true);
  });
});

describe('quiet hours and retries', () => {
  it('leaves daytime instants alone', () => {
    const t = at('2026-12-13', '19:00');
    expect(deferOutOfQuietHours(t, S)).toEqual(t);
    expect(deferOutOfQuietHours(at('2026-12-13', '21:59'), S)).toEqual(at('2026-12-13', '21:59'));
  });
  it('moves 22:00–06:59 to 07:00 local (next day when after 22:00)', () => {
    expect(deferOutOfQuietHours(at('2026-12-13', '22:00'), S)).toEqual(at('2026-12-14', '07:00'));
    expect(deferOutOfQuietHours(at('2026-12-13', '23:30'), S)).toEqual(at('2026-12-14', '07:00'));
    expect(deferOutOfQuietHours(at('2026-12-14', '06:59'), S)).toEqual(at('2026-12-14', '07:00'));
  });
  it('uses the later end when a tenant widens its window', () => {
    const wide = resolveSettings({ quietHours: { start: '21:00', end: '08:00' } });
    expect(deferOutOfQuietHours(at('2026-12-13', '21:30'), wide)).toEqual(at('2026-12-14', '08:00'));
    expect(deferOutOfQuietHours(at('2026-12-14', '07:30'), wide)).toEqual(at('2026-12-14', '08:00'));
  });
  it('FR-H05: 3 retries within 2 h, then give up', () => {
    const t0 = at('2026-12-13', '19:00');
    const r1 = planRetry(1, t0, S);
    expect(r1).toEqual({ retry: true, at: new Date(t0.getTime() + 10 * 60_000) });
    const r2 = planRetry(2, new Date(t0.getTime() + 10 * 60_000), S);
    expect(r2).toEqual({ retry: true, at: new Date(t0.getTime() + 40 * 60_000) });
    const r3 = planRetry(3, new Date(t0.getTime() + 40 * 60_000), S);
    expect(r3).toEqual({ retry: true, at: new Date(t0.getTime() + 120 * 60_000) });
    expect(planRetry(MAX_ATTEMPTS, t0, S)).toEqual({ retry: false });
  });
  it('a retry that would land in quiet hours waits until morning', () => {
    expect(planRetry(3, at('2026-12-13', '21:00'), S)).toEqual({ retry: true, at: at('2026-12-14', '07:00') });
  });
});

describe('messages', () => {
  it('splits on lines under the 2000-char limit and hard-splits long lines', () => {
    expect(splitMessage('a\nb', 3)).toEqual(['a\nb']);
    expect(splitMessage('aa\nbb', 3)).toEqual(['aa', 'bb']);
    expect(splitMessage('abcdefg', 3)).toEqual(['abc', 'def', 'g']);
    expect(splitMessage('', 3)).toEqual(['']);
    const long = Array.from({ length: 50 }, (_, i) => `line ${i} ${'x'.repeat(60)}`).join('\n');
    const parts = splitMessage(long);
    expect(parts.length).toBe(2);
    expect(parts.every((p) => p.length <= 2000)).toBe(true);
    expect(parts.join('\n')).toBe(long);
  });

  it('group messages carry only class-level content (BR-06): no student names, no figures', () => {
    const reminder = renderGroupReminder('morning', 'IELTS 6.5', [{ title: 'Writing Task 2', dueLocalTime: '23:59' }], 'https://app');
    expect(reminder).toContain('IELTS 6.5');
    expect(reminder).toContain('Writing Task 2 (hạn 23:59)');
    expect(renderGroupReminder('evening', 'L', [], 'u')).toContain(ZALO_TEXT.vi.reminderGroupEvening('L'));
    const ready = renderGroupReportsReady('IELTS 6.5', '2026-12-07');
    expect(ready).not.toMatch(/%/);
    expect(ready).toContain('gửi riêng');
  });

  it('FR-G02: student reminders name the task and link, never scores', () => {
    const r = renderStudentReminder('evening', [{ title: 'Speaking Part 2', dueLocalTime: '23:59' }], 'https://app');
    expect(r).toContain(ZALO_TEXT.vi.reminderStudentEvening);
    expect(r).toContain('https://app');
    expect(renderStudentReminder('morning', [], 'u')).toContain(ZALO_TEXT.vi.reminderStudentMorning);
  });

  it('report message is the frozen template text plus a link', () => {
    const data: ReportData = {
      studentName: 'Minh', weekStart: '2026-12-07', completionPct: 80, onTimePct: 60, completed: 4, assignable: 5,
      bySkill: {}, trend: [], gradedThisWeek: [], gradedSinceLastReport: [], missedTitles: [],
    };
    const body = renderReportMessage(data);
    expect(body).toContain('Minh');
    expect(appendLink(body, 'Xem', 'https://x/r#t')).toMatch(/\nXem: https:\/\/x\/r#t$/);
  });

  it('kinds never cross between people and groups', () => {
    expect(kindMatchesChat('report_guardian', 'private')).toBe(true);
    expect(kindMatchesChat('report_guardian', 'group')).toBe(false);
    expect(kindMatchesChat('reminder_group', 'group')).toBe(true);
    expect(kindMatchesChat('reports_ready_group', 'private')).toBe(false);
    expect(zaloDedupeKey('reminder_student', 's1', '2026-12-07', 'morning')).toBe('zalo:reminder_student:s1:2026-12-07:morning');
  });
});
