// Personalization impact analysis + DA agent routes: permission (report.review, class scope), the analysis shape,
// the agent loop with tools, pseudonymisation (no names to the model, names back in the answer), configuration errors.
import { beforeEach, describe, expect, it } from 'vitest';
import { zonedToInstant } from '../_shared/domain/time.ts';
import { createDeepSeekClient } from './agent/deepseek.ts';
import { createApp } from './app.ts';
import type { LlmClient, LlmMessage } from './deps.ts';
import { DEMO, memoryDeps, seedDemo, type MemoryDeps } from './dev/memory.ts';
import { AGENT_TOOLS, compareGroups, runTool } from './services/da_agent.ts';

const OWNER = { authorization: 'Bearer demo-owner' };
const TA = { authorization: 'Bearer demo-assistant' };
const STUDENT = { authorization: 'Bearer demo-student' };
const OTHER_CLASS = '30000000-0000-4000-8000-0000000000ff';

let d: MemoryDeps;
let app: ReturnType<typeof createApp>;

async function call(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await app.request(path, {
    method, headers: { 'content-type': 'application/json', ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/** Scripted model: replays `script` replies and records what it was sent. */
class FakeLlm implements LlmClient {
  readonly model = 'fake-flash';
  sent: LlmMessage[][] = [];
  constructor(private script: ((messages: LlmMessage[]) => LlmMessage)[]) {}
  async chat({ messages }: { messages: LlmMessage[] }) {
    this.sent.push(structuredClone(messages));
    const next = this.script.shift() ?? (() => ({ role: 'assistant' as const, content: 'done' }));
    return { message: next(messages), usage: { promptTokens: 100, completionTokens: 20 } };
  }
}

const toolCall = (id: string, name: string, args: unknown = {}): LlmMessage => ({
  role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});

beforeEach(async () => {
  const clock = zonedToInstant('2026-12-16', '10:00', 'Asia/Ho_Chi_Minh');
  d = memoryDeps({ now: () => clock, quiet: true });
  await seedDemo(d);
  app = createApp(d);
});

describe('GET /api/analytics/personalization', () => {
  it('needs sign-in and report.review on the class', async () => {
    const path = `/api/analytics/personalization?classId=${DEMO.class}`;
    expect((await call('GET', path)).status).toBe(401);
    expect((await call('GET', path, { headers: TA })).status).toBe(403);
    expect((await call('GET', path, { headers: STUDENT })).status).toBe(403);
    expect((await call('GET', `/api/analytics/personalization?classId=${OTHER_CLASS}`, { headers: OWNER })).status).toBe(403);
    expect((await call('GET', '/api/analytics/personalization?classId=nope', { headers: OWNER })).status).toBe(422);
  });

  it('returns the before/after analysis with paired comparisons', async () => {
    const r = await call('GET', `/api/analytics/personalization?classId=${DEMO.class}`, { headers: OWNER });
    expect(r.status).toBe(200);
    expect(r.json.startSource).toBe('detected');
    expect(r.json.startWeek).toBe('2026-11-23');
    expect(r.json.students).toHaveLength(8);
    expect(r.json.comparisons.map((c: { metric: string }) => c.metric)).toEqual(['completionPct', 'onTimePct', 'quizStdPct', 'quizPct', 'wsBand', 'examBand']);
    expect(r.json.caveats.map((c: { code: string }) => c.code)).toContain('no_control_group');
  });

  it('accepts a chosen start week', async () => {
    const r = await call('GET', `/api/analytics/personalization?classId=${DEMO.class}&start=2026-11-18`, { headers: OWNER });
    expect(r.json.startWeek).toBe('2026-11-16');
    expect(r.json.startSource).toBe('chosen');
  });
});

describe('POST /api/analytics/personalization/ask', () => {
  it('is 503 without a model key, 403 without permission', async () => {
    expect((await call('POST', '/api/analytics/personalization/ask', { body: { classId: DEMO.class }, headers: OWNER })).json.error.code).toBe('agent_not_configured');
    d.llm = new FakeLlm([]);
    expect((await call('POST', '/api/analytics/personalization/ask', { body: { classId: DEMO.class }, headers: TA })).status).toBe(403);
    expect((await call('POST', '/api/analytics/personalization/ask', { body: { classId: DEMO.class, question: 'x'.repeat(501) }, headers: OWNER })).status).toBe(422);
  });

  it('runs the tool loop on pseudonymised data and restores names in the answer', async () => {
    const llm = new FakeLlm([
      () => toolCall('c1', 'get_overview'),
      () => toolCall('c2', 'list_students'),
      (m) => {
        const students = JSON.parse(m[m.length - 1].content!) as { code: string }[];
        return toolCall('c3', 'get_student', { code: students[0].code });
      },
      () => ({ role: 'assistant', content: '## Tóm tắt\n- HS-01 cần chú ý (n=8).' }),
    ]);
    d.llm = llm;
    const r = await call('POST', '/api/analytics/personalization/ask', {
      body: { classId: DEMO.class, question: 'Trần Hoa có tiến bộ không?' }, headers: OWNER,
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.steps.map((s: { tool: string }) => s.tool)).toEqual(['get_overview', 'list_students', 'get_student']);
    expect(r.json.model).toBe('fake-flash');
    expect(r.json.usage).toEqual({ promptTokens: 400, completionTokens: 80 });
    // HS-01 is the first student by name order ("Bùi Gia Bảo"), shown to the teacher by name
    expect(r.json.answer).toBe('## Tóm tắt\n- Bùi Gia Bảo cần chú ý (n=8).');

    // Nothing identifying ever reached the model: no student names (question included), ids or class name.
    const sent = JSON.stringify(llm.sent);
    for (const s of ['Nguyễn Minh', 'Trần Hoa', 'Bùi Gia Bảo', 'Mai Xuân Thịnh', DEMO.studentMinh, DEMO.class, 'IELTS 6.5']) expect(sent).not.toContain(s);
    expect(sent).toContain('có tiến bộ không?');
    // First request carries the tool definitions and the system rules.
    expect(llm.sent[0][0].content).toMatch(/correlation|nhân quả/);
    // logs carry figures-free metadata only
    const log = d.logs.find((l) => l.msg === 'da agent answered')!;
    expect(JSON.stringify(log)).not.toContain('Tóm tắt');
    expect(log.fields).toMatchObject({ steps: 3, model: 'fake-flash' });
  });

  it('forces an answer after the step limit', async () => {
    const llm = new FakeLlm(Array.from({ length: 6 }, (_, i) => () => toolCall(`c${i}`, 'get_weekly_trend')).concat([() => ({ role: 'assistant', content: 'Kết luận.' })]));
    d.llm = llm;
    const r = await call('POST', '/api/analytics/personalization/ask', { body: { classId: DEMO.class }, headers: OWNER });
    expect(r.json.answer).toBe('Kết luận.');
    expect(r.json.steps).toHaveLength(6);
    expect(llm.sent).toHaveLength(7);
  });
});

describe('agent tools', () => {
  it('reject bad input and compare groups', async () => {
    const a = (await call('GET', `/api/analytics/personalization?classId=${DEMO.class}`, { headers: OWNER })).json;
    expect(runTool(a, 'nope', '{}')).toEqual({ error: 'unknown tool nope' });
    expect(runTool(a, 'get_student', '{bad')).toEqual({ error: 'arguments are not valid JSON' });
    expect(runTool(a, 'get_student', '{"code":"HS-99"}')).toEqual({ error: 'no student HS-99' });
    expect(runTool(a, 'compare_groups', '{"by":"x","metric":"wsBand"}')).toHaveProperty('error');
    const g = compareGroups(a, 'main_level', 'completionPct');
    expect(g.groups.reduce((s, x) => s + x.n, 0)).toBe(8);
    const b = runTool(a, 'compare_groups', '{"by":"before_completion","metric":"onTimePct"}') as { groups: unknown[] };
    expect(b.groups.length).toBeGreaterThan(0);
    expect(AGENT_TOOLS.map((t) => t.function.name)).toEqual(['get_overview', 'get_weekly_trend', 'list_students', 'get_student', 'compare_groups']);
  });
});

describe('DeepSeek client', () => {
  it('posts an OpenAI-compatible request and maps errors', async () => {
    const calls: { url: string; body: Record<string, unknown>; auth: string | null }[] = [];
    const reply = (status: number, body: unknown) => async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify(body), { status });
    };
    const ok = createDeepSeekClient({ apiKey: 'k', fetch: reply(200, {
      choices: [{ message: { content: null, reasoning_content: 'think', tool_calls: [{ id: 't', type: 'function', function: { name: 'get_overview', arguments: '{}' } }] } }],
      usage: { prompt_tokens: 5, completion_tokens: 2 },
    }) as typeof fetch });
    expect(ok.model).toBe('deepseek-flash');
    const r = await ok.chat({ messages: [{ role: 'user', content: 'hi' }], tools: AGENT_TOOLS });
    expect(calls[0].url).toBe('https://api.deepseek.com/chat/completions');
    expect(calls[0].auth).toBe('Bearer k');
    expect(calls[0].body).toMatchObject({ model: 'deepseek-flash', tool_choice: 'auto', stream: false });
    expect(r.message.tool_calls?.[0].function.name).toBe('get_overview');
    expect(r.message.reasoning_content).toBe('think');
    expect(r.usage).toEqual({ promptTokens: 5, completionTokens: 2 });

    const custom = createDeepSeekClient({ apiKey: 'k', model: 'deepseek-v4-pro', baseUrl: 'https://llm.example.test/v1/', fetch: reply(200, { choices: [{ message: { content: 'x' } }] }) as typeof fetch });
    await custom.chat({ messages: [] });
    expect(calls[1].url).toBe('https://llm.example.test/v1/chat/completions');
    expect(calls[1].body).not.toHaveProperty('tools');

    const err = (status: number, body: unknown = {}) => createDeepSeekClient({ apiKey: 'k', fetch: reply(status, body) as typeof fetch }).chat({ messages: [] });
    await expect(err(401)).rejects.toMatchObject({ status: 502, code: 'agent_auth_failed' });
    await expect(err(429)).rejects.toMatchObject({ status: 429, code: 'agent_rate_limited' });
    await expect(err(500)).rejects.toMatchObject({ status: 502, code: 'agent_failed' });
    await expect(err(200, { choices: [] })).rejects.toMatchObject({ code: 'agent_failed' });
    const down = createDeepSeekClient({ apiKey: 'k', fetch: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch });
    await expect(down.chat({ messages: [] })).rejects.toMatchObject({ code: 'agent_unreachable' });
  });
});
