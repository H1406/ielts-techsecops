// MOCK DATA builder for evaluating a personalization framework (per-student learning paths).
// Pure: no file or network access, so the same module runs in Node (generate.mjs writes the files) and in Deno.
//
// generate.mjs writes, next to this file:
//   seed.sql           one transaction: proposed personalization schema + wipe of the mock tenant + all mock rows
//   wipe.sql           removes the mock tenant and its teacher login (and nothing else)
//   ground_truth.json  what the framework should recover: each student's weak tags, trajectory, true mastery per week
//
// Deterministic: a fixed PRNG seed and md5-derived UUIDs, so the same commit always produces byte-identical files.
// Every row belongs to the tenant MOCK_TENANT ("[MOCK] Personalization eval"); run seed.sql as often as you like.
// Dates are fixed (entrance week 2 Nov 2026, four regular weeks 9 Nov – 5 Dec 2026, all frozen) so ground truth
// never drifts with the calendar. See README.md.

import { createHash } from 'node:crypto';
import * as C from './content.mjs';

export const SEED = 20261209;
export const MOCK_TENANT = '7e570000-0000-4000-8000-000000000001';
export const MOCK_TEACHER = '7e570000-0000-4000-8000-0000000000a1';
const TZ = '+07';

// ------------------------------------------------------------------ deterministic helpers
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const normal = (sd = 1) => {
  const u = Math.max(rand(), 1e-12), v = rand();
  return sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
const chance = (p) => rand() < p;
const pickOne = (arr) => arr[Math.floor(rand() * arr.length)];
const uid = (...parts) => {
  const h = createHash('md5').update('pz-mock:' + parts.join(':')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const roundHalf = (x) => Math.round(x * 2) / 2;
const roundIelts = (avg) => { const f = Math.floor(avg), d = avg - f; return d < 0.25 ? f : d < 0.75 ? f + 0.5 : f + 1; };
const r3 = (x) => Math.round(x * 1000) / 1000;

const addDays = (date, n) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const pad = (n) => String(n).padStart(2, '0');
/** Local (UTC+7) timestamp literal from a date and minutes after local midnight (may exceed 24h). */
const ts = (date, minutes) => {
  const day = addDays(date, Math.floor(minutes / 1440)); const m = ((minutes % 1440) + 1440) % 1440;
  return `${day} ${pad(Math.floor(m / 60))}:${pad(m % 60)}:00${TZ}`;
};
const minutesOf = (date, t) => Math.round((new Date(t.replace(' ', 'T').replace(TZ, '+07:00')) - new Date(date + 'T00:00:00+07:00')) / 60000);

// ------------------------------------------------------------------ SQL helpers
const q = (v) => v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`;
const j = (v) => v === null || v === undefined ? 'null' : `${q(JSON.stringify(v))}::jsonb`;
const n = (v) => v === null || v === undefined ? 'null' : String(v);
const b = (v) => (v ? 'true' : 'false');
const rows = [];
const emit = (s) => rows.push(s);
function insert(table, cols, values) {
  if (!values.length) return;
  for (let i = 0; i < values.length; i += 200) {
    emit(`insert into ${table} (${cols.join(', ')}) values\n  ` +
      values.slice(i, i + 200).map((v) => `(${v.join(', ')})`).join(',\n  ') + ';');
  }
}

// ------------------------------------------------------------------ calendar
export const WEEKS = { E: '2026-11-02', 1: '2026-11-09', 2: '2026-11-16', 3: '2026-11-23', 4: '2026-11-30' };
const WEEK_KEYS = ['E', 1, 2, 3, 4];
const tOf = (wk) => (wk === 'E' ? 0 : wk); // time index for growth: 0 = entrance week
const cutoffMin = 6 * 1440 + 12 * 60; // Sunday 12:00 relative to week start (BR-05)

// ------------------------------------------------------------------ classes and students (the designed ground truth)
const CLASSES = [
  { key: 'A', name: '[MOCK] IELTS 5.0 → 6.0 (T2-T4-T6)', min: 5.0, max: 6.0, schedule: [{ isoDow: 1, start: '18:30', end: '20:00' }, { isoDow: 3, start: '18:30', end: '20:00' }, { isoDow: 5, start: '18:30', end: '20:00' }] },
  { key: 'B', name: '[MOCK] IELTS 5.5 → 6.5 (T3-T5)', min: 5.5, max: 6.5, schedule: [{ isoDow: 2, start: '19:00', end: '21:00' }, { isoDow: 4, start: '19:00', end: '21:00' }] },
  { key: 'C', name: '[MOCK] IELTS 6.0 → 7.0 (T7)', min: 6.0, max: 7.0, schedule: [{ isoDow: 6, start: '09:00', end: '11:30' }] },
];
for (const c of CLASSES) c.id = uid('class', c.key);

// sev: weak = clearly below the student's own level, mild = somewhat below, strong = above.
const SEV = { weak: -1.5, mild: -0.8, strong: 0.6 };
// engagement patterns: probability of on-time / late per task by week index t (1..4); entrance week is separate.
const ENGAGEMENT = {
  steady_high: () => [0.88, 0.08],
  steady_mid: () => [0.66, 0.18],
  busy_late: () => [0.42, 0.46],
  fading: (t) => (t <= 2 ? [0.8, 0.1] : t === 3 ? [0.35, 0.15] : [0.1, 0.08]),
  warming: (t) => (t <= 2 ? [0.35, 0.2] : [0.9, 0.06]),
};

export const STUDENTS = [
  // class A
  { key: 'A1', cls: 'A', name: 'Nguyễn Hoàng Anh', by: 2009, B: 5.0, weak: { 'l.numbers_spelling': 'weak', 'l.distractor': 'weak' }, traj: 'improving', eng: 'steady_high',
    note: 'Nghe số và tên riêng hay sai, đã giao thêm bài dictation.' },
  { key: 'A2', cls: 'A', name: 'Trần Minh Khang', by: 2008, B: 5.0, weak: { 'g.tenses': 'weak', 'w.GRA': 'weak', 's.GRA': 'mild' }, traj: 'plateau', eng: 'steady_mid' },
  { key: 'A3', cls: 'A', name: 'Lê Thu Trang', by: 2009, B: 5.5, weak: { 'r.tfng': 'weak', 'r.inference': 'weak' }, traj: 'improving', eng: 'steady_high' },
  { key: 'A4', cls: 'A', name: 'Phạm Đức Long', by: 2010, B: 4.5, weak: { 'v.collocation': 'weak', 'v.word_form': 'weak', 'w.LR': 'weak', 's.LR': 'mild' }, traj: 'declining', eng: 'fading',
    note: 'Đang ôn thi học kỳ ở trường, phụ huynh báo con hay thức khuya.' },
  { key: 'A5', cls: 'A', name: 'Võ Ngọc Hân', by: 2009, B: 5.0, weak: {}, traj: 'plateau', eng: 'steady_high', control: true },
  { key: 'A6', cls: 'A', name: 'Đặng Quốc Việt', by: 2008, B: 5.0, weak: { 's.P': 'weak', 's.FC': 'weak' }, traj: 'plateau', eng: 'steady_mid', avoids: 'speaking',
    note: 'Ngại nói, hay bỏ bài Speaking.' },
  // class B
  { key: 'B1', cls: 'B', name: 'Bùi Gia Bảo', by: 2008, B: 5.5, weak: { 'w.CC': 'weak', 'w.TA': 'mild' }, traj: 'improving', eng: 'steady_high' },
  { key: 'B2', cls: 'B', name: 'Hoàng Mai Phương', by: 2007, B: 6.0, weak: { 'l.distractor': 'weak', 'l.detail': 'mild' }, traj: 'plateau', eng: 'busy_late' },
  { key: 'B3', cls: 'B', name: 'Ngô Thanh Tùng', by: 2008, B: 5.5, weak: { 'g.articles': 'weak', 'g.agreement': 'weak', 'w.GRA': 'mild' }, traj: 'declining', eng: 'fading' },
  { key: 'B4', cls: 'B', name: 'Đỗ Khánh Linh', by: 2007, B: 6.0, weak: { 'r.vocab_in_context': 'mild', 'r.main_idea': 'strong', 'l.detail': 'strong', 'w.CC': 'strong' }, traj: 'improving', eng: 'steady_high' },
  { key: 'B5', cls: 'B', name: 'Huỳnh Tấn Phát', by: 2009, B: 5.5, weak: { 'r.main_idea': 'weak', 'r.detail': 'weak' }, traj: 'late_bloomer', eng: 'warming',
    note: 'Hai tuần đầu bận việc gia đình, từ tuần 3 đi học đều hơn.' },
  { key: 'B6', cls: 'B', name: 'Phan Bảo Ngọc', by: 2008, B: 5.5, weak: { 's.P': 'weak' }, traj: 'improving', eng: 'steady_high', joinsWeek: 2 },
  // class C
  { key: 'C1', cls: 'C', name: 'Trịnh Hà My', by: 1998, B: 6.5, weak: { 'w.LR': 'mild', 'v.collocation': 'mild' }, traj: 'plateau', eng: 'steady_high', excusedWeek: 3,
    note: 'Đi công tác cả tuần 23/11, đã cho nghỉ (excused).' },
  { key: 'C2', cls: 'C', name: 'Lý Nhật Minh', by: 2007, B: 6.0, weak: { 's.FC': 'weak', 's.P': 'mild' }, traj: 'improving', eng: 'steady_mid' },
  { key: 'C3', cls: 'C', name: 'Mai Xuân Thịnh', by: 2007, B: 6.5, weak: { 'l.numbers_spelling': 'weak' }, traj: 'plateau', eng: 'steady_high' },
  { key: 'C4', cls: 'C', name: 'Cao Thảo Vy', by: 2008, B: 6.0, weak: { 'r.tfng': 'weak', 'r.inference': 'weak', 'l.distractor': 'mild' }, traj: 'declining', eng: 'fading' },
  { key: 'C5', cls: 'C', name: 'Tạ Quang Huy', by: 2007, B: 6.0, weak: {}, traj: 'plateau', eng: 'steady_mid', control: true, leavesAfterWeek: 3 },
];
for (const s of STUDENTS) {
  s.id = uid('student', s.key);
  s.class = CLASSES.find((c) => c.key === s.cls);
  s.joined = s.joinsWeek ? WEEKS[s.joinsWeek] : WEEKS.E;
  s.leftOn = s.leavesAfterWeek ? addDays(WEEKS[s.leavesAfterWeek], 6) : null;
}

const TAG_KEYS = C.TAGS.map((t) => t[0]);
const TAG_SKILL = Object.fromEntries(C.TAGS.map((t) => [t[0], t[1]]));
// fixed per-student, per-tag idiosyncrasy (small), drawn once in a fixed order
const IDIO = {};
for (const s of STUDENTS) for (const t of TAG_KEYS) IDIO[`${s.key}:${t}`] = normal(0.15);

const sevOf = (s, tag) => (s.weak[tag] ? SEV[s.weak[tag]] : 0);
function growth(s, tag, t) {
  const weak = sevOf(s, tag) < 0;
  switch (s.traj) {
    case 'improving': return 0.12 * t + (weak ? 0.22 * t : 0);
    case 'plateau': return 0.02 * t;
    case 'declining': return t <= 2 ? 0.05 * t : 0.1 - 0.15 * (t - 2);
    case 'late_bloomer': return t <= 2 ? 0 : 0.3 * (t - 2) + (weak ? 0.25 * (t - 2) : 0);
  }
  throw new Error(s.traj);
}
/** Latent ability on a logit scale for one tag at week index t (0 = entrance week). */
const theta = (s, tag, t) => (s.B - 5.5) * 1.1 + sevOf(s, tag) + growth(s, tag, t) + IDIO[`${s.key}:${tag}`];
/** Band for a W/S criterion / IELTS skill. */
const bandFor = (s, tags, t, sd = 0.22) => {
  const sev = tags.reduce((a, tg) => a + sevOf(s, tg), 0) / tags.length;
  const gr = tags.reduce((a, tg) => a + growth(s, tg, t), 0) / tags.length;
  return clamp(roundHalf(s.B + 0.65 * sev + 0.6 * gr + normal(sd)), 3, 9);
};

// ------------------------------------------------------------------ quiz items → rows
const LEVEL_OFF = { e: -1.0, s: 0, h: 1.0 };
const KIND_OFF = { single: 0, multi: 0.3, tfng: 0.2, ynng: 0.2, gap: 0.25 };
const LEVEL_NAME = { easier: 'Mức dễ', standard: 'Mức chuẩn', harder: 'Mức khó' };

function toQuestion(item) {
  const [level, tags, kind, prompt, options, answer, wordLimit, explanation] = item;
  return { level, tags, kind, prompt, options, answer, wordLimit, explanation, points: kind === 'multi' || kind === 'gap' ? 2 : 1 };
}
const langToQuestion = ([tag, level, kind, prompt, options, answer, wordLimit]) =>
  ({ level, tags: [tag], kind, prompt, options, answer, wordLimit, explanation: null, points: kind === 'gap' ? 2 : 1 });

/** Reading / listening variant from a 12-item set (items 0–3 e, 4–7 s, 8–11 h). */
function pickRL(items, level) {
  const idx = { easier: [0, 1, 2, 3, 4, 5, 6, 7], standard: [0, 2, 4, 5, 6, 7, 8, 10], harder: [4, 5, 6, 7, 8, 9, 10, 11], all: [...Array(12).keys()] }[level];
  return idx.map((i) => items[i]);
}
const langUse = new Map();
/** Grammar & vocabulary variant: one item per tag at the level's main difficulty + 3 fillers, least-used first. */
function pickLang(level) {
  const tags = ['g.tenses', 'g.articles', 'g.agreement', 'v.collocation', 'v.word_form'];
  const plan = level === 'all' ? tags.flatMap((t) => ['e', 's', 'h'].map((l) => [t, l]))
    : [...tags.map((t) => [t, { easier: 'e', standard: 's', harder: 'h' }[level]]),
       ...[0, 1, 2].map((i) => [tags[(i * 2 + (level.length % 5)) % 5], { easier: 's', standard: i === 0 ? 'e' : 'h', harder: 's' }[level]])];
  const chosen = [];
  for (const [tag, lv] of plan) {
    const pool = C.LANGUAGE_BANK.filter((it) => it[0] === tag && it[1] === lv && !chosen.includes(it));
    const minUse = Math.min(...pool.map((it) => langUse.get(it) ?? 0));
    const least = pool.filter((it) => (langUse.get(it) ?? 0) === minUse);
    const it = pickOne(least);
    langUse.set(it, (langUse.get(it) ?? 0) + 1);
    chosen.push(it);
  }
  return chosen.map(langToQuestion);
}

function answerFor(s, qn, t, bonus = 0) {
  const th = qn.tags.reduce((a, tg) => a + theta(s, tg, t), 0) / qn.tags.length + bonus;
  const guess = { single: 1 / (qn.options?.length || 4), multi: 0.03, tfng: 1 / 3, ynng: 1 / 3, gap: 0.01 }[qn.kind];
  const p = guess + (1 - guess - 0.02) * sigmoid(1.4 * (th - qn.b));
  if (th < -1.2 && chance(0.06)) return { value: undefined, correct: false }; // left blank
  if (chance(p)) {
    const v = qn.kind === 'gap' ? qn.answer[0] : qn.answer;
    return { value: v, correct: true };
  }
  switch (qn.kind) {
    case 'single': { const others = qn.options.map((_, i) => i).filter((i) => i !== qn.answer); return { value: pickOne(others), correct: false }; }
    case 'multi': {
      const keep = pickOne(qn.answer); const others = qn.options.map((_, i) => i).filter((i) => !qn.answer.includes(i));
      return { value: [keep, pickOne(others)].sort((x, y) => x - y), correct: false };
    }
    case 'tfng': return { value: pickOne(['true', 'false', 'not_given'].filter((x) => x !== qn.answer)), correct: false };
    case 'ynng': return { value: pickOne(['yes', 'no', 'not_given'].filter((x) => x !== qn.answer)), correct: false };
    case 'gap': {
      const a = qn.answer[0];
      const wrong = qn.distractor ?? pickOne([a.split(' ').slice(-1)[0] === a ? a + 's' : a.split(' ').slice(-1)[0], a.slice(0, -1), a.replace(/[aeiou]/, 'e') === a ? a + 'e' : a.replace(/[aeiou]/, 'e')]);
      return { value: wrong, correct: false };
    }
  }
}

// ------------------------------------------------------------------ writing / speaking evidence
function essay(s, wk, t) {
  const w = C.WRITING[wk];
  const paras = [
    `It is often argued that ${w.topic} deserves more attention from governments and individuals. Some people believe that ${w.side1}, while others point out that ${w.side2}. This essay will discuss both views before giving my own opinion.`,
    `Firstly, supporters argue that ${w.side1}. For example, in many Vietnamese cities, young people have started to change their habits, and this has had a significant impact on their daily lives. Moreover, these changes are usually cheap and easy to introduce. There are also many studies which show that people feel happier and more productive when they see real progress in their lives. As a result, the benefits can be seen quickly.`,
    `However, others claim that ${w.side2}. This is a crucial point because not every family has the same resources. In addition, people who live in rural areas often have fewer choices than those in big cities. Some critics also worry that the costs will be passed on to ordinary people, who already face rising prices for food, housing and transport. Therefore, any policy must consider these differences carefully.`,
    `In conclusion, although ${w.side2}, I believe that the advantages are greater, since ${w.side1}. Governments and individuals should therefore work together to find practical solutions.`,
  ];
  const strength = (tag) => { const sv = sevOf(s, tag); if (sv >= 0) return 0; return clamp((sv === SEV.weak ? 0.9 : 0.5) - 0.18 * growth(s, tag, t), 0.1, 0.95); };
  let text = paras.join('\n\n');
  const sub = (pairs, p) => { for (const [a, c] of pairs) if (chance(p)) text = text.split(a).join(c); };
  if (strength('w.TA')) {
    const p = strength('w.TA');
    if (chance(p)) text = text.replace(/ This essay will discuss both views before giving my own opinion\./, '');
    if (chance(p)) text = text.replace(/ There are also many studies[^.]*\./, '').replace(/ Some critics also worry[^.]*\./, '');
    if (chance(p)) text = text.replace(/\n\nIn conclusion[\s\S]*$/, '\n\nIn my country this topic is also discussed on television and social media very often.');
  }
  if (strength('w.GRA') || strength('g.tenses') || strength('g.agreement')) {
    const p = Math.max(strength('w.GRA'), strength('g.tenses') * 0.7, strength('g.agreement') * 0.7);
    sub([['has had', 'have'], ['are usually', 'is usually'], ['have started', 'start'], ['can be seen', 'can see'], ['people feel', 'people feels'],
         ['has the same', 'have the same'], ['often have', 'often has'], ['already face', 'already faces'], ['will be passed', 'will pass'], ['should therefore work', 'should therefore to work']], p);
  }
  if (strength('w.LR') || strength('v.collocation')) {
    const p = Math.max(strength('w.LR'), strength('v.collocation') * 0.6);
    sub([['significant', 'big'], ['crucial', 'very important'], ['resources', 'money'], ['practical solutions', 'good things'], ['benefits', 'good things'],
         ['productive', 'good'], ['introduce', 'do'], ['rising prices', 'high prices'], ['carefully', 'good']], p);
  }
  if (strength('w.CC')) {
    const p = strength('w.CC');
    if (chance(p)) text = text.replace(/\n\n/g, ' ');
    for (const c of ['Firstly, ', 'Moreover, ', 'However, ', 'In addition, ', 'Therefore, ', 'As a result, ', 'For example, ', 'In conclusion, ']) {
      if (chance(p)) text = text.split(c).join('');
    }
    text = text.replace(/(^|[.]\s+|\n\n)([a-z])/g, (_, a, ch) => a + ch.toUpperCase());
  }
  return text;
}
const wordCount = (txt) => txt.trim().split(/\s+/).length;

function gradeWS(s, skill, t) {
  const map = C.CRITERION_TAG[skill];
  const criteria = {};
  for (const [k, tag] of Object.entries(map)) criteria[k] = bandFor(s, [tag], t);
  const vals = Object.values(criteria);
  const overall = roundIelts(vals.reduce((a, x) => a + x, 0) / vals.length);
  const lowest = Object.entries(criteria).sort((x, y) => x[1] - y[1])[0];
  let comment;
  if (lowest[1] <= overall - 0.5 || (lowest[1] < overall && chance(0.5))) {
    const key = lowest[0] === 'LR' || lowest[0] === 'GRA' ? `${lowest[0]}.${skill}` : lowest[0];
    comment = C.COMMENTS[key];
  } else comment = C.COMMENTS.good;
  return { criteria, overall, comment };
}

// ------------------------------------------------------------------ build
const out = {
  tasks: [], questions: [], qtags: [], ttags: [], entrance: [], groups: [], variants: [], assignments: [],
  subs: [], versions: [], grades: [], challenges: [], vocab: [], assessments: [],
};
const gt = {}; // ground-truth accumulators per student
for (const s of STUDENTS) gt[s.key] = { statusCounts: {}, lateReasons: {} };

const enrolledOn = (s, date) => date >= s.joined && (!s.leftOn || date < s.leftOn);
const levelFromPct = (pct) => (pct < 0.5 ? 'easier' : pct >= 0.8 ? 'harder' : 'standard');
const lastPct = {}; // `${student}:${part}` → latest first-attempt percentage on that quiz type

function makeQuizTask(cls, ch, wk, date, skill, part, title, prompt, questions, level, group) {
  const id = uid('task', cls.key, wk, part, level ?? 'diag');
  const due = ts(date, 23 * 60 + 59);
  out.tasks.push({ id, ch: ch.id, date, skill, title, prompt, ev: skill === 'vocabulary' || skill === 'reading' || skill === 'listening' ? 'auto_graded' : null,
                   est: { reading: 25, listening: 20, vocabulary: 15 }[skill], due, released: ch.published, maxAttempts: wk === 'E' ? 1 : 2, pos: { easier: 0, standard: 1, harder: 2 }[level] ?? 0 });
  questions.forEach((qn, i) => {
    qn.id = uid('q', id, i);
    qn.b = LEVEL_OFF[qn.level] + KIND_OFF[qn.kind] + normal(0.25);
    out.questions.push({ id: qn.id, task: id, pos: i, ...qn });
    for (const tg of qn.tags) out.qtags.push([qn.id, tg, r3(1 / qn.tags.length)]);
  });
  for (const tg of [...new Set(questions.flatMap((x) => x.tags))].sort()) out.ttags.push([id, tg]);
  if (group) out.variants.push([id, group, level]);
  return { id, due, questions, skill, date, part };
}

function lateReason(s, tags) {
  const weakHit = tags.some((tg) => sevOf(s, tg) < 0);
  const r = rand();
  if (weakHit) return r < 0.45 ? 'too_hard' : r < 0.7 ? 'unclear' : r < 0.85 ? 'busy_exam' : 'forgot';
  return r < 0.45 ? 'busy_exam' : r < 0.8 ? 'forgot' : r < 0.9 ? 'network_device' : 'other';
}

/** Outcome of one student on one task: ontime | late | missed | excused. */
function outcome(s, wk, task, tags) {
  if (s.excusedWeek === wk) return 'excused';
  let [pOn, pLate] = wk === 'E' ? [0.9, 0.08] : ENGAGEMENT[s.eng](wk);
  if (s.avoids && task.skill === s.avoids && wk !== 'E') { pOn *= 0.3; pLate *= 0.6; }
  if (tags.some((tg) => sevOf(s, tg) === SEV.weak) && wk !== 'E') pOn = Math.max(0, pOn - 0.08);
  const r = rand();
  return r < pOn ? 'ontime' : r < pOn + pLate ? 'late' : 'missed';
}

function submit(s, wk, task, tags) {
  const ws = WEEKS[wk];
  const dayStart = minutesOf(ws, ts(task.date, 0));
  const subId = uid('sub', task.id, s.key);
  const res = outcome(s, wk, task, tags);
  gt[s.key].statusCounts[res] = (gt[s.key].statusCounts[res] ?? 0) + 1;
  const sub = { id: subId, task: task.id, student: s.id, status: null, evidence: null, reason: null, note: null };
  out.subs.push(sub);
  if (res === 'excused') { sub.status = 'excused'; return { sub, res }; }
  let at = null;
  if (res === 'ontime') at = dayStart + Math.floor(15 * 60 + rand() * (8.5 * 60));
  if (res === 'late') at = dayStart + 24 * 60 + Math.floor(rand() * Math.max(60, cutoffMin - dayStart - 24 * 60 - 30));
  if (at !== null && at >= cutoffMin) at = cutoffMin - 30;
  if (res === 'late' && chance(0.8)) sub.reason = lateReason(s, tags);
  if (res === 'missed' && chance(0.5)) sub.reason = lateReason(s, tags);
  if (sub.reason) gt[s.key].lateReasons[sub.reason] = (gt[s.key].lateReasons[sub.reason] ?? 0) + 1;
  sub.status = res === 'missed' ? 'missed' : task.skill === 'self_study' ? 'self_marked' : res === 'late' ? 'late' : 'submitted';
  if (at !== null) sub.evidence = ts(ws, at);
  return { sub, res, at };
}

function recordAttempt(s, wk, task, sub, at, bonus = 0, n = 0) {
  const t = tOf(wk);
  const answers = {}; let score = 0, max = 0;
  for (const qn of task.questions) {
    const a = answerFor(s, qn, t, bonus);
    max += qn.points;
    if (a.value !== undefined) answers[qn.id] = a.value;
    if (a.correct) score += qn.points;
  }
  out.versions.push({ id: uid('ver', sub.id, n), sub: sub.id, created: ts(WEEKS[wk], at), answers, score, max });
  return score / max;
}

for (const cls of CLASSES) {
  const members = STUDENTS.filter((s) => s.cls === cls.key);
  for (const wk of WEEK_KEYS) {
    const ws = WEEKS[wk]; const t = tOf(wk);
    const ch = { id: uid('challenge', cls.key, wk), week: ws, theme: (wk === 'E' ? 'Kiểm tra đầu vào: ' : '') + C.THEMES[wk], published: ts(addDays(ws, -1), 20 * 60) };
    out.challenges.push([ch.id, cls.id, ws, ch.theme, ch.published]);
    if (wk !== 'E') C.VOCAB[wk].forEach(([term, meaning, ex], i) => out.vocab.push([uid('vocab', cls.key, wk, i), ch.id, term, meaning, ex, i]));
    const day = (d) => addDays(ws, d);
    const enrolled = (d) => members.filter((s) => enrolledOn(s, day(d)));

    // --- quizzes: reading, listening, language (grammar + vocabulary)
    const listening = C.listeningItems(C.LISTENING[wk]);
    const quizDefs = [
      { part: 'reading', skill: 'reading', d: wk === 'E' ? 0 : 3, title: `Reading: ${C.THEMES[wk]}`, prompt: `Read the passage and answer the questions.\n\n${C.READING[wk].passage}`, items: (lv) => pickRL(C.READING[wk].items, lv).map(toQuestion) },
      { part: 'listening', skill: 'listening', d: wk === 'E' ? 1 : 4, title: `Listening: ${C.LISTENING[wk].topic}`, prompt: `Listen to the recording and answer the questions.\n\n${listening.transcript}`,
        items: (lv) => pickRL(listening.items, lv).map((it) => { const qn = toQuestion(it); if (/^Fee/.test(qn.prompt)) qn.distractor = C.LISTENING[wk].priceSaid; if (/^Meeting time/.test(qn.prompt)) qn.distractor = C.LISTENING[wk].timeSaid; return qn; }) },
      { part: 'language', skill: 'vocabulary', d: wk === 'E' ? 2 : 1, title: `Grammar & Vocabulary: ${C.THEMES[wk]}`, prompt: 'Choose or write the correct answer for each sentence.', items: (lv) => pickLang(lv) },
    ];
    for (const qd of quizDefs) {
      const date = day(qd.d);
      if (wk === 'E') {
        const task = makeQuizTask(cls, ch, wk, date, qd.skill, qd.part, `Đầu vào – ${qd.title}`, qd.prompt, qd.items('all'), null, null);
        out.entrance.push([task.id, qd.part]);
        for (const s of enrolled(qd.d)) {
          const tags = [...new Set(task.questions.flatMap((x) => x.tags))];
          const { sub, at } = submit(s, wk, task, tags);
          if (at != null) lastPct[`${s.key}:${qd.part}`] = recordAttempt(s, wk, task, sub, at);
        }
        continue;
      }
      const group = uid('group', cls.key, wk, qd.part);
      out.groups.push([group, cls.id, ws, qd.skill, qd.title]);
      const levels = wk === 1 ? ['standard'] : ['easier', 'standard', 'harder'];
      const tasks = Object.fromEntries(levels.map((lv) => [lv, makeQuizTask(cls, ch, wk, date, qd.skill, qd.part, `${qd.title} (${LEVEL_NAME[lv]})`, qd.prompt, qd.items(lv), lv, group)]));
      for (const s of enrolled(qd.d)) {
        let level = 'standard', by = 'rule', reason = 'Tuần 1: cả lớp làm bản chuẩn';
        if (wk !== 1) {
          const key = `${s.key}:${qd.part}`;
          by = 'teacher';
          if (lastPct[key] === undefined) reason = 'Chưa có kết quả đầu vào cho kỹ năng này';
          else if (wk === 2) { level = levelFromPct(lastPct[key]); reason = `Theo bài đầu vào (${Math.round(lastPct[key] * 100)}%)`; }
          else {
            const prev = out.assignments.find((a) => a[0] === uid('group', cls.key, wk - 1, qd.part) && a[1] === s.id)?.[3] ?? 'standard';
            const order = ['easier', 'standard', 'harder'];
            const i = order.indexOf(prev);
            level = lastPct[key] >= 0.85 ? order[Math.min(2, i + 1)] : lastPct[key] <= 0.4 ? order[Math.max(0, i - 1)] : prev;
            reason = level === prev ? `Giữ mức (tuần trước ${Math.round(lastPct[key] * 100)}%)` : `${order.indexOf(level) > i ? 'Lên' : 'Xuống'} mức (tuần trước ${Math.round(lastPct[key] * 100)}%)`;
          }
        }
        const task = tasks[level];
        out.assignments.push([group, s.id, task.id, level, by, reason, ch.published]);
        const tags = [...new Set(task.questions.flatMap((x) => x.tags))];
        const { sub, res, at } = submit(s, wk, task, tags);
        if (at != null) {
          const pct = recordAttempt(s, wk, task, sub, at);
          lastPct[`${s.key}:${qd.part}`] = pct;
          if (pct < 0.7 && chance(0.35)) recordAttempt(s, wk, task, sub, at + 24 * 60 + Math.floor(rand() * 120), 0.15, 1);
        } else if (res === 'missed' && chance(0.12)) {
          // practice attempt after the Sunday cutoff: kept, but the frozen week stays 'missed' (BR-05)
          recordAttempt(s, wk, task, sub, cutoffMin + 8 * 60 + Math.floor(rand() * 600), 0, 0);
        }
      }
    }

    // --- writing and speaking (graded on the 4 IELTS criteria)
    for (const [skill, d] of [['writing', wk === 'E' ? 3 : 0], ['speaking', wk === 'E' ? 4 : 2]]) {
      const date = day(d);
      const id = uid('task', cls.key, wk, skill);
      const due = ts(date, 23 * 60 + 59);
      const title = (wk === 'E' ? 'Đầu vào – ' : '') + (skill === 'writing' ? `Writing Task 2: ${C.THEMES[wk]}` : `Speaking Part 2: ${C.THEMES[wk]}`);
      out.tasks.push({ id, ch: ch.id, date, skill, title, prompt: skill === 'writing' ? C.WRITING[wk].prompt : C.SPEAKING[wk],
                       ev: skill === 'writing' ? 'text_or_photo' : 'audio', est: skill === 'writing' ? 40 : 15, due, released: ch.published,
                       minWords: skill === 'writing' ? 250 : null, minAudio: skill === 'speaking' ? 30 : null, pos: 0 });
      const tags = Object.values(C.CRITERION_TAG[skill]);
      for (const tg of tags) out.ttags.push([id, tg]);
      if (wk === 'E') out.entrance.push([id, skill]);
      const task = { id, skill, date, due };
      for (const s of enrolled(d)) {
        const { sub, res, at } = submit(s, wk, task, tags);
        if (res === 'missed') {
          if (skill === 'writing' && chance(0.3)) {
            // a draft that was never finished: in_progress → missed at the freeze
            const body = essay(s, wk, t).split(' ').slice(0, 60 + Math.floor(rand() * 60)).join(' ');
            out.versions.push({ id: uid('ver', sub.id, 'draft'), sub: sub.id, created: ts(ws, minutesOf(ws, ts(date, 21 * 60))), body, words: wordCount(body), draft: true });
          }
          continue;
        }
        if (at == null) continue;
        if (skill === 'writing') {
          if (chance(0.3)) {
            const draft = essay(s, wk, t).split(' ').slice(0, 120).join(' ');
            out.versions.push({ id: uid('ver', sub.id, 'draft'), sub: sub.id, created: ts(ws, at - 40), body: draft, words: wordCount(draft), draft: true });
          }
          const body = essay(s, wk, t);
          out.versions.push({ id: uid('ver', sub.id, 0), sub: sub.id, created: ts(ws, at), body, words: wordCount(body) });
        } else {
          const fcWeak = sevOf(s, 's.FC') < 0;
          const secs = fcWeak ? 45 + Math.floor(rand() * 30) + Math.round(growth(s, 's.FC', t) * 20) : 90 + Math.floor(rand() * 35);
          out.versions.push({ id: uid('ver', sub.id, 0), sub: sub.id, created: ts(ws, at), audio: secs });
          // no file_paths: there is no audio in Storage for mock data, only the recorded length
        }
        // Grading: everything except part of the last week's work (pending in the grading queue).
        if (wk === 4 && chance(0.35)) continue;
        const g = gradeWS(s, skill, t);
        const gradedAt = ts(ws, Math.min(at + 24 * 60 + Math.floor(rand() * 36 * 60), minutesOf(ws, ts(addDays(ws, 8), 21 * 60))));
        out.grades.push({ id: uid('grade', sub.id), sub: sub.id, ...g, at: gradedAt });
      }
    }

    // --- self-study (self-mark allowed, BR-04)
    if (wk !== 'E') {
      const id = uid('task', cls.key, wk, 'self');
      const date = day(5);
      out.tasks.push({ id, ch: ch.id, date, skill: 'self_study', title: 'Ôn lại lỗi sai trong tuần', prompt: 'Xem lại các lỗi giáo viên đã chữa trong tuần, ghi lại 3 lỗi hay gặp nhất.',
                       ev: 'self_mark', est: 20, due: ts(date, 23 * 60 + 59), released: ch.published, pos: 0 });
      for (const s of enrolled(5)) {
        const { sub } = submit(s, wk, { id, skill: 'self_study', date }, []);
        if (sub.status === 'self_marked' && chance(0.4)) sub.note = pickOne(['Đã làm xong', 'Ghi vào sổ lỗi sai', 'Ôn lại thì quá khứ', 'Làm lại 5 câu sai']);
      }
    }
  }
}

// --- assessments: baseline (entrance), mid-course mock, end-of-month mock (BR-07)
for (const s of STUDENTS) {
  const plan = [['baseline', '2026-11-07', 0, 'Kiểm tra đầu vào'], ['mock', '2026-11-21', 2, 'Thi thử giữa tháng'], ['mock', '2026-12-05', 4, 'Thi thử cuối tháng']];
  for (const [kind, date, t, note] of plan) {
    if (!enrolledOn(s, date)) continue; // late joiner has no baseline (cold start); the leaver misses the last mock
    const reading = bandFor(s, TAG_KEYS.filter((x) => x.startsWith('r.')), t);
    const listening = bandFor(s, TAG_KEYS.filter((x) => x.startsWith('l.')), t);
    const writing = bandFor(s, TAG_KEYS.filter((x) => x.startsWith('w.')), t);
    const speaking = bandFor(s, TAG_KEYS.filter((x) => x.startsWith('s.')), t);
    const overall = roundIelts((reading + listening + writing + speaking) / 4);
    out.assessments.push([uid('assessment', s.key, date), s.id, kind, date, overall, reading, listening, writing, speaking, note]);
  }
}

// ------------------------------------------------------------------ SQL
export function wipeSql() {
  return `-- Remove the mock tenant (${MOCK_TENANT}) and its teacher login. Touches nothing else.
-- audit_log is append-only (FR-K03); its rows for THIS mock tenant are deleted with the trigger disabled
-- inside this transaction only (needs the table owner, e.g. the postgres role).
do $wipe$
begin
  if exists (select 1 from public.tenants where id = '${MOCK_TENANT}' and name not like '[MOCK]%') then
    raise exception 'tenant ${MOCK_TENANT} exists but is not a [MOCK] tenant: refusing to wipe';
  end if;
end $wipe$;
alter table public.audit_log disable trigger audit_log_append_only;
delete from public.students where tenant_id = '${MOCK_TENANT}';
delete from public.memberships where tenant_id = '${MOCK_TENANT}';
delete from public.audit_log where tenant_id = '${MOCK_TENANT}';
delete from public.tenants where id = '${MOCK_TENANT}';
alter table public.audit_log enable trigger audit_log_append_only;
delete from auth.users where id = '${MOCK_TEACHER}';
`;
}

/** The whole seed as one SQL script (one transaction). `schema` is the text of schema.sql. */
export function seedSql(schema) {
rows.length = 0;
emit(`-- GENERATED by supabase/mock/personalization/generate.mjs (seed ${SEED}). Do not edit by hand.
-- MOCK DATA ONLY: one tenant "[MOCK] Personalization eval" for evaluating a personalization framework.
-- Never run against a database with real users. Re-running replaces the mock tenant; nothing else is touched.
begin;
set local timezone = 'UTC';
`);
emit('-- ---------------------------------------------------------------- proposed personalization schema\n' + schema);
emit('-- ---------------------------------------------------------------- wipe the previous mock run\n' + wipeSql());
emit('-- ---------------------------------------------------------------- tenant, teacher, classes, students');
emit(`insert into auth.users (id, email, raw_user_meta_data) values ('${MOCK_TEACHER}', 'teacher@personalization-mock.invalid', '{"full_name":"[MOCK] Cô Thảo"}');`);
emit(`insert into public.tenants (id, name) values ('${MOCK_TENANT}', '[MOCK] Personalization eval');`);
emit(`insert into public.memberships (id, tenant_id, user_id, role_id) select '${uid('membership', 'teacher')}', '${MOCK_TENANT}', '${MOCK_TEACHER}', id from public.roles where key = 'owner' and tenant_id is null;`);
insert('public.classes', ['id', 'tenant_id', 'name', 'band_min', 'band_max', 'term', 'schedule', 'starts_on', 'lead_membership_id'],
  CLASSES.map((c) => [q(c.id), q(MOCK_TENANT), q(c.name), n(c.min), n(c.max), q('[MOCK] Khóa 11/2026'), j(c.schedule), q(WEEKS.E), q(uid('membership', 'teacher'))]));
insert('public.students', ['id', 'tenant_id', 'full_name', 'birth_year', 'adult_report_opt_in'],
  STUDENTS.map((s) => [q(s.id), q(MOCK_TENANT), q(s.name), n(s.by), b(false)]));
insert('public.enrollments', ['id', 'tenant_id', 'class_id', 'student_id', 'joined_on', 'left_on', 'status'],
  STUDENTS.map((s) => [q(uid('enrollment', s.key)), q(MOCK_TENANT), q(s.class.id), q(s.id), q(s.joined), q(s.leftOn), q(s.leftOn ? 'left' : 'active')]));
insert('public.teacher_notes', ['id', 'tenant_id', 'student_id', 'author_id', 'body', 'created_at'],
  STUDENTS.filter((s) => s.note).map((s) => [q(uid('note', s.key)), q(MOCK_TENANT), q(s.id), q(MOCK_TEACHER), q(s.note), q(ts(WEEKS[s.excusedWeek ?? 2], 21 * 60))]));

emit('-- ---------------------------------------------------------------- skill tags (global catalogue)');
emit(`insert into personalization.skill_tags (key, skill, label_en, label_vi) values\n  ` +
  C.TAGS.map(([k, sk, en, vi]) => `(${q(k)}, ${q(sk)}, ${q(en)}, ${q(vi)})`).join(',\n  ') +
  `\non conflict (key) do update set skill = excluded.skill, label_en = excluded.label_en, label_vi = excluded.label_vi;`);

emit('-- ---------------------------------------------------------------- challenges, tasks, questions');
insert('public.challenges', ['id', 'tenant_id', 'class_id', 'week_start', 'theme', 'status', 'release_mode', 'published_at', 'created_by', 'created_at'],
  out.challenges.map(([id, cl, ws, theme, pub]) => [q(id), q(MOCK_TENANT), q(cl), q(ws), q(theme), q('running'), q('all_at_publish'), q(pub), q(MOCK_TEACHER), q(pub)]));
insert('public.challenge_vocab', ['id', 'tenant_id', 'challenge_id', 'term', 'meaning', 'example', 'position'],
  out.vocab.map(([id, ch, term, meaning, ex, pos]) => [q(id), q(MOCK_TENANT), q(ch), q(term), q(meaning), q(ex), n(pos)]));
insert('public.tasks', ['id', 'tenant_id', 'challenge_id', 'task_date', 'skill', 'title', 'prompt', 'evidence_type', 'est_minutes', 'due_at', 'min_words', 'min_audio_seconds', 'position', 'released_at', 'max_attempts', 'answer_reveal', 'created_at'],
  out.tasks.map((t) => [q(t.id), q(MOCK_TENANT), q(t.ch), q(t.date), q(t.skill), q(t.title), q(t.prompt), q(t.ev), n(t.est), q(t.due), n(t.minWords), n(t.minAudio), n(t.pos), q(t.released), n(t.maxAttempts), q('after_due'), q(t.released)]));
insert('public.task_questions', ['id', 'tenant_id', 'task_id', 'position', 'kind', 'prompt', 'options', 'answer', 'word_limit', 'explanation', 'points'],
  out.questions.map((x) => [q(x.id), q(MOCK_TENANT), q(x.task), n(x.pos), q(x.kind), q(x.prompt), j(x.options), j(x.answer), n(x.kind === 'gap' ? x.wordLimit : null), q(x.explanation), n(x.points)]));

emit('-- ---------------------------------------------------------------- personalization: tags, entrance exam, variants');
insert('personalization.question_tags', ['tenant_id', 'question_id', 'tag', 'weight'], out.qtags.map(([qid, tg, w]) => [q(MOCK_TENANT), q(qid), q(tg), n(w)]));
insert('personalization.task_tags', ['tenant_id', 'task_id', 'tag'], out.ttags.map(([tid, tg]) => [q(MOCK_TENANT), q(tid), q(tg)]));
insert('personalization.entrance_exam_tasks', ['tenant_id', 'task_id', 'part'], out.entrance.map(([tid, p]) => [q(MOCK_TENANT), q(tid), q(p)]));
insert('personalization.variant_groups', ['id', 'tenant_id', 'class_id', 'week_start', 'skill', 'title'], out.groups.map(([id, cl, ws, sk, ti]) => [q(id), q(MOCK_TENANT), q(cl), q(ws), q(sk), q(ti)]));
insert('personalization.task_variants', ['tenant_id', 'task_id', 'group_id', 'level'], out.variants.map(([tid, g, lv]) => [q(MOCK_TENANT), q(tid), q(g), q(lv)]));
insert('personalization.variant_assignments', ['tenant_id', 'group_id', 'student_id', 'task_id', 'level', 'decided_by', 'reason', 'assigned_at'],
  out.assignments.map(([g, st, tid, lv, by, reason, at]) => [q(MOCK_TENANT), q(g), q(st), q(tid), q(lv), q(by), q(reason), q(at)]));

emit('-- ---------------------------------------------------------------- work: submissions, versions, grades');
insert('public.submissions', ['id', 'tenant_id', 'task_id', 'student_id', 'status', 'evidence_at', 'self_mark_note', 'late_reason', 'excused_by', 'created_at'],
  out.subs.map((x) => [q(x.id), q(MOCK_TENANT), q(x.task), q(x.student), q(x.status), q(x.evidence), q(x.note), q(x.reason), q(x.status === 'excused' ? MOCK_TEACHER : null), q(out.tasks.find((t) => t.id === x.task).released)]));
insert('public.submission_versions', ['id', 'tenant_id', 'submission_id', 'body_text', 'word_count', 'file_paths', 'audio_seconds', 'is_draft', 'created_at', 'answers', 'score', 'max_score'],
  out.versions.map((v) => [q(v.id), q(MOCK_TENANT), q(v.sub), q(v.body), n(v.words), v.files ? `array[${v.files.map(q).join(', ')}]` : `'{}'`, n(v.audio), b(v.draft), q(v.created), j(v.answers), n(v.score), n(v.max)]));
insert('public.grades', ['id', 'tenant_id', 'submission_id', 'criteria', 'overall', 'comment', 'graded_by', 'created_at', 'updated_at'],
  out.grades.map((g) => [q(g.id), q(MOCK_TENANT), q(g.sub), j(g.criteria), n(g.overall), q(g.comment), q(MOCK_TEACHER), q(g.at), q(g.at)]));
emit(`update public.submissions s set graded_at = g.created_at from public.grades g where g.submission_id = s.id and s.tenant_id = '${MOCK_TENANT}';`);

emit('-- ---------------------------------------------------------------- assessments (baseline + two mocks, BR-07)');
insert('public.assessments', ['id', 'tenant_id', 'student_id', 'kind', 'taken_on', 'overall', 'reading', 'listening', 'writing', 'speaking', 'note', 'created_by', 'created_at'],
  out.assessments.map(([id, st, kind, date, ov, r, l, w, sp, note]) => [q(id), q(MOCK_TENANT), q(st), q(kind), q(date), n(ov), n(r), n(l), n(w), n(sp), q(note), q(MOCK_TEACHER), q(ts(date, 12 * 60))]));

emit(`-- ---------------------------------------------------------------- freeze every week (BR-05, BR-10) and tidy up
select count(app.freeze_week('${MOCK_TENANT}', w)) as weeks_frozen from unnest(array[${WEEK_KEYS.map((k) => q(WEEKS[k]) + '::date').join(', ')}]) w;
-- Grading triggers queue "graded" notices (FR-F04); mock students have no login, so drop them.
delete from public.notifications where tenant_id = '${MOCK_TENANT}';
commit;
`);

return rows.join('\n\n');
}

export const wipeScript = () =>
  `-- GENERATED by generate.mjs. Removes the personalization mock data. The personalization schema itself stays;\n-- drop it with: drop schema personalization cascade;\nbegin;\n${wipeSql()}commit;\n`;

// ------------------------------------------------------------------ ground truth
const SKILL_GROUPS = { reading: 'r.', listening: 'l.', writing: 'w.', speaking: 's.', grammar: 'g.', vocabulary: 'v.' };
export const truth = {
  generated_by: 'supabase/mock/personalization/generate.mjs', seed: SEED, tenant_id: MOCK_TENANT,
  weeks: WEEKS, week_index: { E: 0, 1: 1, 2: 2, 3: 3, 4: 4 },
  model: {
    ability: 'theta[tag, t] = 1.1 * (base_band - 5.5) + severity[tag] + growth(trajectory, tag, t) + idiosyncrasy[tag] (sd 0.15)',
    severity: SEV,
    item: 'P(correct) = guess + (1 - guess - 0.02) * sigmoid(1.4 * (mean theta over item tags - b)), b = level offset (e -1, s 0, h +1) + kind offset + N(0, 0.25)',
    criterion_band: 'round_half(base_band + 0.65 * severity + 0.6 * growth + N(0, 0.22)), clamped 3..9',
    true_mastery: 'sigmoid(1.4 * theta): chance of answering a standard-difficulty single-tag item right, before guessing',
  },
  students: STUDENTS.map((s) => {
    const weak = Object.entries(s.weak).filter(([, v]) => v !== 'strong');
    const weakSkills = [...new Set(weak.map(([tg]) => Object.entries(SKILL_GROUPS).find(([, p]) => tg.startsWith(p))[0]))];
    const mastery = {};
    for (const tg of TAG_KEYS) mastery[tg] = WEEK_KEYS.map((wk) => r3(sigmoid(1.4 * theta(s, tg, tOf(wk)))));
    return {
      id: s.id, key: s.key, name: s.name, class: s.class.name, birth_year: s.by, base_band: s.B,
      weak_tags: weak.filter(([, v]) => v === 'weak').map(([tg]) => tg),
      mild_weak_tags: weak.filter(([, v]) => v === 'mild').map(([tg]) => tg),
      strong_tags: Object.entries(s.weak).filter(([, v]) => v === 'strong').map(([tg]) => tg),
      weak_skills: weakSkills,
      trajectory: s.traj, engagement: s.eng,
      flags: {
        control_no_weakness: !!s.control, cold_start_no_entrance_exam: !!s.joinsWeek, joined_on: s.joined,
        left_class_on: s.leftOn, excused_week: s.excusedWeek ? WEEKS[s.excusedWeek] : null, avoids_skill: s.avoids ?? null,
      },
      observed: { outcome_counts: gt[s.key].statusCounts, late_or_missed_reasons: gt[s.key].lateReasons },
      true_mastery_by_week: mastery,
    };
  }),
};
export const stats = { tasks: out.tasks.length, questions: out.questions.length, submissions: out.subs.length, versions: out.versions.length, grades: out.grades.length, assessments: out.assessments.length, assignments: out.assignments.length };
