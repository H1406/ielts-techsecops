// BR-11 alerts + FR-G04 digest, BR-10 review reminder, notification dispatch (FR-F04/G01), send one report
// now (FR-H04) and student deletion (FR-K02), through the real app with in-memory ports.
import { beforeEach, describe, expect, it } from 'vitest';
import { zonedToInstant } from '../_shared/domain/time.ts';
import { createApp } from './app.ts';
import { DEMO, memoryDeps, seedDemo, type MemoryDeps } from './dev/memory.ts';

const ICT = 'Asia/Ho_Chi_Minh';
const WEEK = '2026-12-07';
const OWNER = { authorization: 'Bearer demo-owner' };
const TA = { authorization: 'Bearer demo-assistant' };
const TICK = { 'x-scheduler-secret': 'scheduler-secret' };

let clock: Date;
let d: MemoryDeps;
let app: ReturnType<typeof createApp>;
let seq = 0;

const setLocal = (date: string, time: string) => { clock = zonedToInstant(date, time, ICT); };

async function call(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json', ...opts.headers }, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, json: text && (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : null };
}
const tick = () => call('POST', '/api/scheduler/tick', { headers: TICK });
const say = (text: string, chat: string, type = 'PRIVATE', from = { id: chat, name: 'X' }) => call('POST', '/api/zalo/webhook', {
  headers: { 'X-Bot-Api-Secret-Token': 'zalo-webhook-secret' },
  body: { ok: true, result: { event_name: 'message.text.received', message: { message_id: `m${++seq}`, date: 1, text, from: { ...from, display_name: from.name, is_bot: false }, chat: { id: chat, chat_type: type } } } },
});

function task(studentId: string, date: string, status: string) {
  d.store.alertRows.push({ tenantId: DEMO.tenant, weekStart: WEEK, studentId, classId: DEMO.class, taskDate: date, dueAt: zonedToInstant(date, '23:59', ICT).toISOString(), status: status as never });
}

function addReport(studentId: string, status: 'draft' | 'held' | 'approved' | 'sent' = 'draft') {
  const id = d.store.id('report');
  d.store.reports.push({ id, tenantId: DEMO.tenant, studentId, weekStart: WEEK, status, teacherNote: null,
    data: { studentName: 'Nguyễn Minh', weekStart: WEEK, completionPct: 80, onTimePct: 60, completed: 4, assignable: 5, bySkill: {}, trend: [], gradedThisWeek: [], gradedSinceLastReport: [], missedTitles: [] } });
  return id;
}

beforeEach(async () => {
  setLocal('2026-12-09', '00:00');
  d = memoryDeps({ now: () => clock, quiet: true });
  await seedDemo(d);
  app = createApp(d);
});

describe('BR-11 alerts and the 07:00 digest (FR-G04)', () => {
  it('00:05 detects 2 consecutive missed days once; 07:00 sends one digest per staff member, without figures', async () => {
    task(DEMO.studentMinh, '2026-12-07', 'not_started');
    task(DEMO.studentMinh, '2026-12-08', 'in_progress');
    task(DEMO.studentHoa, '2026-12-07', 'submitted');
    task(DEMO.studentHoa, '2026-12-08', 'not_started');
    d.store.emails.set('user-owner', 'owner@example.test');
    d.store.pushSubs.set('user-ta', [{ endpoint: 'https://push.example.test/ta', keys: { p256dh: 'k', auth: 'a' } }]);

    setLocal('2026-12-09', '00:05');
    const r = await tick();
    expect(r.json.ran.find((j: { job: string }) => j.job === 'detect_alerts').out).toEqual({ evaluated: 4, created: 1, existing: 0 });
    expect(d.store.alerts).toMatchObject([{ studentId: DEMO.studentMinh, kind: 'consecutive_missed', detail: { days: ['2026-12-07', '2026-12-08'] } }]);

    // Next night: same alert again is capped (BR-11: 1 per kind per student per week)
    task(DEMO.studentMinh, '2026-12-09', 'not_started');
    setLocal('2026-12-10', '00:05');
    expect((await tick()).json.ran.find((j: { job: string }) => j.job === 'detect_alerts').out).toMatchObject({ created: 0, existing: 1 });

    setLocal('2026-12-10', '07:00');
    const morning = await tick();
    expect(morning.json.ran.find((j: { job: string }) => j.job === 'teacher_digest').out).toEqual({ digests: 2 });
    expect(morning.json.notifications).toMatchObject({ claimed: 2, sent: 2 });
    expect(d.fakeEmail.sent).toHaveLength(1);
    expect(d.fakeEmail.sent[0]).toMatchObject({ to: 'owner@example.test', subject: '1 học viên cần chú ý' });
    expect(d.fakeEmail.sent[0].text).toContain('Nguyễn Minh');
    expect(d.fakeEmail.sent[0].text).toContain('https://app.example.test/teacher');
    expect(d.fakePush.sent).toEqual([expect.objectContaining({ endpoint: 'https://push.example.test/ta', url: 'https://app.example.test/teacher' })]);
    expect(d.fakeEmail.sent[0].text).not.toMatch(/\d+%/);

    // digested alerts are not repeated: Friday's digest only carries the new Thursday low-completion alert
    setLocal('2026-12-11', '07:00');
    d.fakeEmail.sent = [];
    expect((await tick()).json.ran.find((j: { job: string }) => j.job === 'teacher_digest').out).toEqual({ digests: 2 });
    expect(d.fakeEmail.sent[0].text).toContain('hoàn thành dưới mức');
    expect(d.fakeEmail.sent[0].text).not.toContain('2 ngày liền');
    setLocal('2026-12-12', '07:00');
    expect((await tick()).json.ran.find((j: { job: string }) => j.job === 'teacher_digest').out).toEqual({ digests: 0 });
  });

  it('after Thursday 23:59, completion below 50% raises low_completion', async () => {
    for (const [date, st] of [['2026-12-07', 'submitted'], ['2026-12-08', 'not_started'], ['2026-12-09', 'submitted'], ['2026-12-10', 'not_started'], ['2026-12-10', 'missed']] as const) {
      task(DEMO.studentMinh, date, st);
    }
    setLocal('2026-12-11', '00:05');
    await tick();
    // 2 of 5 done by Thursday = 40%; the missed days (Tue, Thu) are not consecutive task days
    expect(d.store.alerts.map((a) => a.kind)).toEqual(['low_completion']);
    expect(d.store.alerts[0].detail).toEqual({ completed: 2, assignable: 5 });
  });
});

describe('BR-10 review reminder (review_first)', () => {
  it('Sunday 18:00 reminds reviewers only while drafts remain; not in auto_send mode', async () => {
    addReport(DEMO.studentMinh, 'draft');
    d.store.emails.set('user-owner', 'owner@example.test');
    setLocal('2026-12-13', '18:00');
    let r = await tick();
    expect(r.json.ran.map((j: { job: string }) => j.job)).not.toContain('review_reminder');

    d = memoryDeps({ now: () => clock, quiet: true });
    await seedDemo(d);
    app = createApp(d);
    d.store.tenants[0].settings = { report: { mode: 'review_first' } };
    addReport(DEMO.studentMinh, 'draft');
    d.store.emails.set('user-owner', 'owner@example.test');
    r = await tick();
    expect(r.json.ran.find((j: { job: string }) => j.job === 'review_reminder').out).toEqual({ reminded: 1 });
    expect(d.fakeEmail.sent[0].text).toContain('Còn 1 báo cáo chưa duyệt');
  });
});

describe('notification dispatcher (FR-F04, FR-G01)', () => {
  const graded = () => d.store.enqueue({ tenantId: DEMO.tenant, recipientUser: null, studentId: DEMO.studentMinh, kind: 'graded', payload: { count: 1, titles: ['Essay 1'] }, dedupeKey: `graded:${++seq}` });

  it('push first, then Zalo (student private chat), then email; removes gone push endpoints', async () => {
    setLocal('2026-12-09', '10:00');
    d.store.studentUsers.set(DEMO.studentMinh, 'user-minh');
    d.store.pushSubs.set('user-minh', [{ endpoint: 'https://push.example.test/old', keys: { p256dh: 'k', auth: 'a' } }]);
    d.fakePush.gone.add('https://push.example.test/old');
    d.store.emails.set('user-minh', 'minh@example.test');
    await say('/link STUDY-22222', 'zalo-minh');
    d.fakeBot.sent = [];
    graded();
    const r = await tick();
    expect(r.json.notifications).toMatchObject({ sent: 1 });
    expect(d.store.pushSubs.get('user-minh')).toEqual([]); // 410 → removed
    expect(d.fakeBot.sent).toHaveLength(1);
    expect(d.fakeBot.sent[0]).toMatchObject({ chatId: 'zalo-minh' });
    expect(d.fakeBot.sent[0].text).toContain('Essay 1');
    expect(d.fakeEmail.sent).toHaveLength(0);
    expect(d.store.queue[0]).toMatchObject({ status: 'sent', channel: 'zalo' });
  });

  it('quiet hours defer without an attempt; failures retry 3× then fail; no channel → failed', async () => {
    d.store.studentUsers.set(DEMO.studentMinh, 'user-minh');
    d.store.emails.set('user-minh', 'minh@example.test');
    setLocal('2026-12-09', '22:30');
    graded();
    expect((await tick()).json.notifications).toMatchObject({ deferred: 1 });
    expect(d.store.queue[0]).toMatchObject({ attempts: 0, status: 'pending' });
    expect(d.store.queue[0].scheduledFor.toISOString()).toBe(zonedToInstant('2026-12-10', '07:00', ICT).toISOString());

    d.fakeEmail.fail = true;
    setLocal('2026-12-10', '07:00');
    for (const t of ['07:00', '07:10', '07:40', '09:00']) {
      setLocal('2026-12-10', t);
      await tick();
    }
    expect(d.store.queue[0]).toMatchObject({ status: 'failed', attempts: 4 });
    expect(d.store.queue[0].lastError).toContain('email:email 500');

    d.store.emails.clear();
    graded();
    await tick();
    expect(d.store.queue[1]).toMatchObject({ status: 'failed', lastError: 'no_channel' });
  });

  it('refuses a payload with a score (FR-G02) and skips unconfigured channels', async () => {
    setLocal('2026-12-09', '10:00');
    d.store.enqueue({ tenantId: DEMO.tenant, recipientUser: 'user-owner', studentId: null, kind: 'custom', payload: { text: 'x', band: 7 }, dedupeKey: 'bad' });
    await tick();
    expect(d.store.queue[0]).toMatchObject({ status: 'failed', lastError: 'payload_contains_score' });

    d = memoryDeps({ now: () => clock, quiet: true, push: false, email: false, bot: false });
    await seedDemo(d);
    app = createApp(d);
    d.store.emails.set('user-owner', 'o@example.test');
    d.store.enqueue({ tenantId: DEMO.tenant, recipientUser: 'user-owner', studentId: null, kind: 'report_failed', payload: {}, dedupeKey: 'f' });
    await tick();
    expect(d.store.queue[0]).toMatchObject({ status: 'failed', lastError: 'no_channel' });
  });

  it('task edit notice opens the edited task in one tap (FR-C07, FR-D01)', async () => {
    setLocal('2026-12-09', '10:00');
    d.store.studentUsers.set(DEMO.studentMinh, 'user-minh');
    d.store.pushSubs.set('user-minh', [{ endpoint: 'https://push.example.test/minh', keys: { p256dh: 'k', auth: 'a' } }]);
    const taskId = '70000000-0000-4000-8000-000000000001';
    d.store.enqueue({ tenantId: DEMO.tenant, recipientUser: 'user-minh', studentId: DEMO.studentMinh, kind: 'task_edited', payload: { task_id: taskId, title: 'Essay 2' }, dedupeKey: 'te' });
    await tick();
    expect(d.fakePush.sent).toEqual([expect.objectContaining({ url: `https://app.example.test/task/${taskId}`, title: 'Nhiệm vụ đã thay đổi' })]);
    expect(d.fakePush.sent[0].body).toContain('Essay 2');
  });

  it('serves the VAPID public key (null when push is off)', async () => {
    expect((await call('GET', '/api/push/public-key')).json).toEqual({ publicKey: 'BDemoVapidPublicKey' });
    d.config.vapidPublicKey = null;
    expect((await call('GET', '/api/push/public-key')).json).toEqual({ publicKey: null });
  });
});

describe('send one report now (FR-H04)', () => {
  it('approves, enqueues, marks sent and dispatches at once; only that report', async () => {
    await say('/link GUARD-22222', 'zalo-parent'); // link codes live 72 h from seeding
    await say('/dongy', 'zalo-parent');
    setLocal('2026-12-13', '14:00');
    const id = addReport(DEMO.studentMinh, 'draft');
    const other = addReport(DEMO.studentHoa, 'approved');
    d.fakeBot.sent = [];
    const r = await call('POST', `/api/reports/${id}/send`, { headers: OWNER });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ reportId: id, enqueued: 1, markedSent: 1, dispatched: 1 });
    expect(d.store.reports.find((x) => x.id === id)!.status).toBe('sent');
    expect(d.store.reports.find((x) => x.id === other)!.status).toBe('approved');
    expect(d.fakeBot.sent.map((m) => m.chatId)).toEqual(['zalo-parent']);
    expect((await call('POST', `/api/reports/${id}/send`, { headers: OWNER })).status).toBe(409);
  });

  it('permissions: 401 anonymous, 404 unknown, 403 without report.send', async () => {
    const id = addReport(DEMO.studentMinh);
    expect((await call('POST', `/api/reports/${id}/send`)).status).toBe(401);
    expect((await call('POST', `/api/reports/00000000-0000-4000-8000-999999999999/send`, { headers: OWNER })).status).toBe(404);
    // TA lacks report.review → looks like "not found" (no cross-tenant probing)
    expect((await call('POST', `/api/reports/${id}/send`, { headers: TA })).status).toBe(404);
    d.store.users.set('reviewer', { userId: 'user-rev', perms: { [DEMO.tenant]: ['report.review'] } });
    expect((await call('POST', `/api/reports/${id}/send`, { headers: { authorization: 'Bearer reviewer' } })).status).toBe(403);
  });
});

describe('delete a student (FR-K02)', () => {
  it('removes files first, then data, then the orphan login; reports backup expiry', async () => {
    setLocal('2026-12-09', '10:00');
    d.store.studentUsers.set(DEMO.studentMinh, 'user-minh');
    d.store.memberships.push({ userId: 'user-minh', tenantId: DEMO.tenant, role: 'student' });
    d.store.files.add(`${DEMO.tenant}/${DEMO.studentMinh}/sub1/a.jpg`).add(`${DEMO.tenant}/${DEMO.studentMinh}/sub2/b.webm`).add(`${DEMO.tenant}/${DEMO.studentHoa}/sub3/c.jpg`);
    addReport(DEMO.studentMinh, 'sent');
    const r = await call('DELETE', `/api/students/${DEMO.studentMinh}`, { headers: OWNER });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ filesDeleted: 2, loginRemoved: true, backupsExpireAt: new Date(clock.getTime() + 30 * 86_400_000).toISOString() });
    expect([...d.store.files]).toEqual([`${DEMO.tenant}/${DEMO.studentHoa}/sub3/c.jpg`]);
    expect(d.store.students.map((s) => s.id)).toEqual([DEMO.studentHoa]);
    expect(d.store.reports).toEqual([]);
    expect(d.store.deletedUsers).toEqual(['user-minh']);
    expect(d.logs.some((l) => JSON.stringify(l).includes('Nguyễn Minh'))).toBe(false);
    expect((await call('DELETE', `/api/students/${DEMO.studentMinh}`, { headers: OWNER })).status).toBe(404);
  });

  it('keeps a login that still belongs to another tenant', async () => {
    d.store.studentUsers.set(DEMO.studentHoa, 'user-hoa');
    d.store.memberships.push({ userId: 'user-hoa', tenantId: 'other-tenant', role: 'student' });
    const r = await call('DELETE', `/api/students/${DEMO.studentHoa}`, { headers: OWNER });
    expect(r.json.loginRemoved).toBe(false);
  });

  it('needs data.delete (TA → 403) and does nothing when files cannot be removed', async () => {
    expect((await call('DELETE', `/api/students/${DEMO.studentMinh}`, { headers: TA })).status).toBe(403);
    expect((await call('DELETE', `/api/students/${DEMO.studentMinh}`)).status).toBe(401);
    d.store.files.add(`${DEMO.tenant}/${DEMO.studentMinh}/s/a.jpg`);
    d.admin.removeFiles = async () => 0;
    const r = await call('DELETE', `/api/students/${DEMO.studentMinh}`, { headers: OWNER });
    expect(r.status).toBe(502);
    expect(d.store.students.some((s) => s.id === DEMO.studentMinh)).toBe(true);
  });
});
