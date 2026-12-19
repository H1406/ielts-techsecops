// DEMO data for the personalization impact analysis: a deterministic, made-up class used by the web app's demo
// mode and the API's in-memory server. Never used with real data. Three weeks with everyone on the standard
// version, then three weeks with easier / standard / harder levels chosen from the previous week's score.
import type { PaDataset, PaTask, PaWork, VariantLevel } from './personalization.ts';
import type { Skill, SubmissionStatus } from './submission.ts';
import { addDays, weekStartOf, type LocalDate } from './time.ts';

/** Small deterministic PRNG (mulberry32). */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Profile { ability: number; engagement: number; boost: number }

// ability: 0..1 chance-ish of a correct answer on a standard item; engagement: chance of doing a task on time;
// boost: how much engagement changes once the student gets work at their level.
const PROFILES: Profile[] = [
  { ability: 0.45, engagement: 0.45, boost: 0.35 },
  { ability: 0.7, engagement: 0.75, boost: 0.1 },
  { ability: 0.55, engagement: 0.5, boost: 0.25 },
  { ability: 0.85, engagement: 0.7, boost: 0.1 },
  { ability: 0.4, engagement: 0.35, boost: 0.3 },
  { ability: 0.65, engagement: 0.8, boost: -0.1 },
  { ability: 0.6, engagement: 0.6, boost: 0.2 },
  { ability: 0.5, engagement: 0.55, boost: 0 },
];

const LEVEL_SHIFT: Record<VariantLevel, number> = { easier: 0.2, standard: 0, harder: -0.15 };
const levelFor = (pct: number): VariantLevel => (pct < 55 ? 'easier' : pct >= 85 ? 'harder' : 'standard');

const iso = (date: LocalDate, hhmm: string) => {
  // Demo only: tenant time Asia/Ho_Chi_Minh is UTC+7 all year.
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMinutes(h * 60 + m - 7 * 60);
  return d.toISOString();
};

export function demoPersonalizationDataset(input: {
  classId: string; className: string; today: LocalDate; students: { id: string; name: string }[]; seed?: number;
}): PaDataset {
  const rand = prng(input.seed ?? 20261218);
  const thisWeek = weekStartOf(input.today);
  const weeks = Array.from({ length: 6 }, (_, i) => addDays(thisWeek, -7 * (6 - i)));
  const startIdx = 3;
  const tasks: PaTask[] = [];
  const work: PaWork[] = [];
  const assignments: PaDataset['assignments'] = [];
  const lastPct = new Map<string, number>();

  const doTask = (studentIdx: number, wk: number): { status: SubmissionStatus; offsetMin: number | null } => {
    const p = PROFILES[studentIdx % PROFILES.length];
    const eng = Math.min(0.97, Math.max(0.1, p.engagement + (wk >= startIdx ? p.boost * Math.min(1, (wk - startIdx + 1) / 2) : 0)));
    const r = rand();
    if (r < eng) return { status: 'submitted', offsetMin: -60 - Math.floor(rand() * 600) };
    if (r < eng + (1 - eng) * 0.3) return { status: 'late', offsetMin: 60 + Math.floor(rand() * 2000) };
    return { status: 'missed', offsetMin: null };
  };

  weeks.forEach((ws, wk) => {
    // Writing (graded band), Mon
    const wDate = ws;
    const writing: PaTask = { id: `demo-pa-${wk}-w`, weekStart: ws, taskDate: wDate, dueAt: iso(wDate, '23:59'), skill: 'writing', diagnostic: false, groupId: null, level: null };
    tasks.push(writing);
    // Quizzes Tue (vocabulary), Thu (reading), Fri (listening): levels from the start week
    const quizzes: { skill: Skill; dow: number }[] = [{ skill: 'vocabulary', dow: 2 }, { skill: 'reading', dow: 4 }, { skill: 'listening', dow: 5 }];
    const groups = quizzes.map((q) => {
      const date = addDays(ws, q.dow - 1);
      const groupId = `demo-pa-g-${wk}-${q.skill}`;
      const levels: VariantLevel[] = wk >= startIdx ? ['easier', 'standard', 'harder'] : ['standard'];
      const byLevel = Object.fromEntries(levels.map((lv) => {
        const t: PaTask = { id: `demo-pa-${wk}-${q.skill}-${lv}`, weekStart: ws, taskDate: date, dueAt: iso(date, '23:59'), skill: q.skill, diagnostic: false, groupId, level: lv };
        tasks.push(t);
        return [lv, t];
      })) as Partial<Record<VariantLevel, PaTask>>;
      return { skill: q.skill, byLevel };
    });
    // Self-study, Sat
    const sDate = addDays(ws, 5);
    const self: PaTask = { id: `demo-pa-${wk}-s`, weekStart: ws, taskDate: sDate, dueAt: iso(sDate, '23:59'), skill: 'self_study', diagnostic: false, groupId: null, level: null };
    tasks.push(self);

    input.students.forEach((st, i) => {
      const p = PROFILES[i % PROFILES.length];
      const growth = wk >= startIdx ? 0.03 * (wk - startIdx + 1) * (p.boost > 0 ? 1 : 0.3) : 0;
      // Writing
      const w = doTask(i, wk);
      const wAt = w.offsetMin == null ? null : new Date(new Date(writing.dueAt).getTime() + w.offsetMin * 60_000).toISOString();
      const band = w.offsetMin == null ? null : Math.round((4.5 + p.ability * 3 + growth * 6 + (rand() - 0.5) * 0.6) * 2) / 2;
      work.push({ taskId: writing.id, studentId: st.id, status: w.offsetMin == null ? 'missed' : 'graded', evidenceAt: wAt, scorePct: null, band });
      // Quizzes
      for (const g of groups) {
        const key = `${st.id}:${g.skill}`;
        const level: VariantLevel = wk >= startIdx ? levelFor(lastPct.get(key) ?? 70) : 'standard';
        const t = g.byLevel[level]!;
        assignments.push({ taskId: t.id, studentId: st.id, level });
        const q = doTask(i, wk);
        if (q.offsetMin == null) { work.push({ taskId: t.id, studentId: st.id, status: 'missed', evidenceAt: null, scorePct: null, band: null }); continue; }
        const pctRaw = 100 * Math.min(0.98, Math.max(0.1, p.ability + LEVEL_SHIFT[level] + growth + (rand() - 0.5) * 0.2));
        const score = Math.round(pctRaw);
        lastPct.set(key, level === 'standard' ? score : score - LEVEL_SHIFT[level] * 100);
        work.push({ taskId: t.id, studentId: st.id, status: q.status, evidenceAt: new Date(new Date(t.dueAt).getTime() + q.offsetMin * 60_000).toISOString(), scorePct: score, band: null });
      }
      // Self-study
      const s = doTask(i, wk);
      work.push({ taskId: self.id, studentId: st.id, status: s.offsetMin == null ? 'missed' : 'self_marked', evidenceAt: s.offsetMin == null ? null : new Date(new Date(self.dueAt).getTime() - 3_600_000).toISOString(), scorePct: null, band: null });
    });
  });

  const assessments: PaDataset['assessments'] = input.students.flatMap((st, i) => {
    const p = PROFILES[i % PROFILES.length];
    const base = Math.round((4.5 + p.ability * 3) * 2) / 2;
    return [
      { studentId: st.id, kind: 'baseline' as const, takenOn: addDays(weeks[0], -2), overall: base },
      { studentId: st.id, kind: 'mock' as const, takenOn: addDays(weeks[2], 5), overall: base },
      { studentId: st.id, kind: 'mock' as const, takenOn: addDays(weeks[5], 5), overall: Math.min(9, base + (p.boost > 0.12 ? 0.5 : 0)) },
    ];
  });

  return {
    classId: input.classId, className: input.className, asOf: iso(addDays(thisWeek, 0), '00:00'),
    students: input.students.map((s) => ({ ...s, joinedOn: addDays(weeks[0], -7), leftOn: null })),
    tasks, work, assignments, assessments,
  };
}
