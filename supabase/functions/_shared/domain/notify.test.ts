import { describe, expect, it } from 'vitest';
import { assertNoScores } from './reminders.ts';
import { channelOrder, escapeHtml, renderNotification, toEmailHtml, toPlainText } from './notify.ts';

describe('notifications rendering', () => {
  it('graded: names one task, counts several, never a score (FR-F04, FR-G02)', () => {
    const one = renderNotification('graded', { count: 1, titles: ['Essay 1'] });
    expect(one.body).toContain('Essay 1');
    expect(one.path).toBe('/calendar');
    const many = renderNotification('graded', { count: 3, titles: ['A', 'B'] });
    expect(many.body).toContain('3');
    expect(renderNotification('graded', {}).body).toContain('0');
    expect(() => assertNoScores({ count: 1, titles: ['x'] })).not.toThrow();
  });

  it('teacher digest lists students with alert kinds, truncates after 8', () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ student: `S${i}`, class: 'C', kind: i % 2 ? 'low_completion' : 'consecutive_missed' }));
    const n = renderNotification('teacher_digest', { count: 10, items });
    expect(n.title).toContain('10');
    expect(n.body.split('\n')).toHaveLength(9);
    expect(n.body).toContain('S0 (C): 2 ngày liền chưa nộp');
    expect(n.body).toContain('… và 2 học viên khác');
    const odd = renderNotification('teacher_digest', { count: 1, items: [{ student: 'A', class: 'B', kind: 'other' }] });
    expect(odd.body).toContain('other');
    expect(renderNotification('teacher_digest', { count: 2 }).title).toContain('2');
  });

  it('review, failed, edited and custom notices', () => {
    expect(renderNotification('report_review', { count: 4 }).body).toContain('4');
    expect(renderNotification('report_failed', {}).path).toBe('/teacher/reports');
    expect(renderNotification('task_edited', {}).path).toBe('/');
    const edited = renderNotification('task_edited', { task_id: '70000000-0000-0000-0000-0000000000d1', title: 'Essay (v2)' });
    expect(edited).toMatchObject({ path: '/task/70000000-0000-0000-0000-0000000000d1', tag: 'task_edited:70000000-0000-0000-0000-0000000000d1' });
    expect(edited.body).toContain('Essay (v2)');
    expect(renderNotification('task_edited', { task_id: '../../evil' }).path).toBe('/');
    expect(renderNotification('custom', { text: 'Hi' }).body).toBe('Hi');
    expect(renderNotification('custom', {}).body).toBe('');
  });

  it('channel order: push, Zalo, email; only what is available', () => {
    expect(channelOrder({ webPush: true, zalo: true, email: true })).toEqual(['web_push', 'zalo', 'email']);
    expect(channelOrder({ webPush: false, zalo: false, email: true })).toEqual(['email']);
    expect(channelOrder({ webPush: false, zalo: false, email: false })).toEqual([]);
  });

  it('plain text and escaped HTML', () => {
    const n = renderNotification('graded', { count: 1, titles: ['<b>&"x\'</b>'] });
    expect(toPlainText(n, 'https://app.test')).toContain('https://app.test/calendar');
    const html = toEmailHtml(n, 'https://app.test');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;b&gt;&amp;&quot;x&#39;&lt;/b&gt;');
    expect(escapeHtml('a\nb')).toBe('a\nb');
  });
});
