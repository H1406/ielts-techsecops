// Web homework routes (FR-HW): staff authoring with class scope, student quiz without keys, scoring,
// BR-05 classification, attempt cap, answer reveal, re-scoring after a key change, results.
import { beforeEach, describe, expect, it } from 'vitest';
import { zonedToInstant } from '../_shared/domain/time.ts';
import { createApp } from './app.ts';
import { DEMO, memoryDeps, seedDemo, type MemoryDeps } from './dev/memory.ts';

const ICT = 'Asia/Ho_Chi_Minh';
const OWNER = { authorization: 'Bearer demo-owner' };
const TA = { authorization: 'Bearer demo-assistant' };
const STUDENT = { authorization: 'Bearer demo-student' };

let clock: Date;
let d: MemoryDeps;
let app: ReturnType<typeof createApp>;
const setLocal = (date: string, time: string) => { clock = zonedToInstant(date, time, ICT); };

async function call(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await app.request(path, {
    method, headers: { 'content-type': 'application/json', ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

const QUESTIONS = [
  { id: 'a', kind: 'single', prompt: 'Main idea?', options: ['Cost', 'Safety', 'Speed'], answer: 1, points: 1, explanation: 'Paragraph B is about safety.' },
  { id: 'b', kind: 'multi', prompt: 'Which TWO?', options: ['A', 'B', 'C', 'D'], answer: [0, 3], points: 2 },
  { id: 'c', kind: 'tfng', prompt: 'Trains are older than buses.', answer: 'not_given', points: 1 },
  { id: 'd', kind: 'gap', prompt: 'Emissions fell by ___.', answer: ['ten percent', '10 percent', '10%'], wordLimit: 2, points: 1 },
];

const base = {
  classIds: [DEMO.class], taskDate: '2026-12-08', dueTime: '21:00', skill: 'reading', evidenceType: 'auto_graded',
  title: 'Reading: Urban transport', prompt: 'Read the passage and answer.', estMinutes: 20, maxAttempts: 2,
  answerReveal: 'after_submit', releaseNow: true, questions: QUESTIONS,
};

async function createQuiz(over: Record<string, unknown> = {}) {
  const r = await call('POST', '/api/homework', { body: { ...base, ...over }, headers: OWNER });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json.items[0].taskId as string;
}

/** Server-assigned question ids, in authoring order (a, b, c, d). */
async function qids(taskId: string): Promise<Record<'a' | 'b' | 'c' | 'd', string>> {
  const qs = (await call('GET', `/api/homework/${taskId}`, { headers: OWNER })).json.questions as { id: string }[];
  return { a: qs[0]?.id, b: qs[1]?.id, c: qs[2]?.id, d: qs[3]?.id };
}
const ans = (ids: Record<string, string>, a: Record<string, unknown>) => Object.fromEntries(Object.entries(a).map(([k, v]) => [ids[k] ?? k, v]));

beforeEach(async () => {
  setLocal('2026-12-08', '09:00'); // Tuesday
  d = memoryDeps({ now: () => clock, quiet: true });
  await seedDemo(d);
  app = createApp(d);
});

describe('authoring (FR-HW01/HW02)', () => {
  it('needs sign-in and challenge.write on every class', async () => {
    expect((await call('POST', '/api/homework', { body: base })).status).toBe(401);
    expect((await call('POST', '/api/homework', { body: base, headers: TA })).status).toBe(403);
    expect((await call('POST', '/api/homework', { body: base, headers: STUDENT })).status).toBe(403);
  });

  it('rejects Sunday, evidence not allowed for the skill, quiz without questions and bad questions', async () => {
    const bad = async (over: Record<string, unknown>) => (await call('POST', '/api/homework', { body: { ...base, ...over }, headers: OWNER }));
    expect((await bad({ taskDate: '2026-12-13' })).status).toBe(422);
    expect((await bad({ skill: 'writing' })).json.error.message).toMatch(/BR-04/);
    expect((await bad({ questions: [] })).status).toBe(422);
    const r = await bad({ questions: [{ ...QUESTIONS[0], answer: 7 }] });
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe('invalid_questions');
    expect((await bad({ dueTime: '25:00' })).status).toBe(422);
  });

  it('creates a released quiz; staff see the key, the assistant can read it in scope', async () => {
    const id = await createQuiz();
    const r = await call('GET', `/api/homework/${id}`, { headers: TA });
    expect(r.status).toBe(200);
    expect(r.json.questions[0].answer).toBe(1);
    expect(r.json.task.releasedAt).not.toBeNull();
    expect(r.json.task).not.toHaveProperty('tenantId');
    expect((await call('GET', `/api/homework/${id}`, { headers: STUDENT })).status).toBe(404);
  });

  it('writing homework with photos/text needs no questions and is not a quiz for students', async () => {
    const id = await createQuiz({ skill: 'writing', evidenceType: 'text_or_photo', questions: [], minWords: 150,
      promptMedia: [{ type: 'image', path: `${DEMO.tenant}/chart.jpg` }] });
    expect((await call('GET', `/api/homework/${id}`, { headers: OWNER })).json.task.promptMedia).toHaveLength(1);
    expect((await call('GET', `/api/homework/${id}/quiz`, { headers: STUDENT })).status).toBe(404);
  });

  it('refuses a prompt image from another tenant folder', async () => {
    const r = await call('POST', '/api/homework', { body: { ...base, promptMedia: [{ type: 'image', path: '99999999-0000-4000-8000-000000000000/x.jpg' }] }, headers: OWNER });
    expect(r.status).toBe(403);
  });

  it('does not release a future day unless asked', async () => {
    const id = await createQuiz({ taskDate: '2026-12-10', releaseNow: false });
    expect((await call('GET', `/api/homework/${id}`, { headers: OWNER })).json.task.releasedAt).toBeNull();
    expect((await call('GET', `/api/homework/${id}/quiz`, { headers: STUDENT })).status).toBe(404);
  });
});

describe('student quiz (FR-HW03/HW04)', () => {
  it('serves questions without keys and marks the work in progress', async () => {
    const id = await createQuiz();
    const r = await call('GET', `/api/homework/${id}/quiz`, { headers: STUDENT });
    expect(r.status).toBe(200);
    expect(r.json.status).toBe('in_progress');
    expect(JSON.stringify(r.json.questions)).not.toMatch(/answer|explanation|about safety/i);
    expect(r.json).toMatchObject({ attemptsLeft: 2, canAttempt: true, review: null, lastAnswers: null });
    expect((await call('GET', `/api/homework/${id}/quiz`, { headers: OWNER })).status).toBe(404); // not a student of the class
  });

  it('scores on the server, classifies on time, hides keys until no attempts are left', async () => {
    const id = await createQuiz();
    const q = await qids(id);
    const first = await call('POST', `/api/homework/${id}/attempts`, { headers: STUDENT, body: { answers: ans(q, { a: 1, b: [3, 0], c: 'true', d: ' 10 Percent ', zz: 4 }) } });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ status: 'submitted', attemptNo: 1, score: 4, maxScore: 5, pct: 80, answered: 4, total: 4, attemptsLeft: 1, review: null });

    setLocal('2026-12-08', '22:00'); // after the 21:00 due: still keeps the first, on-time status (FR-D05)
    const second = await call('POST', `/api/homework/${id}/attempts`, { headers: STUDENT, body: { answers: ans(q, { a: 1, b: [0, 3], c: 'not_given', d: '10%' }) } });
    expect(second.json).toMatchObject({ status: 'submitted', attemptNo: 2, score: 5, pct: 100, attemptsLeft: 0 });
    expect(second.json.review[0]).toMatchObject({ id: q.a, correct: true, key: 1, explanation: 'Paragraph B is about safety.' });

    const third = await call('POST', `/api/homework/${id}/attempts`, { headers: STUDENT, body: { answers: {} } });
    expect(third.status).toBe(409);
    expect(third.json.error.code).toBe('attempts_exhausted');

    const quiz = await call('GET', `/api/homework/${id}/quiz`, { headers: STUDENT });
    expect(quiz.json).toMatchObject({ canAttempt: false, attemptsLeft: 0, lastAnswers: { [q.a]: 1, [q.c]: 'not_given' } });
    expect(quiz.json.attempts.map((a: { pct: number }) => a.pct)).toEqual([80, 100]);
  });

  it('late after due, missed after the Sunday cutoff (BR-05)', async () => {
    const id = await createQuiz({ maxAttempts: null, answerReveal: 'after_due' });
    setLocal('2026-12-09', '08:00');
    const late = await call('POST', `/api/homework/${id}/attempts`, { headers: STUDENT, body: { answers: ans(await qids(id), { a: 0 }) } });
    expect(late.json.status).toBe('late');
    expect(late.json.review).toHaveLength(4); // after due: keys visible
    expect(late.json.attemptsLeft).toBeNull();

    const id2 = await createQuiz({ title: 'Second', maxAttempts: null });
    setLocal('2026-12-13', '12:00');
    expect((await call('POST', `/api/homework/${id2}/attempts`, { headers: STUDENT, body: { answers: { a: 1 } } })).json.status).toBe('missed');
  });

  it('never reveals keys when set to never', async () => {
    const id = await createQuiz({ answerReveal: 'never', maxAttempts: 1 });
    setLocal('2026-12-12', '08:00');
    const r = await call('POST', `/api/homework/${id}/attempts`, { headers: STUDENT, body: { answers: { a: 1 } } });
    expect(r.json.review).toBeNull();
  });

  it('is closed once excused', async () => {
    const id = await createQuiz();
    await call('GET', `/api/homework/${id}/quiz`, { headers: STUDENT });
    d.store.hwSubs.find((x) => x.taskId === id)!.status = 'excused';
    expect((await call('POST', `/api/homework/${id}/attempts`, { headers: STUDENT, body: { answers: {} } })).json.error.code).toBe('closed');
  });
});

describe('editing and results (FR-HW02, FR-HW05)', () => {
  it('asks before re-scoring, then re-scores stored attempts with the new key', async () => {
    const id = await createQuiz();
    const q = await qids(id);
    await call('POST', `/api/homework/${id}/attempts`, { headers: STUDENT, body: { answers: ans(q, { a: 0, b: [0, 3], c: 'not_given', d: '10%' }) } });
    const changed = QUESTIONS.map((x) => ({ ...x, id: q[x.id as 'a'], ...(x.id === 'a' ? { answer: 0 } : {}) }));
    const refused = await call('PUT', `/api/homework/${id}`, { headers: OWNER, body: { questions: changed } });
    expect(refused.status).toBe(409);
    expect((await call('PUT', `/api/homework/${id}`, { headers: TA, body: { title: 'x' } })).status).toBe(403);

    const ok = await call('PUT', `/api/homework/${id}`, { headers: OWNER, body: { questions: changed, confirmRescore: true, maxAttempts: 3 } });
    expect(ok.json).toEqual({ rescored: 1 });
    const res = await call('GET', `/api/homework/${id}/results`, { headers: OWNER });
    const minh = res.json.students.find((s: { studentId: string }) => s.studentId === DEMO.studentMinh);
    expect(minh).toMatchObject({ status: 'submitted', attempts: 1, score: 5, maxScore: 5, pct: 100 });
    // Hoa has not started: BR-03 over the class
    expect(res.json.summary).toMatchObject({ assigned: 2, completed: 1, completionPct: 50, onTimePct: 50, avgScorePct: 100 });
    expect(res.json.questions.find((x: { id: string }) => x.id === q.a)).toEqual({ id: q.a, attempted: 1, correct: 1, pct: 100 });
  });

  it('edits without attempts need no confirmation; a quiz keeps at least one question', async () => {
    const id = await createQuiz();
    expect((await call('PUT', `/api/homework/${id}`, { headers: OWNER, body: { questions: QUESTIONS.slice(0, 2) } })).json).toEqual({ rescored: 0 });
    expect((await call('GET', `/api/homework/${id}`, { headers: OWNER })).json.questions).toHaveLength(2);
    const sat = await createQuiz({ taskDate: '2026-12-12', title: 'Sat' });
    expect((await call('PUT', `/api/homework/${sat}`, { headers: OWNER, body: { dueTime: '23:59' } })).status).toBe(200);
    expect((await call('PUT', `/api/homework/${sat}`, { headers: OWNER, body: { questions: [] } })).status).toBe(422);
  });

  it('results are staff only', async () => {
    const id = await createQuiz();
    expect((await call('GET', `/api/homework/${id}/results`, { headers: STUDENT })).status).toBe(404);
    expect((await call('GET', `/api/homework/${id}/results`, { headers: TA })).status).toBe(200);
  });

  it('documents every homework route in OpenAPI', async () => {
    const spec = (await call('GET', '/api/openapi.json')).json;
    for (const p of ['/api/homework', '/api/homework/{id}', '/api/homework/{id}/results', '/api/homework/{id}/quiz', '/api/homework/{id}/attempts']) {
      expect(spec.paths[p], p).toBeDefined();
    }
    expect(spec.components.schemas.Question).toBeDefined();
  });
});
