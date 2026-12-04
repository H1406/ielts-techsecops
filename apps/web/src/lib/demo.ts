// Demo mode (no Supabase env): an in-memory store that mirrors the shapes the real API returns, so every
// screen — calendars, submitting, grading, authoring, reports — can be tried without a backend.
// State lives for the browser tab only. Nothing here is used when Supabase is configured.
import {
  addDays, classifySubmission, completionStats, countWords, criteriaOverall, cutoffInstant, defaultDueAt,
  isCompleted, progressOf, renderReportVi, resolveSettings, weekFigures, zonedToInstant,
  type AnswerReveal, type LateReason, type Question, type ReportData, type SubmissionStatus, type TenantSettings,
} from '@domain/mod.ts';
import { currentWeek } from './dates.ts';
import type {
  CalendarTask, ChallengePayload, ClassCalendar, ClassDetail, ClassInput, ClassSummary, GradeView, GradingItem,
  GradingSubmission, GuardianRecord, GuardianReport, ReportReviewRow, StudentProfile, StudentRecord, StudentWeek,
  StoredMedia, SubmissionVersion, TaskDetail, TaskItem, TeacherDashboard, TemplateSummary,
} from './types.ts';

// ------------------------------------------------------------------ seed

export interface DTask extends CalendarTask {
  prompt: string; minWords: number | null; minAudioSeconds: number | null; classId: string; weekStart: string;
  /** Web homework (FR-HW): set on tasks created from the homework page. Undefined = seeded challenge task. */
  questions?: Question[]; maxAttempts?: number | null; answerReveal?: AnswerReveal; promptMedia?: StoredMedia[]; releasedAt?: string | null;
}
interface DChallenge { classId: string; weekStart: string; theme: string; vocab: ChallengePayload['vocab']; tasks: DTask[] }
interface DSub { status: SubmissionStatus; evidenceAt: string | null; lateReason: LateReason | null; versions: SubmissionVersion[]; grade: GradeView | null }
interface DStudent extends StudentRecord { classId: string | null }
interface DAssessment { id: string; studentId: string; kind: 'baseline' | 'mock' | 'real_exam'; takenOn: string; overall: number | null; reading: number | null; listening: number | null; writing: number | null; speaking: number | null }

const PATTERN: Omit<ChallengePayload['tasks'][number], never>[] = [
  { dayOffset: 0, skill: 'vocabulary', evidenceType: 'self_mark', title: 'Vocabulary: Environment (20 từ)', prompt: 'Learn the 20 words in this week\'s list and write one example sentence for five of them.', estMinutes: 20, dueTime: '23:59', minWords: null, minAudioSeconds: null },
  { dayOffset: 0, skill: 'writing', evidenceType: 'text_or_photo', title: 'Writing Task 2: Public transport', prompt: 'Some people think governments should spend more on public transport than on roads. To what extent do you agree?', estMinutes: 40, dueTime: '23:59', minWords: 250, minAudioSeconds: null },
  { dayOffset: 1, skill: 'speaking', evidenceType: 'audio', title: 'Speaking Part 2: A place you visited', prompt: 'Describe a place you visited that has a lot of trees. You should say where it is, when you went, what you did there, and explain how you felt.', estMinutes: 15, dueTime: '23:59', minWords: null, minAudioSeconds: 60 },
  { dayOffset: 2, skill: 'self_study', evidenceType: 'self_mark', title: 'Vocabulary review + collocations', prompt: 'Review this week\'s words with flashcards. Note 5 collocations.', estMinutes: 30, dueTime: '23:59', minWords: null, minAudioSeconds: null },
  { dayOffset: 3, skill: 'writing', evidenceType: 'text_or_photo', title: 'Writing Task 1: Line graph', prompt: 'The graph shows the use of three types of transport in a city between 1990 and 2020. Summarise the information.', estMinutes: 35, dueTime: '23:59', minWords: 150, minAudioSeconds: null },
  { dayOffset: 4, skill: 'speaking', evidenceType: 'audio', title: 'Speaking Part 3: Environment', prompt: 'What can individuals do to protect the environment? Is it the responsibility of governments or individuals?', estMinutes: 20, dueTime: '23:59', minWords: null, minAudioSeconds: null },
];
const THEMES = ['Environment & Transport', 'Education', 'Technology', 'Health'];
const SAMPLE_ESSAY = 'In many cities, traffic congestion has become a serious problem. Some people argue that governments should invest more in public transport than in building new roads. I completely agree with this view for two main reasons. First, buses and trains can carry far more people than private cars, so they use road space more efficiently. Second, public transport produces less pollution per passenger, which improves air quality.';

let S: TenantSettings = resolveSettings(null);
const ids = { n: 0 };
const newId = (p: string) => `${p}-${++ids.n}`;

interface DClass { id: string; name: string; bandMin: number | null; bandMax: number | null; term: string | null; archived: boolean }
const store = {
  tenantName: 'Lớp IELTS cô Linh',
  classes: <DClass[]>[
    { id: 'c1', name: 'IELTS 5.5 → 6.5 (T3–T5)', bandMin: 5.5, bandMax: 6.5, term: 'Khóa 12/2026', archived: false },
    { id: 'c2', name: 'IELTS 6.0 → 7.0 (T7)', bandMin: 6, bandMax: 7, term: 'Khóa 12/2026', archived: false },
  ],
  students: [] as DStudent[],
  challenges: new Map<string, DChallenge>(),
  subs: new Map<string, DSub>(),
  assessments: [] as DAssessment[],
  notes: [] as { id: string; studentId: string; body: string; createdAt: string }[],
  guardians: [] as (GuardianRecord & { studentId: string })[],
  templates: [] as TemplateSummary[],
  reports: new Map<string, ReportReviewRow>(),
};

const NAMES: Record<string, string[]> = {
  c1: ['Nguyễn Văn Minh', 'Lê Quốc Bảo', 'Phạm Thu Trang', 'Đỗ Gia Huy', 'Vũ Khánh Linh'],
  c2: ['Trần Thị Hoa', 'Hoàng Đức Anh', 'Bùi Ngọc Mai', 'Đặng Minh Khôi'],
};
for (const [classId, names] of Object.entries(NAMES)) {
  names.forEach((fullName, i) => store.students.push({
    id: `${classId}-s${i}`, classId, fullName, birthYear: 2008 + (i % 3), email: null, phone: null, activated: i !== 4,
  }));
}
/** The student you play in demo mode. */
export const DEMO_STUDENT_ID = 'c1-s0';

store.students.forEach((s, i) => {
  if (i % 4 === 3) return; // BR-07: some students have no baseline yet
  const base = 5 + (i % 3) * 0.5;
  store.assessments.push({ id: newId('as'), studentId: s.id, kind: 'baseline', takenOn: addDays(currentWeek().weekStart, -28), overall: base, reading: base, listening: base + 0.5, writing: base - 0.5, speaking: base });
  if (i % 2 === 0) store.assessments.push({ id: newId('as'), studentId: s.id, kind: 'mock', takenOn: addDays(currentWeek().weekStart, -3), overall: base + 0.5, reading: base + 0.5, listening: base + 0.5, writing: base, speaking: base + 0.5 });
});
store.guardians.push({ linkId: 'gl1', guardianId: 'g1', studentId: DEMO_STUDENT_ID, fullName: 'Nguyễn Thị Lan', phone: '+84912000111', email: null, relationship: 'Mẹ', consentAt: new Date().toISOString() });
store.templates.push({ id: 'tpl1', name: 'Tuần chuẩn 6 nhiệm vụ', payload: { theme: 'Environment & Transport', vocab: [{ term: 'emission', meaning: 'khí thải', example: 'Car emissions pollute the air.' }], tasks: PATTERN } });

const chKey = (classId: string, weekStart: string) => `${classId}|${weekStart}`;
const subKey = (taskId: string, studentId: string) => `${taskId}|${studentId}`;

function makeTasks(classId: string, weekStart: string, tasks: ChallengePayload['tasks'], idPrefix: string): DTask[] {
  return tasks.map((t, j) => {
    const taskDate = addDays(weekStart, t.dayOffset);
    return {
      id: `${idPrefix}-t${j + 1}`, classId, weekStart, taskDate, skill: t.skill, title: t.title, prompt: t.prompt,
      evidenceType: t.evidenceType, estMinutes: t.estMinutes, minWords: t.minWords, minAudioSeconds: t.minAudioSeconds,
      dueAt: (t.dueTime === S.defaultDueTime ? defaultDueAt(taskDate, S) : zonedToInstant(taskDate, t.dueTime, S.timezone)).toISOString(),
    };
  });
}

// Current week and the three before it are pre-filled for both classes.
for (const c of store.classes) {
  for (let w = 0; w < 4; w++) {
    const weekStart = addDays(currentWeek().weekStart, -7 * w);
    store.challenges.set(chKey(c.id, weekStart), {
      classId: c.id, weekStart, theme: THEMES[w], vocab: [], tasks: makeTasks(c.id, weekStart, PATTERN, `${c.id}-${weekStart}`),
    });
  }
}

/** Plausible seeded status: past days mostly done, today mixed, future not started; closed weeks have no open work. */
function seedStatus(seed: number, t: DTask): SubmissionStatus {
  const { today } = currentWeek();
  const weekClosed = Date.now() >= cutoffInstant(t.weekStart, S).getTime();
  if (t.taskDate > today) return 'not_started';
  if (t.taskDate === today) return (['in_progress', 'submitted', 'not_started'] as const)[seed % 3];
  const s = (['submitted', 'graded', 'late', 'missed', 'submitted', 'graded', 'not_started'] as const)[seed % 7];
  if (t.evidenceType === 'self_mark' && s !== 'missed' && s !== 'not_started') return 'self_marked';
  if (s === 'graded' && t.evidenceType === 'self_mark') return 'self_marked';
  if (weekClosed && s === 'not_started') return 'missed';
  if (!weekClosed && s === 'missed') return 'not_started'; // BR-05: nothing is missed before the cutoff
  return s;
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function sub(t: DTask, studentId: string): DSub {
  const key = subKey(t.id, studentId);
  let s = store.subs.get(key);
  if (s) return s;
  const status = seedStatus(hash(key), t);
  const due = new Date(t.dueAt).getTime();
  const evidenceAt = status === 'submitted' || status === 'graded' || status === 'self_marked' ? new Date(due - 3 * 3600e3).toISOString()
    : status === 'late' ? new Date(due + 5 * 3600e3).toISOString() : null;
  const versions: SubmissionVersion[] = [];
  if (evidenceAt && t.skill === 'writing') versions.push({ createdAt: evidenceAt, bodyText: SAMPLE_ESSAY, wordCount: countWords(SAMPLE_ESSAY), files: [], audioSeconds: null, isDraft: false });
  if (evidenceAt && t.skill === 'speaking') versions.push({ createdAt: evidenceAt, bodyText: null, wordCount: null, files: ['demo-recording.webm'], audioSeconds: 95, isDraft: false });
  if (status === 'in_progress' && t.skill === 'writing') versions.push({ createdAt: new Date().toISOString(), bodyText: SAMPLE_ESSAY.slice(0, 120), wordCount: countWords(SAMPLE_ESSAY.slice(0, 120)), files: [], audioSeconds: null, isDraft: true });
  const grade: GradeView | null = status === 'graded'
    ? { overall: 6, criteria: t.skill === 'writing' ? { TA: 6, CC: 6, LR: 6, GRA: 5.5 } : { FC: 6, LR: 6, GRA: 5.5, P: 6.5 }, comment: 'Good ideas; work on complex sentences.' }
    : null;
  s = { status, evidenceAt, lateReason: status === 'late' ? 'busy_exam' : null, versions, grade };
  store.subs.set(key, s);
  return s;
}

const activeClasses = () => store.classes.filter((c) => !c.archived);
const studentsOf = (classId: string) => store.students.filter((s) => s.classId === classId);
const tasksOf = (classId: string, weekStart: string) => store.challenges.get(chKey(classId, weekStart))?.tasks ?? [];
const allTasks = () => [...store.challenges.values()].flatMap((c) => c.tasks);
const findTask = (id: string) => allTasks().find((t) => t.id === id);
const pub = (t: DTask): CalendarTask => ({ id: t.id, title: t.title, skill: t.skill, taskDate: t.taskDate, dueAt: t.dueAt, estMinutes: t.estMinutes, evidenceType: t.evidenceType });

function studentPct(classId: string, studentId: string, weekStart: string, today: string) {
  return weekFigures(tasksOf(classId, weekStart).map((t) => ({ ...t, ...sub(t, studentId) })), today).completionPct;
}
const avg = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
};

function summary(c: (typeof store.classes)[number]): ClassSummary {
  const { today, weekStart } = currentWeek();
  const st = studentsOf(c.id);
  return { id: c.id, name: c.name, bandMin: c.bandMin, bandMax: c.bandMax, term: c.term, studentCount: st.length,
    completionPct: avg(st.map((s) => studentPct(c.id, s.id, weekStart, today))) };
}

// ------------------------------------------------------------------ teacher views

export function demoDashboard(): TeacherDashboard {
  const { today, weekStart, days } = currentWeek();
  const grids = activeClasses().map((c) => ({
    classId: c.id, className: c.name, days,
    rows: studentsOf(c.id).map((s) => ({
      studentId: s.id, name: s.fullName, completionPct: studentPct(c.id, s.id, weekStart, today),
      cells: days.map((date) => ({ date, statuses: tasksOf(c.id, weekStart).filter((t) => t.taskDate === date).map((t) => sub(t, s.id).status) })),
    })),
  }));
  return {
    weekStart,
    classes: activeClasses().map(summary),
    grids,
    alerts: [
      { id: 'a1', studentId: 'c1-s3', studentName: 'Đỗ Gia Huy', className: store.classes[0].name, kind: 'consecutive_missed',
        detail: { days: [addDays(weekStart, 0), addDays(weekStart, 1)] }, createdAt: new Date().toISOString(), digested: true },
      { id: 'a2', studentId: 'c2-s3', studentName: 'Đặng Minh Khôi', className: store.classes[1].name, kind: 'low_completion',
        detail: { completed: 2, assignable: 5 }, createdAt: new Date().toISOString(), digested: false },
    ],
    pendingGrading: demoGradingQueue().length,
  };
}

export function demoClasses(): ClassSummary[] { return activeClasses().map(summary); }

export function demoClassCalendar(classId: string, weekStart: string): ClassCalendar | null {
  const c = store.classes.find((x) => x.id === classId);
  if (!c) return null;
  const ch = store.challenges.get(chKey(classId, weekStart));
  const tasks = ch?.tasks ?? [];
  return {
    classId, className: c.name, weekStart, theme: ch?.theme ?? null, tasks: tasks.map(pub),
    rows: studentsOf(classId).map((s) => ({
      studentId: s.id, name: s.fullName,
      byTask: Object.fromEntries(tasks.map((t) => { const x = sub(t, s.id); return [t.id, { status: x.status, evidenceAt: x.evidenceAt }]; })),
    })),
  };
}

export function demoClassDetail(id: string): ClassDetail | null {
  const c = store.classes.find((x) => x.id === id);
  if (!c) return null;
  const { today, weekStart } = currentWeek();
  const ch = store.challenges.get(chKey(id, weekStart));
  return {
    summary: summary(c),
    roster: studentsOf(id).map((s) => {
      const p = progressOf(store.assessments.filter((a) => a.studentId === s.id));
      return { studentId: s.id, name: s.fullName, completionPct: studentPct(id, s.id, weekStart, today), baselineOverall: p?.baseline.overall ?? null, progressOverall: p?.delta.overall ?? null };
    }),
    challenge: ch ? { theme: ch.theme, weekStart, tasks: ch.tasks.map(pub) } : null,
  };
}

export function demoCreateClass(input: ClassInput): string {
  const id = newId('c');
  store.classes.push({ id, ...input, archived: false });
  return id;
}
export function demoUpdateClass(id: string, input: ClassInput) {
  const c = store.classes.find((x) => x.id === id);
  if (c) Object.assign(c, input);
}
export function demoArchiveClass(id: string) {
  const c = store.classes.find((x) => x.id === id);
  if (c) c.archived = true;
}

export function demoAddStudents(classId: string, rows: Omit<StudentRecord, 'id' | 'activated'>[]): number {
  for (const r of rows) store.students.push({ id: newId('s'), classId, activated: false, ...r });
  return rows.length;
}

export function demoStudentProfile(studentId: string): StudentProfile | null {
  const s = store.students.find((x) => x.id === studentId);
  if (!s) return null;
  return {
    student: s,
    assessments: store.assessments.filter((a) => a.studentId === studentId).sort((a, b) => a.takenOn.localeCompare(b.takenOn)),
    notes: store.notes.filter((n) => n.studentId === studentId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    guardians: store.guardians.filter((g) => g.studentId === studentId),
  };
}
export function demoAddAssessment(studentId: string, a: Omit<DAssessment, 'id' | 'studentId'>) {
  store.assessments.push({ id: newId('as'), studentId, ...a });
}
export function demoAddNote(studentId: string, body: string) {
  store.notes.push({ id: newId('n'), studentId, body, createdAt: new Date().toISOString() });
}
export function demoAddGuardian(studentId: string, g: { fullName: string; phone: string | null; email: string | null; relationship: string | null }) {
  if (store.guardians.filter((x) => x.studentId === studentId).length >= 2) throw new Error('max_guardians');
  store.guardians.push({ linkId: newId('gl'), guardianId: newId('g'), studentId, consentAt: null, ...g });
}

// ------------------------------------------------------------------ grading (FR-F)

const className = (id: string) => store.classes.find((c) => c.id === id)?.name ?? '';

export function demoGradingQueue(): GradingItem[] {
  const out: GradingItem[] = [];
  for (const t of allTasks()) {
    if (t.skill !== 'writing' && t.skill !== 'speaking') continue;
    for (const s of studentsOf(t.classId)) {
      const x = sub(t, s.id);
      if (x.status !== 'submitted' && x.status !== 'late') continue;
      out.push({ submissionId: subKey(t.id, s.id), studentName: s.fullName, classId: t.classId, className: className(t.classId),
        taskTitle: t.title, skill: t.skill, taskDate: t.taskDate, status: x.status, evidenceAt: x.evidenceAt });
    }
  }
  return out.sort((a, b) => (a.evidenceAt ?? '').localeCompare(b.evidenceAt ?? ''));
}

export function demoGradingSubmission(submissionId: string): GradingSubmission | null {
  const item = demoGradingQueue().find((i) => i.submissionId === submissionId);
  if (!item) return null;
  const [taskId, studentId] = submissionId.split('|');
  const t = findTask(taskId)!;
  const v = sub(t, studentId).versions.filter((x) => !x.isDraft);
  const last = v[v.length - 1];
  return {
    item, prompt: t.prompt, bodyText: last?.bodyText ?? null, wordCount: last?.wordCount ?? null,
    files: (last?.files ?? []).map((name) => ({ name, url: '', kind: name.endsWith('.webm') || name.endsWith('.mp3') || name.endsWith('.m4a') ? 'audio' as const : 'image' as const })),
    audioSeconds: last?.audioSeconds ?? null, versionCount: v.length,
  };
}

export function demoSaveGrade(submissionId: string, g: GradeView) {
  const [taskId, studentId] = submissionId.split('|');
  const t = findTask(taskId);
  if (!t) throw new Error('not_found');
  const x = sub(t, studentId);
  if (g.criteria) g = { ...g, overall: criteriaOverall(t.skill as 'writing' | 'speaking', g.criteria) };
  x.grade = g;
  x.status = 'graded';
}

// ------------------------------------------------------------------ student views (FR-D)

const me = () => store.students.find((s) => s.id === DEMO_STUDENT_ID)!;

export function demoStudentWeek(weekStart = currentWeek().weekStart): StudentWeek {
  const { today } = currentWeek();
  // Tasks appear once their week has started (mirrors release at publish; daily release hides later days).
  const tasks: TaskItem[] = (weekStart <= today ? tasksOf(me().classId!, weekStart) : [])
    .filter((t) => t.releasedAt !== null) // homework not yet opened stays hidden (FR-C04)
    .map((t) => { const x = sub(t, DEMO_STUDENT_ID); return { ...pub(t), status: x.status, evidenceAt: x.evidenceAt }; });
  return { studentName: 'Minh', today, weekStart, tasks };
}

export function demoTaskDetail(taskId: string): TaskDetail | null {
  const t = findTask(taskId);
  if (!t || t.classId !== me().classId || t.releasedAt === null) return null; // BR-06: only own class tasks
  const x = sub(t, DEMO_STUDENT_ID);
  const drafts = x.versions.filter((v) => v.isDraft);
  return {
    task: { ...pub(t), status: x.status, evidenceAt: x.evidenceAt, prompt: t.prompt, minWords: t.minWords, minAudioSeconds: t.minAudioSeconds,
      promptMedia: (t.promptMedia ?? []).map((m) => (m.type === 'image' ? { type: 'image' as const, path: m.path, url: demoImages.get(m.path) ?? m.path } : m)) },
    weekStart: t.weekStart, submissionId: subKey(t.id, DEMO_STUDENT_ID),
    draftText: drafts[drafts.length - 1]?.bodyText ?? x.versions.filter((v) => !v.isDraft).at(-1)?.bodyText ?? '',
    lateReason: x.lateReason, versions: x.versions.filter((v) => !v.isDraft), grade: x.grade,
  };
}

export function demoSaveDraft(taskId: string, body: string) {
  const t = findTask(taskId)!;
  const x = sub(t, DEMO_STUDENT_ID);
  x.versions.push({ createdAt: new Date().toISOString(), bodyText: body, wordCount: countWords(body), files: [], audioSeconds: null, isDraft: true });
  if (x.status === 'not_started') x.status = 'in_progress';
}

/** Mirrors public.submit_work: BR-04 evidence was checked by the caller; BR-05 / FR-D05 classification here. */
export function demoSubmit(taskId: string, ev: { body: string | null; files: string[]; audioSeconds: number | null }): SubmissionStatus {
  const t = findTask(taskId)!;
  const x = sub(t, DEMO_STUDENT_ID);
  if (x.status === 'graded' || x.status === 'excused') throw new Error('closed');
  const now = new Date();
  x.versions.push({ createdAt: now.toISOString(), bodyText: ev.body, wordCount: ev.body ? countWords(ev.body) : null, files: ev.files, audioSeconds: ev.audioSeconds, isDraft: false });
  const status = classifySubmission({ current: x.status, evidenceType: t.evidenceType, now, dueAt: new Date(t.dueAt), cutoffAt: cutoffInstant(t.weekStart, S) });
  if (!x.evidenceAt && status !== 'missed') x.evidenceAt = now.toISOString();
  x.status = status;
  return status;
}

export function demoSetLateReason(taskId: string, reason: LateReason) {
  const x = sub(findTask(taskId)!, DEMO_STUDENT_ID);
  if (x.status === 'late' || x.status === 'missed') x.lateReason = reason;
}

// ------------------------------------------------------------------ authoring (FR-C)

export function demoChallenge(classId: string, weekStart: string): ChallengePayload | null {
  const ch = store.challenges.get(chKey(classId, weekStart));
  if (!ch) return null;
  return {
    theme: ch.theme, vocab: ch.vocab,
    tasks: ch.tasks.map((t) => ({
      dayOffset: (new Date(`${t.taskDate}T00:00:00Z`).getTime() - new Date(`${weekStart}T00:00:00Z`).getTime()) / 864e5,
      skill: t.skill, evidenceType: t.evidenceType, title: t.title, prompt: t.prompt, estMinutes: t.estMinutes,
      dueTime: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: S.timezone }).format(new Date(t.dueAt)),
      minWords: t.minWords, minAudioSeconds: t.minAudioSeconds,
    })),
  };
}

export function demoSaveChallenge(classIds: string[], weekStart: string, p: ChallengePayload) {
  for (const classId of classIds) {
    store.challenges.set(chKey(classId, weekStart), {
      classId, weekStart, theme: p.theme, vocab: p.vocab, tasks: makeTasks(classId, weekStart, p.tasks, newId(`${classId}-${weekStart}`)),
    });
  }
}

export const demoTemplates = (): TemplateSummary[] => [...store.templates];
export function demoSaveTemplate(name: string, payload: ChallengePayload) {
  store.templates.push({ id: newId('tpl'), name, payload });
}

// ------------------------------------------------------------------ weekly reports (FR-H04)

function reportFor(studentId: string, classId: string, weekStart: string): ReportData {
  const s = store.students.find((x) => x.id === studentId)!;
  const trendWeeks = [-3, -2, -1, 0].map((d) => addDays(weekStart, 7 * d));
  const fig = (w: string) => completionStats(tasksOf(classId, w).map((t) => {
    const x = sub(t, studentId);
    return { status: x.status, dueAt: new Date(t.dueAt), evidenceAt: x.evidenceAt ? new Date(x.evidenceAt) : null };
  }));
  const f = fig(weekStart);
  const bySkill: ReportData['bySkill'] = {};
  for (const t of tasksOf(classId, weekStart)) {
    const b = (bySkill[t.skill] ??= { done: 0, assigned: 0 });
    const st = sub(t, studentId).status;
    if (st === 'excused') continue;
    b.assigned++;
    if (isCompleted(st)) b.done++;
  }
  return {
    studentName: s.fullName, weekStart, completionPct: f.completionPct, onTimePct: f.onTimePct, completed: f.completed, assignable: f.assigned - f.excused,
    bySkill, trend: trendWeeks.map((w) => ({ weekStart: w, completionPct: fig(w).completionPct })),
    gradedThisWeek: tasksOf(classId, weekStart).filter((t) => sub(t, studentId).grade).map((t) => ({ title: t.title, overall: sub(t, studentId).grade!.overall })),
    gradedSinceLastReport: [],
    missedTitles: tasksOf(classId, weekStart).filter((t) => sub(t, studentId).status === 'missed').map((t) => t.title),
  };
}

export function demoReports(weekStart: string): ReportReviewRow[] {
  for (const s of store.students) {
    if (!s.classId) continue;
    const key = `${s.id}|${weekStart}`;
    if (store.reports.has(key) || tasksOf(s.classId, weekStart).length === 0) continue;
    store.reports.set(key, { id: key, studentId: s.id, studentName: s.fullName, classNames: [className(s.classId)], weekStart, status: 'draft', teacherNote: null, data: reportFor(s.id, s.classId, weekStart) });
  }
  return [...store.reports.values()].filter((r) => r.weekStart === weekStart);
}

export function demoUpdateReport(id: string, patch: { status?: ReportReviewRow['status']; teacherNote?: string | null }) {
  const r = store.reports.get(id);
  if (!r) throw new Error('not_found');
  if (r.status === 'sent') throw new Error('immutable'); // BR-12
  Object.assign(r, patch);
}

/** FR-H04 send one: approve + mark sent; a guardian with consent gets a (pretend) Zalo delivery. */
const demoDeliveryRows = new Map<string, { id: string; reportId: string; guardianLinkId: string | null; status: 'sent' | 'failed'; attempts: number }>();
export function demoSendReportNow(id: string): { enqueued: number } {
  const r = store.reports.get(id);
  if (!r) throw Object.assign(new Error('not_found'), { code: 'not_found' });
  if (r.status === 'sent') throw Object.assign(new Error('already_sent'), { code: 'already_sent' });
  r.status = 'sent';
  const links = store.guardians.filter((g) => g.studentId === r.studentId && g.consentAt);
  for (const g of links) demoDeliveryRows.set(`${id}|${g.linkId}`, { id: `d-${id}-${g.linkId}`, reportId: id, guardianLinkId: g.linkId, status: 'sent', attempts: 1 });
  return { enqueued: links.length };
}
export function demoDeliveries(weekStart: string) {
  const ids = new Set(demoReports(weekStart).map((r) => r.id));
  return [...demoDeliveryRows.values()].filter((d) => ids.has(d.reportId));
}
export function demoRetryDelivery(id: string) {
  for (const d of demoDeliveryRows.values()) if (d.id === id && d.status === 'failed') { d.status = 'sent'; d.attempts++; }
}

/** FR-K02: remove the student and everything tied to them. */
export function demoDeleteStudent(id: string): { filesDeleted: number; backupsExpireAt: string } {
  if (!store.students.some((s) => s.id === id)) throw Object.assign(new Error('not_found'), { code: 'not_found' });
  store.students = store.students.filter((s) => s.id !== id);
  for (const k of [...store.subs.keys()]) if (k.endsWith(`|${id}`)) store.subs.delete(k);
  for (const [k, r] of store.reports) if (r.studentId === id) store.reports.delete(k);
  store.assessments = store.assessments.filter((a) => a.studentId !== id);
  store.notes = store.notes.filter((n) => n.studentId !== id);
  store.guardians = store.guardians.filter((g) => g.studentId !== id);
  return { filesDeleted: 0, backupsExpireAt: new Date(Date.now() + 30 * 86_400_000).toISOString() };
}

// ------------------------------------------------------------------ guardian report (FR-A03)

export function demoGuardianReport(token: string): GuardianReport | null {
  if (token !== 'demo') return null;
  const prevWeek = addDays(currentWeek().weekStart, -7);
  const data: ReportData = {
    studentName: 'Nguyễn Văn Minh',
    weekStart: prevWeek,
    completionPct: 83, onTimePct: 67, completed: 5, assignable: 6,
    bySkill: { writing: { done: 2, assigned: 2 }, speaking: { done: 1, assigned: 2 }, vocabulary: { done: 2, assigned: 2 } },
    trend: [
      { weekStart: addDays(prevWeek, -21), completionPct: 50 },
      { weekStart: addDays(prevWeek, -14), completionPct: 67 },
      { weekStart: addDays(prevWeek, -7), completionPct: 67 },
      { weekStart: prevWeek, completionPct: 83 },
    ],
    gradedThisWeek: [{ title: 'Writing Task 2: Public transport', overall: 6 }],
    gradedSinceLastReport: [],
    missedTitles: ['Speaking Part 3: Environment'],
    teacherNote: 'Minh tiến bộ rõ ở Writing, tuần sau cần luyện Speaking đều hơn.',
  };
  return { ...data, bodyText: renderReportVi(data) };
}

// ------------------------------------------------------------------ settings + export (NFR-M02, FR-K01)

export const demoSettings = (): TenantSettings => S;
export function demoSaveSettings(next: TenantSettings) { S = next; }

export function demoExport(): Record<string, Record<string, unknown>[]> {
  return {
    classes: store.classes.map((c) => ({ ...c })),
    students: store.students.map((s) => ({ ...s })),
    challenges: [...store.challenges.values()].map((c) => ({ class_id: c.classId, week_start: c.weekStart, theme: c.theme })),
    tasks: allTasks().map((t) => ({ ...t })),
    submissions: [...store.subs.entries()].map(([k, v]) => ({ key: k, status: v.status, evidence_at: v.evidenceAt, late_reason: v.lateReason, grade_overall: v.grade?.overall ?? null })),
    assessments: store.assessments.map((a) => ({ ...a })),
    teacher_notes: store.notes.map((n) => ({ ...n })),
    guardians: store.guardians.map((g) => ({ ...g })),
  };
}

/** Demo prompt images: stored path → object URL (the real app signs task-media paths). */
export const demoImages = new Map<string, string>();

/** Internals for the web homework demo (demoHomework.ts). Demo mode only. */
export const demoInternals = {
  store, sub, findTask, tasksOf, studentsOf, newId, chKey, subKey, me, className, settings: () => S,
};
