// Route-level tests: the real Hono app with in-memory repositories and a fake Zalo bot.
import { beforeEach, describe, expect, it } from 'vitest';
import { zonedToInstant } from '../_shared/domain/time.ts';
import { createApp } from './app.ts';
import { DEMO, memoryDeps, seedDemo, type MemoryDeps } from './dev/memory.ts';

const ICT = 'Asia/Ho_Chi_Minh';
const WEEK = '2026-12-07';
const SECRET = { 'X-Bot-Api-Secret-Token': 'zalo-webhook-secret' };
const OWNER = { authorization: 'Bearer demo-owner' };
const TA = { authorization: 'Bearer demo-assistant' };

let clock: Date;
let d: MemoryDeps;
let app: ReturnType<typeof createApp>;
let msgSeq = 0;

function setLocal(date: string, time: string) { clock = zonedToInstant(date, time, ICT); }

async function call(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  const json = (res.headers.get('content-type') ?? '').includes('json') && text ? JSON.parse(text) : null;
  return { status: res.status, json, text };
}

function update(text: string, chat: { id: string; type?: string }, from = { id: 'zalo-parent', name: 'Bố Minh' }) {
  return {
    ok: true,
    result: {
      event_name: 'message.text.received',
      message: { message_id: `m-${++msgSeq}`, date: 1, text, from: { id: from.id, display_name: from.name, is_bot: false }, chat: { id: chat.id, chat_type: chat.type ?? 'PRIVATE' } },
    },
  };
}

const say = (text: string, chat: { id: string; type?: string } = { id: 'zalo-parent' }, from?: { id: string; name: string }) =>
  call('POST', '/api/zalo/webhook', { body: update(text, chat, from), headers: SECRET });

async function linkParentWithConsent() {
  await say('/link GUARD-22222');
  await say('/dongy');
}

function addReport(studentId: string, status: 'draft' | 'held' | 'approved' | 'sent' = 'draft') {
  const id = d.store.id('report');
  d.store.reports.push({
    id, tenantId: DEMO.tenant, studentId, weekStart: WEEK, status, teacherNote: 'Tiến bộ tốt',
    data: { studentName: 'Nguyễn Minh', weekStart: WEEK, completionPct: 80, onTimePct: 60, completed: 4, assignable: 5, bySkill: {}, trend: [], gradedThisWeek: [], gradedSinceLastReport: [], missedTitles: [] },
  });
  return id;
}

beforeEach(async () => {
  setLocal('2026-12-13', '12:00');
  d = memoryDeps({ now: () => clock, quiet: true });
  await seedDemo(d);
  app = createApp(d);
});

describe('system routes and OpenAPI', () => {
  it('health reports configuration', async () => {
    const r = await call('GET', '/api/health');
    expect(r.status).toBe(200);
    expect(r.json.zalo).toEqual({ botConfigured: true, webhookSecretConfigured: true, groupsEnabled: true });
  });

  it('publishes an OpenAPI 3 document with every route and security scheme, and Swagger UI', async () => {
    const r = await call('GET', '/api/openapi.json');
    expect(r.json.openapi).toBe('3.0.3');
    expect(Object.keys(r.json.paths)).toEqual(expect.arrayContaining([
      '/api/health', '/api/guardian/report', '/api/invites/accept', '/api/scheduler/tick', '/api/zalo/webhook',
      '/api/zalo/link-codes', '/api/zalo/chats', '/api/zalo/chats/{id}', '/api/zalo/deliveries', '/api/zalo/deliveries/{id}/retry',
      '/api/ops/zalo/bot', '/api/ops/zalo/webhook', '/api/ops/zalo/dispatch', '/api/ops/zalo/test-message',
    ]));
    expect(Object.keys(r.json.components.securitySchemes)).toEqual(['bearerAuth', 'schedulerSecret', 'opsSecret', 'zaloWebhookSecret']);
    expect(r.json.servers[0].url).toBe('http://localhost');
    const docs = await call('GET', '/api/docs');
    expect(docs.text).toContain('swagger-ui');
    expect(docs.text).toContain('./openapi.json');
  });

  it('uses the configured public URL as the OpenAPI server', async () => {
    d.config.publicApiUrl = 'https://ref.supabase.co/functions/v1';
    expect((await call('GET', '/api/openapi.json')).json.servers[0].url).toBe('https://ref.supabase.co/functions/v1');
  });

  it('unknown routes and invalid bodies get JSON errors', async () => {
    expect((await call('GET', '/api/nope')).json.error.code).toBe('not_found');
    const r = await call('POST', '/api/guardian/report', { body: {} });
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe('invalid_request');
  });
});

describe('Zalo webhook', () => {
  it('rejects a missing or wrong secret, and is disabled without one', async () => {
    expect((await call('POST', '/api/zalo/webhook', { body: update('hi', { id: 'x' }) })).status).toBe(401);
    expect((await call('POST', '/api/zalo/webhook', { body: update('hi', { id: 'x' }), headers: { 'X-Bot-Api-Secret-Token': 'nope' } })).status).toBe(401);
    d.config.zaloWebhookSecret = null;
    expect((await say('hi')).status).toBe(503);
  });

  it('links a guardian in a private chat, asks for consent and records it (FR-B03)', async () => {
    const r = await say('/link GUARD-22222');
    expect(r.json.outcome).toBe('linked');
    expect(d.fakeBot.sent.at(-1)!.text).toContain('Trả lời /dongy');
    expect(d.store.guardianLinks[0].consentAt).toBeNull();

    expect((await say('Đồng ý')).json.outcome).toBe('consent_recorded');
    expect(d.store.guardianLinks[0].consentRecord).toMatchObject({ via: 'zalo_bot', zalo_user_id: 'zalo-parent', text_version: 'zalo-v1' });
    expect((await say('/dongy')).json.outcome).toBe('consent_none');
  });

  it('codes are single use', async () => {
    await say('/link GUARD-22222');
    expect((await say('/link GUARD-22222', { id: 'other-phone' })).json.outcome).toBe('link_rejected');
    expect(d.fakeBot.sent.at(-1)!.text).toBe('Mã không hợp lệ hoặc đã hết hạn. Vui lòng xin giáo viên mã mới.');
  });

  it('expired codes are rejected', async () => {
    clock = new Date(clock.getTime() + 73 * 3_600_000);
    expect((await say('/link GUARD-22222')).json.outcome).toBe('link_rejected');
  });

  it('privacy: a personal code is refused in a group and not consumed; a class code is refused in private', async () => {
    const group = { id: 'group-1', type: 'GROUP' };
    expect((await say('@IELTS Bot /link GUARD-22222', group)).json.outcome).toBe('link_rejected');
    expect(d.fakeBot.sent.at(-1)!.text).toContain('nhắn riêng');
    expect((await say('/link GRPAA-22222')).json.outcome).toBe('link_rejected');
    expect(d.fakeBot.sent.at(-1)!.text).toContain('nhóm');
    // still usable in the right place
    expect((await say('/link GUARD-22222')).json.outcome).toBe('linked');
    expect((await say('@IELTS Bot /link GRPAA-22222', group)).json.outcome).toBe('linked');
    expect(d.store.activeChats().map((c) => [c.targetKind, c.chatKind])).toEqual([['guardian', 'private'], ['class_group', 'group']]);
  });

  it('a chat with no explicit chat_type is treated as a group (fail closed)', async () => {
    const body = update('/link GUARD-22222', { id: 'mystery' });
    delete (body.result.message.chat as { chat_type?: string }).chat_type;
    expect((await call('POST', '/api/zalo/webhook', { body, headers: SECRET })).json.outcome).toBe('link_rejected');
  });

  it('ignores duplicate deliveries and bot messages', async () => {
    const body = update('/link STUDY-22222', { id: 'zalo-student' });
    expect((await call('POST', '/api/zalo/webhook', { body, headers: SECRET })).json.outcome).toBe('linked');
    expect((await call('POST', '/api/zalo/webhook', { body, headers: SECRET })).json.outcome).toBe('duplicate');
    const fromBot = update('hi', { id: 'x' });
    (fromBot.result.message.from as { is_bot: boolean }).is_bot = true;
    expect((await call('POST', '/api/zalo/webhook', { body: fromBot, headers: SECRET })).json.outcome).toBe('ignored_bot');
    expect((await call('POST', '/api/zalo/webhook', { body: { ok: true, result: { event_name: 'x' } }, headers: SECRET })).json.outcome).toBe('ignored');
  });

  it('/stop unlinks and cancels pending messages; help in private, silence in groups', async () => {
    await linkParentWithConsent();
    addReport(DEMO.studentMinh);
    setLocal('2026-12-13', '23:00'); // quiet hours: stays pending
    const { sendWeeklyReports } = await import('./services/weekly.ts');
    await sendWeeklyReports(d, DEMO.tenant, (await import('../_shared/domain/config.ts')).DEFAULT_TENANT_SETTINGS, WEEK);
    expect((await say('/stop')).json.outcome).toBe('stopped');
    expect(d.store.activeChats()).toHaveLength(0);
    expect(d.store.outbox.every((o) => o.status === 'cancelled')).toBe(true);
    expect(d.fakeBot.sent.at(-1)!.text).toContain('Đã ngừng');
    await say('/stop');
    expect(d.fakeBot.sent.at(-1)!.text).toContain('chưa được liên kết');

    const before = d.fakeBot.sent.length;
    expect((await say('random', { id: 'g', type: 'GROUP' })).json.outcome).toBe('help');
    expect(d.fakeBot.sent.length).toBe(before);
    await say('random');
    expect(d.fakeBot.sent.at(-1)!.text).toContain('/link');
  });

  it('consent is only taken in a private chat', async () => {
    expect((await say('@Bot /dongy', { id: 'g', type: 'GROUP' })).json.outcome).toBe('consent_none');
  });

  it('groups can be switched off', async () => {
    d.config.zaloGroupsEnabled = false;
    expect((await say('@Bot /link GRPAA-22222', { id: 'g', type: 'GROUP' })).json.outcome).toBe('groups_disabled');
    expect(d.store.activeChats()).toHaveLength(0);
  });

  it('a failing reply does not fail the webhook', async () => {
    d.fakeBot.failNext = 1;
    expect((await say('/link STUDY-22222', { id: 'zalo-student' })).json.outcome).toBe('linked');
  });
});

describe('teacher linking routes', () => {
  it('requires sign-in', async () => {
    expect((await call('POST', '/api/zalo/link-codes', { body: { targetKind: 'student', targetId: DEMO.studentMinh } })).status).toBe(401);
  });

  it('owner creates a code that a parent can redeem; a new code revokes the old one', async () => {
    const r = await call('POST', '/api/zalo/link-codes', { body: { targetKind: 'guardian', targetId: DEMO.guardianLinkMinh }, headers: OWNER });
    expect(r.status).toBe(201);
    expect(r.json.code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    expect(r.json.instructions).toContain(r.json.code);
    expect((await say('/link GUARD-22222')).json.outcome).toBe('link_rejected'); // seeded code was revoked
    expect((await say(`/link ${r.json.code}`)).json.outcome).toBe('linked');

    const g = await call('POST', '/api/zalo/link-codes', { body: { targetKind: 'class_group', targetId: DEMO.class }, headers: OWNER });
    expect(g.json.instructions).toContain('@<tên bot>');
  });

  it('assistant cannot link guardians (no guardian.write) → 403', async () => {
    const r = await call('POST', '/api/zalo/link-codes', { body: { targetKind: 'guardian', targetId: DEMO.guardianLinkMinh }, headers: TA });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('forbidden');
  });

  it('chat list follows permissions: assistants never see guardian chats', async () => {
    await linkParentWithConsent();
    await say('@Bot /link GRPAA-22222', { id: 'g', type: 'GROUP' });
    const owner = await call('GET', `/api/zalo/chats?tenantId=${DEMO.tenant}`, { headers: OWNER });
    expect(owner.json.chats.map((c: { targetKind: string }) => c.targetKind).sort()).toEqual(['class_group', 'guardian']);
    const ta = await call('GET', `/api/zalo/chats?tenantId=${DEMO.tenant}`, { headers: TA });
    expect(ta.json.chats.map((c: { targetKind: string }) => c.targetKind)).toEqual(['class_group']);
    const byClass = await call('GET', `/api/zalo/chats?tenantId=${DEMO.tenant}&classId=${DEMO.class}`, { headers: OWNER });
    expect(byClass.json.chats).toHaveLength(1);
  });

  it('owner can unlink; assistant cannot unlink a guardian chat', async () => {
    await linkParentWithConsent();
    const chatId = d.store.activeChats()[0].id;
    expect((await call('DELETE', `/api/zalo/chats/${chatId}`, { headers: TA })).status).toBe(403);
    expect((await call('DELETE', `/api/zalo/chats/${chatId}`, { headers: OWNER })).status).toBe(204);
    expect(d.store.activeChats()).toHaveLength(0);
  });
});

describe('weekly reports over Zalo (BR-09, BR-10, FR-H05)', () => {
  const tick = () => call('POST', '/api/scheduler/tick', { headers: { 'x-scheduler-secret': 'scheduler-secret' } });

  it('scheduler needs its secret', async () => {
    expect((await call('POST', '/api/scheduler/tick')).status).toBe(401);
    d.config.schedulerSecret = null;
    expect((await tick()).status).toBe(503);
  });

  it('Sunday 19:00: guardian gets the report with a working detail link, group gets a name-free notice, exactly once', async () => {
    await linkParentWithConsent();
    await say('@Bot /link GRPAA-22222', { id: 'class-group', type: 'GROUP' }, { id: 'teacher', name: 'Cô Lan' });
    await say('/link STUDY-22222', { id: 'zalo-student' }, { id: 'zalo-student', name: 'Minh' });
    const reportId = addReport(DEMO.studentMinh);
    d.fakeBot.sent = [];

    setLocal('2026-12-13', '19:00');
    const r = await tick();
    expect(r.status).toBe(200);
    expect(r.json.ran.find((j: { job: string }) => j.job === 'send_reports').out).toMatchObject({ enqueued: 2, groups: 1, markedSent: 1 });
    expect(r.json.dispatch).toMatchObject({ sent: 3, failed: 0 });
    expect(d.store.reports[0].status).toBe('sent');

    const toParent = d.fakeBot.sent.find((m) => m.chatId === 'zalo-parent')!;
    expect(toParent.text).toContain('Nguyễn Minh');
    expect(toParent.text).toContain('Tiến bộ tốt');
    const token = /\/r#([A-Za-z0-9_-]+)$/.exec(toParent.text)![1];

    const toStudent = d.fakeBot.sent.find((m) => m.chatId === 'zalo-student')!;
    expect(toStudent.text).toContain('Mở ứng dụng: https://app.example.test');

    const toGroup = d.fakeBot.sent.find((m) => m.chatId === 'class-group')!;
    expect(toGroup.text).not.toContain('Minh');
    expect(toGroup.text).not.toMatch(/\d+%/);

    // the guardian opens the link → report served, delivery marked opened
    const opened = await call('POST', '/api/guardian/report', { body: { token } });
    expect(opened.status).toBe(200);
    expect(opened.json.teacherNote).toBe('Tiến bộ tốt');
    const deliveries = await call('GET', `/api/zalo/deliveries?tenantId=${DEMO.tenant}&weekStart=${WEEK}`, { headers: OWNER });
    expect(deliveries.json.summary).toMatchObject({ total: 2, sent: 2, opened: 1, failed: 0, sentRate: 100, openedRate: 50 });
    expect(deliveries.json.deliveries.find((x: { reportId: string; guardianLinkId: string | null }) => x.reportId === reportId && x.guardianLinkId).status).toBe('opened');

    // NFR-R02: another tick (or a retried job) never sends again
    const again = await tick();
    expect(again.json.ran).toEqual([]);
    expect(again.json.dispatch.claimed).toBe(0);
    expect(d.fakeBot.sent).toHaveLength(3);
  });

  it('no consent → no report to the guardian (FR-B03); student copy still goes', async () => {
    await say('/link GUARD-22222'); // linked but never consented
    await say('/link STUDY-22222', { id: 'zalo-student' }, { id: 'zalo-student', name: 'Minh' });
    addReport(DEMO.studentMinh);
    d.fakeBot.sent = [];
    setLocal('2026-12-13', '19:00');
    const r = await tick();
    expect(r.json.ran.find((j: { job: string }) => j.job === 'send_reports').out).toMatchObject({ enqueued: 1, skipped: 1 });
    expect(d.fakeBot.sent.map((m) => m.chatId)).toEqual(['zalo-student']);
  });

  it('review_first sends only approved reports; held reports never go', async () => {
    d.store.tenants[0].settings = { report: { mode: 'review_first' } };
    await linkParentWithConsent();
    addReport(DEMO.studentMinh, 'draft');
    setLocal('2026-12-13', '19:00');
    const r = await tick();
    expect(r.json.ran.find((j: { job: string }) => j.job === 'send_reports').out).toMatchObject({ enqueued: 0, markedSent: 0 });
    expect(d.store.reports[0].status).toBe('draft');
  });

  it('retries 3 times within 2 hours, then marks failed and tells the teacher; teacher can retry', async () => {
    await linkParentWithConsent();
    addReport(DEMO.studentMinh);
    d.fakeBot.failNext = 10;
    setLocal('2026-12-13', '19:00');
    await tick();
    const o = d.store.outbox[0];
    expect(o).toMatchObject({ status: 'pending', attempts: 1 });
    for (const minutes of [10, 40, 120]) {
      clock = new Date(zonedToInstant('2026-12-13', '19:00', ICT).getTime() + minutes * 60_000);
      await call('POST', '/api/ops/zalo/dispatch', { headers: { 'x-ops-secret': 'ops-secret' } });
    }
    expect(o).toMatchObject({ status: 'failed', attempts: 4 });
    expect(d.store.deliveries[0].status).toBe('failed');
    expect(d.store.notifications.some((n) => n.kind === 'report_failed')).toBe(true);

    const list = await call('GET', `/api/zalo/deliveries?tenantId=${DEMO.tenant}&weekStart=${WEEK}`, { headers: OWNER });
    expect(list.json.summary).toMatchObject({ failed: 1, sentRate: 0 });
    expect((await call('GET', `/api/zalo/deliveries?tenantId=${DEMO.tenant}&weekStart=${WEEK}`, { headers: TA })).status).toBe(403);

    d.fakeBot.failNext = 0;
    const deliveryId = d.store.deliveries[0].id;
    expect((await call('POST', `/api/zalo/deliveries/${deliveryId}/retry`, { headers: TA })).status).toBe(403);
    expect((await call('POST', `/api/zalo/deliveries/${deliveryId}/retry`, { headers: OWNER })).json).toEqual({ requeued: 1 });
    expect((await call('POST', `/api/zalo/deliveries/${deliveryId}/retry`, { headers: OWNER })).status).toBe(409);
    await call('POST', '/api/ops/zalo/dispatch', { headers: { 'x-ops-secret': 'ops-secret' } });
    expect(d.store.deliveries[0].status).toBe('sent');
  });

  it('quiet hours: nothing leaves between 22:00 and 07:00; deferred messages go at 07:00', async () => {
    await linkParentWithConsent();
    addReport(DEMO.studentMinh);
    d.fakeBot.sent = [];
    setLocal('2026-12-13', '22:30'); // e.g. the scheduler was down at 19:00
    const r = await tick();
    expect(r.json.dispatch).toMatchObject({ deferred: 1, sent: 0 });
    expect(d.store.outbox[0].attempts).toBe(0);
    setLocal('2026-12-14', '06:55');
    expect((await call('POST', '/api/ops/zalo/dispatch', { headers: { 'x-ops-secret': 'ops-secret' } })).json.claimed).toBe(0);
    setLocal('2026-12-14', '07:00');
    expect((await call('POST', '/api/ops/zalo/dispatch', { headers: { 'x-ops-secret': 'ops-secret' } })).json.sent).toBe(1);
  });

  it('a revoked guardian link stops the send', async () => {
    await linkParentWithConsent();
    addReport(DEMO.studentMinh);
    setLocal('2026-12-13', '18:00');
    const { sendWeeklyReports } = await import('./services/weekly.ts');
    await sendWeeklyReports(d, DEMO.tenant, (await import('../_shared/domain/config.ts')).DEFAULT_TENANT_SETTINGS, WEEK);
    d.store.guardianLinks[0].revoked = true;
    await call('POST', '/api/ops/zalo/dispatch', { headers: { 'x-ops-secret': 'ops-secret' } });
    expect(d.store.outbox[0]).toMatchObject({ status: 'failed', lastError: 'guardian_link_revoked' });
  });

  it('without a bot token, sends are retried (and eventually reported), never lost', async () => {
    const noBot = memoryDeps({ now: () => clock, quiet: true, bot: false });
    await seedDemo(noBot);
    noBot.store.chats.push({ id: noBot.store.id('chat'), tenantId: DEMO.tenant, chatId: 'c', chatKind: 'group', displayName: null, zaloUserId: null, targetKind: 'class_group', targetId: DEMO.class, linkedAt: clock, unlinkedAt: null, lastInboundAt: null });
    await noBot.admin.enqueueMessage({ tenantId: DEMO.tenant, zaloChatId: noBot.store.chats[0].id, kind: 'reminder_group', body: 'x', dedupeKey: 'k' });
    const { dispatchOutbox } = await import('./services/dispatcher.ts');
    expect(await dispatchOutbox(noBot)).toMatchObject({ retry: 1 });
    expect(noBot.store.outbox[0].lastError).toBe('zalo_bot_not_configured');
  });

  it('defence in depth: a personal message queued for a group is never sent', async () => {
    d.store.chats.push({ id: d.store.id('chat'), tenantId: DEMO.tenant, chatId: 'grp', chatKind: 'group', displayName: null, zaloUserId: null, targetKind: 'class_group', targetId: DEMO.class, linkedAt: clock, unlinkedAt: null, lastInboundAt: null });
    await d.admin.enqueueReport({ tenantId: DEMO.tenant, reportId: addReport(DEMO.studentMinh), guardianLinkId: null, zaloChatId: d.store.chats[0].id, kind: 'report_student', body: 'secret', linkKind: 'app', dedupeKey: 'x' });
    await call('POST', '/api/ops/zalo/dispatch', { headers: { 'x-ops-secret': 'ops-secret' } });
    expect(d.store.outbox[0]).toMatchObject({ status: 'failed', lastError: 'kind_chat_mismatch' });
    expect(d.fakeBot.sent).toHaveLength(0);
  });
});

describe('reminders over Zalo (BR-08, FR-G01/G02)', () => {
  const tick = () => call('POST', '/api/scheduler/tick', { headers: { 'x-scheduler-secret': 'scheduler-secret' } });
  const MON = '2026-12-07';

  beforeEach(async () => {
    await say('/link STUDY-22222', { id: 'zalo-student' }, { id: 'zalo-student', name: 'Minh' });
    await say('@Bot /link GRPAA-22222', { id: 'class-group', type: 'GROUP' }, { id: 'teacher', name: 'Cô Lan' });
    d.store.tasks.push(
      { tenantId: DEMO.tenant, classId: DEMO.class, localDate: MON, title: 'Writing Task 2', dueAt: zonedToInstant(MON, '23:59', ICT).toISOString(), openStudentIds: [DEMO.studentMinh] },
      { tenantId: DEMO.tenant, classId: DEMO.class, localDate: MON, title: 'Vocabulary 20 words', dueAt: zonedToInstant(MON, '23:59', ICT).toISOString(), openStudentIds: [] },
    );
    d.fakeBot.sent = [];
  });

  it('07:00 morning reminder to the student and the class group, once', async () => {
    setLocal(MON, '07:00');
    const r = await tick();
    expect(r.json.ran.find((j: { job: string }) => j.job === 'remind_morning').out).toMatchObject({ students: 1, groups: 1 });
    expect(d.fakeBot.sent).toHaveLength(2);
    const student = d.fakeBot.sent.find((m) => m.chatId === 'zalo-student')!.text;
    expect(student).toContain('Writing Task 2 (hạn 23:59)');
    expect(student).toContain('Vocabulary 20 words');
    const group = d.fakeBot.sent.find((m) => m.chatId === 'class-group')!.text;
    expect(group).toContain('IELTS 6.5 Tối 2-4-6');
    expect(group).not.toContain('Minh');
    await tick();
    expect(d.fakeBot.sent).toHaveLength(2);
  });

  const morningDone = () => d.store.jobRuns.set(`remind_morning|${DEMO.tenant}:${MON}`, 'succeeded');

  it('20:00 evening reminder lists only unsubmitted tasks', async () => {
    morningDone();
    setLocal(MON, '20:00');
    await tick();
    const student = d.fakeBot.sent.find((m) => m.chatId === 'zalo-student')!.text;
    expect(student).toContain('Writing Task 2');
    expect(student).not.toContain('Vocabulary');
  });

  it('evening group reminder is skipped when everyone submitted; student opt-out respected', async () => {
    d.store.tasks.forEach((t) => (t.openStudentIds = []));
    morningDone();
    setLocal(MON, '20:00');
    let r = await tick();
    expect(r.json.ran.find((j: { job: string }) => j.job === 'remind_evening').out).toMatchObject({ students: 0, groups: 0, skipped: { all_submitted: 2 } });

    d.store.tasks[0].openStudentIds = [DEMO.studentMinh];
    d.store.students[0].reminderPrefs = { evening: false };
    d.store.jobRuns.delete(`remind_evening|${DEMO.tenant}:${MON}`);
    r = await tick();
    expect(r.json.ran.find((j: { job: string }) => j.job === 'remind_evening').out).toMatchObject({ students: 0, groups: 1, skipped: { opted_out: 1 } });
  });

  it('a morning job that runs late (after 20:00) is skipped as stale', async () => {
    setLocal(MON, '20:30');
    const r = await tick();
    expect(r.json.ran.find((j: { job: string }) => j.job === 'remind_morning').out.skipped).toEqual({ stale: 1 });
    expect(d.fakeBot.sent.filter((m) => m.chatId === 'zalo-student')).toHaveLength(1); // evening only
  });

  it('BR-08 cap counts reminders from every channel', async () => {
    d.store.notifications.push(
      { tenantId: DEMO.tenant, studentId: DEMO.studentMinh, kind: 'reminder_morning', localDate: MON, dedupeKey: 'push-1' },
      { tenantId: DEMO.tenant, studentId: DEMO.studentMinh, kind: 'reminder_evening', localDate: MON, dedupeKey: 'push-2' },
    );
    morningDone();
    setLocal(MON, '20:00');
    const r = await tick();
    expect(r.json.ran.find((j: { job: string }) => j.job === 'remind_evening').out.skipped).toMatchObject({ daily_cap: 1 });
  });

  it('no group reminders when groups are disabled', async () => {
    d.config.zaloGroupsEnabled = false;
    setLocal(MON, '07:00');
    const r = await tick();
    expect(r.json.ran.find((j: { job: string }) => j.job === 'remind_morning').out).toMatchObject({ students: 1, groups: 0 });
  });
});

describe('ops routes', () => {
  const OPS = { 'x-ops-secret': 'ops-secret' };

  it('needs the ops secret', async () => {
    expect((await call('GET', '/api/ops/zalo/bot')).status).toBe(401);
  });

  it('shows bot status and sets the webhook to <PUBLIC_API_URL>/api/zalo/webhook with the secret', async () => {
    expect((await call('POST', '/api/ops/zalo/webhook', { headers: OPS, body: {} })).status).toBe(422);
    d.config.publicApiUrl = 'https://ref.supabase.co/functions/v1/';
    const r = await call('POST', '/api/ops/zalo/webhook', { headers: OPS, body: {} });
    expect(r.json.url).toBe('https://ref.supabase.co/functions/v1/api/zalo/webhook');
    expect(d.fakeBot.webhook.secret).toBe('zalo-webhook-secret');
    const s = await call('GET', '/api/ops/zalo/bot', { headers: OPS });
    expect(s.json).toMatchObject({ bot: { id: 'bot-demo' }, webhook: { url: 'https://ref.supabase.co/functions/v1/api/zalo/webhook' }, expectedWebhookUrl: 'https://ref.supabase.co/functions/v1/api/zalo/webhook' });
  });

  it('test message: 200, 502 on Zalo error, 503 without a bot', async () => {
    expect((await call('POST', '/api/ops/zalo/test-message', { headers: OPS, body: { chatId: 'c', text: 'ping' } })).json).toEqual({ messageId: 'msg-1' });
    d.fakeBot.failNext = 1;
    expect((await call('POST', '/api/ops/zalo/test-message', { headers: OPS, body: { chatId: 'c', text: 'ping' } })).status).toBe(502);
    d.bot = null;
    expect((await call('POST', '/api/ops/zalo/test-message', { headers: OPS, body: { chatId: 'c', text: 'ping' } })).status).toBe(503);
  });
});
