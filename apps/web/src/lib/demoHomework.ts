// Demo mode for web homework (FR-HW): mirrors POST/GET/PUT /api/homework and the student quiz routes with
// the same domain rules (scoring, reveal, BR-05 classification), on the in-memory demo store.
import {
  addDays, answersVisible, attemptsLeft, classifySubmission, completionStats, cutoffInstant, isCompleted, isoDowOf, localToday,
  publicQuestion, questionStats, sanitizeAnswers, scoreQuiz, weekStartOf, zonedToInstant,
  type Answers, type Question,
} from '@domain/mod.ts';
import { currentWeek } from './dates.ts';
import { demoImages, demoInternals as D, type DTask } from './demo.ts';
import type {
  HomeworkInput, HomeworkListItem, HomeworkPatch, HomeworkResults, PromptMediaItem, QuizAttemptResult, QuizReviewItem, StaffHomework, StudentQuiz,
} from './types.ts';

interface Attempt { createdAt: string; answers: Answers; score: number; maxScore: number }
const attempts = new Map<string, Attempt[]>(); // subKey → attempts

const pctOf = (a: Attempt) => (a.maxScore > 0 ? Math.round((a.score / a.maxScore) * 100) : null);

function err(code: string, status = 422): Error { return Object.assign(new Error(code), { code, status }); }

function challengeFor(classId: string, weekStart: string, theme: string | null) {
  let ch = D.store.challenges.get(D.chKey(classId, weekStart));
  if (!ch) {
    ch = { classId, weekStart, theme: theme || 'Homework', vocab: [], tasks: [] };
    D.store.challenges.set(D.chKey(classId, weekStart), ch);
  }
  return ch;
}

function keepIds(old: Question[], next: Question[]): Question[] {
  const own = new Set(old.map((q) => q.id));
  return next.map((q) => ({ ...q, id: own.has(q.id) ? q.id : D.newId('q') }));
}

// ------------------------------------------------------------------ staff

export function demoCreateHomework(input: HomeworkInput) {
  const S = D.settings();
  if (isoDowOf(input.taskDate) === 7) throw err('invalid_homework');
  const weekStart = weekStartOf(input.taskDate);
  const due = zonedToInstant(input.taskDate, input.dueTime, S.timezone);
  if (due > cutoffInstant(weekStart, S)) throw err('invalid_homework');
  const release = input.releaseNow || input.taskDate <= localToday(new Date(), S);
  return input.classIds.map((classId) => {
    const ch = challengeFor(classId, weekStart, input.theme);
    const t: DTask = {
      id: D.newId(`hw-${classId}`), classId, weekStart, taskDate: input.taskDate, skill: input.skill, title: input.title.trim(),
      prompt: input.prompt, evidenceType: input.evidenceType, estMinutes: input.estMinutes, minWords: input.minWords,
      minAudioSeconds: input.minAudioSeconds, dueAt: due.toISOString(), questions: keepIds([], input.questions),
      maxAttempts: input.maxAttempts, answerReveal: input.answerReveal, promptMedia: input.promptMedia,
      releasedAt: release ? new Date().toISOString() : null,
    };
    ch.tasks.push(t);
    return { classId, taskId: t.id, released: release };
  });
}

export function demoListHomework(weekStart: string): HomeworkListItem[] {
  const { today } = currentWeek();
  return D.store.classes.filter((c) => !c.archived).flatMap((c) => D.tasksOf(c.id, weekStart).map((t): HomeworkListItem => {
    const released = t.releasedAt !== undefined ? t.releasedAt !== null : t.taskDate <= today;
    const subs = released ? D.studentsOf(c.id).map((s) => D.sub(t, s.id)).filter((x) => x.status !== 'excused') : [];
    return {
      id: t.id, classId: c.id, className: c.name, title: t.title, skill: t.skill, evidenceType: t.evidenceType, taskDate: t.taskDate,
      dueAt: t.dueAt, released, questionCount: t.questions?.length ?? 0, assigned: subs.length, completed: subs.filter((x) => isCompleted(x.status)).length,
    };
  })).sort((a, b) => a.taskDate.localeCompare(b.taskDate) || a.className.localeCompare(b.className, 'vi'));
}

export function demoGetHomework(id: string): StaffHomework | null {
  const t = D.findTask(id);
  if (!t) return null;
  return {
    task: {
      id: t.id, classId: t.classId, className: D.className(t.classId), weekStart: t.weekStart, taskDate: t.taskDate, dueAt: t.dueAt,
      cutoffAt: cutoffInstant(t.weekStart, D.settings()).toISOString(), skill: t.skill, evidenceType: t.evidenceType, title: t.title,
      prompt: t.prompt, promptMedia: t.promptMedia ?? [], estMinutes: t.estMinutes, minWords: t.minWords, maxAttempts: t.maxAttempts ?? 1,
      answerReveal: t.answerReveal ?? 'after_due', releasedAt: t.releasedAt === undefined ? t.dueAt : t.releasedAt,
    },
    questions: structuredClone(t.questions ?? []),
  };
}

export function demoUpdateHomework(id: string, patch: HomeworkPatch): { rescored: number } {
  const t = D.findTask(id);
  if (!t) throw err('not_found', 404);
  const all = D.studentsOf(t.classId).flatMap((s) => attempts.get(D.subKey(t.id, s.id)) ?? []);
  if (patch.questions && all.length && !patch.confirmRescore) throw err('rescore_required', 409);
  if (patch.dueTime) t.dueAt = zonedToInstant(t.taskDate, patch.dueTime, D.settings().timezone).toISOString();
  if (patch.title?.trim()) t.title = patch.title.trim();
  if (patch.prompt !== undefined) t.prompt = patch.prompt;
  if (patch.promptMedia) t.promptMedia = patch.promptMedia;
  if (patch.estMinutes) t.estMinutes = patch.estMinutes;
  if ('minWords' in patch) t.minWords = patch.minWords ?? null;
  if ('maxAttempts' in patch) t.maxAttempts = patch.maxAttempts ?? null;
  if (patch.answerReveal) t.answerReveal = patch.answerReveal;
  let rescored = 0;
  if (patch.questions) {
    t.questions = keepIds(t.questions ?? [], patch.questions);
    for (const a of all) {
      const s = scoreQuiz(t.questions, a.answers);
      if (s.score !== a.score || s.maxScore !== a.maxScore) { a.score = s.score; a.maxScore = s.maxScore; rescored++; }
    }
  }
  return { rescored };
}

/** Seeded classmates who "completed" a quiz get a plausible attempt so the teacher results screen has data. */
function seededAttempts(t: DTask, studentId: string): Attempt[] {
  const key = D.subKey(t.id, studentId);
  let list = attempts.get(key);
  if (!list) {
    list = [];
    const x = D.sub(t, studentId);
    if (t.questions?.length && isCompleted(x.status) && studentId !== D.me().id) {
      const answers: Answers = {};
      t.questions.forEach((q, i) => { if ((studentId.length + i) % 3 !== 0) answers[q.id] = q.kind === 'gap' ? (q.answer as string[])[0] : q.answer as never; });
      const s = scoreQuiz(t.questions, answers);
      list.push({ createdAt: x.evidenceAt ?? t.dueAt, answers, score: s.score, maxScore: s.maxScore });
    }
    attempts.set(key, list);
  }
  return list;
}

export function demoHomeworkResults(id: string): HomeworkResults {
  const t = D.findTask(id);
  if (!t) throw err('not_found', 404);
  const rows = D.studentsOf(t.classId).map((s) => {
    const x = D.sub(t, s.id);
    const list = seededAttempts(t, s.id);
    const last = list[list.length - 1] ?? null;
    const v = x.versions.filter((y) => !y.isDraft).at(-1);
    return { s, x, list, last, v };
  });
  const stats = completionStats(rows.map((r) => ({ status: r.x.status, evidenceAt: r.x.evidenceAt ? new Date(r.x.evidenceAt) : null, dueAt: new Date(t.dueAt) })));
  const pcts = rows.map((r) => (r.last ? pctOf(r.last) : null)).filter((p): p is number => p !== null);
  return {
    summary: {
      assigned: stats.assigned - stats.excused, completed: stats.completed, completionPct: stats.completionPct, onTimePct: stats.onTimePct,
      avgScorePct: pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null,
    },
    students: rows.map((r) => ({
      studentId: r.s.id, name: r.s.fullName, status: r.x.status, evidenceAt: r.x.evidenceAt, attempts: r.list.length,
      score: r.last?.score ?? null, maxScore: r.last?.maxScore ?? null, pct: r.last ? pctOf(r.last) : null,
      wordCount: r.v?.wordCount ?? null, fileCount: r.v?.files.length ?? 0,
    })),
    questions: questionStats(t.questions ?? [], rows.filter((r) => r.last).map((r) => r.last!.answers)),
  };
}

// ------------------------------------------------------------------ student

function myQuizTask(id: string): DTask {
  const t = D.findTask(id);
  if (!t || t.classId !== D.me().classId || t.releasedAt === null || t.evidenceType !== 'auto_graded') throw err('not_found', 404);
  return t;
}

function review(t: DTask, answers: Answers, visible: boolean): QuizReviewItem[] | null {
  if (!visible) return null;
  return scoreQuiz(t.questions ?? [], answers).results.map((r) => {
    const q = t.questions!.find((x) => x.id === r.id)!;
    return { ...r, key: q.answer, explanation: q.explanation ?? null };
  });
}

export function demoStudentQuiz(id: string): StudentQuiz {
  const t = myQuizTask(id);
  const x = D.sub(t, D.me().id);
  if (x.status === 'not_started') x.status = 'in_progress';
  const list = attempts.get(D.subKey(t.id, D.me().id)) ?? [];
  const last = list[list.length - 1];
  const max = t.maxAttempts ?? null;
  const left = attemptsLeft(list.length, max);
  const visible = answersVisible({ reveal: t.answerReveal ?? 'after_due', now: new Date(), dueAt: new Date(t.dueAt), attemptsUsed: list.length, maxAttempts: max });
  return {
    task: { id: t.id, title: t.title, prompt: t.prompt, skill: t.skill, taskDate: t.taskDate, dueAt: t.dueAt, estMinutes: t.estMinutes, maxAttempts: max, answerReveal: t.answerReveal ?? 'after_due' },
    status: x.status,
    questions: (t.questions ?? []).map(publicQuestion),
    attempts: list.map((a, i) => ({ attemptNo: i + 1, createdAt: a.createdAt, score: a.score, maxScore: a.maxScore, pct: pctOf(a) })),
    attemptsLeft: left,
    canAttempt: (t.questions?.length ?? 0) > 0 && left !== 0 && x.status !== 'graded' && x.status !== 'excused',
    lastAnswers: (last?.answers ?? null) as StudentQuiz['lastAnswers'],
    review: last ? review(t, last.answers, visible) : null,
  };
}

export function demoSubmitQuiz(id: string, raw: Answers): QuizAttemptResult {
  const t = myQuizTask(id);
  const x = D.sub(t, D.me().id);
  const key = D.subKey(t.id, D.me().id);
  const list = attempts.get(key) ?? [];
  const max = t.maxAttempts ?? null;
  if (!t.questions?.length) throw err('no_questions', 409);
  if (x.status === 'graded' || x.status === 'excused') throw err('closed', 409);
  if (max !== null && list.length >= max) throw err('attempts_exhausted', 409);
  const answers = sanitizeAnswers(t.questions, raw);
  const s = scoreQuiz(t.questions, answers);
  const now = new Date();
  list.push({ createdAt: now.toISOString(), answers, score: s.score, maxScore: s.maxScore });
  attempts.set(key, list);
  const status = classifySubmission({ current: x.status, evidenceType: 'auto_graded', now, dueAt: new Date(t.dueAt), cutoffAt: cutoffInstant(t.weekStart, D.settings()) });
  if (!x.evidenceAt && status !== 'missed') x.evidenceAt = now.toISOString();
  x.status = status;
  x.versions.push({ createdAt: now.toISOString(), bodyText: null, wordCount: null, files: [], audioSeconds: null, isDraft: false });
  const visible = answersVisible({ reveal: t.answerReveal ?? 'after_due', now, dueAt: new Date(t.dueAt), attemptsUsed: list.length, maxAttempts: max });
  return {
    status, attemptNo: list.length, score: s.score, maxScore: s.maxScore, pct: s.pct, answered: s.answered, total: s.total,
    attemptsLeft: attemptsLeft(list.length, max), review: review(t, answers, visible),
  };
}

// ------------------------------------------------------------------ media

let imgSeq = 0;
export function demoUploadImage(file: Blob): string {
  const path = `demo/${++imgSeq}.jpg`;
  demoImages.set(path, URL.createObjectURL(file));
  return path;
}

export function demoSignMedia(items: { type: 'image' | 'link'; url?: string; path?: string }[]): PromptMediaItem[] {
  return items.flatMap((m): PromptMediaItem[] => (m.path ? [{ type: 'image', path: m.path, url: demoImages.get(m.path) ?? '' }] : m.url ? [{ type: m.type, url: m.url }] : []));
}

// ------------------------------------------------------------------ seed: one reading quiz for each class today

const SEED_QUESTIONS: Question[] = [
  { id: 'seed-q1', kind: 'single', prompt: 'What is the main purpose of the passage?', options: ['To compare two cities', 'To explain why bus use grew', 'To criticise car owners', 'To describe a new railway'], answer: 1, points: 1, explanation: 'Paragraph 1 lists the reasons bus use grew.' },
  { id: 'seed-q2', kind: 'multi', prompt: 'Which TWO factors does the writer mention?', options: ['Lower fares', 'Better weather', 'Dedicated bus lanes', 'Free parking'], answer: [0, 2], points: 2 },
  { id: 'seed-q3', kind: 'tfng', prompt: 'Most residents now prefer buses to cars.', answer: 'not_given', points: 1, explanation: 'The passage gives figures for bus use, not preferences.' },
  { id: 'seed-q4', kind: 'ynng', prompt: 'The writer believes the policy should continue.', answer: 'yes', points: 1 },
  { id: 'seed-q5', kind: 'gap', prompt: 'Bus journeys rose by ________ between 2015 and 2020. (NO MORE THAN TWO WORDS AND/OR A NUMBER)', answer: ['35 percent', '35%', 'thirty-five percent'], wordLimit: 2, points: 1 },
];

{
  const { today, weekStart } = currentWeek();
  const day = isoDowOf(today) === 7 ? addDays(weekStart, 5) : today;
  for (const c of D.store.classes) {
    const [created] = demoCreateHomework({
      classIds: [c.id], taskDate: day, dueTime: '23:59', skill: 'reading', evidenceType: 'auto_graded',
      title: 'Reading quiz: City buses', estMinutes: 15, minWords: null, minAudioSeconds: null, maxAttempts: 2,
      answerReveal: 'after_submit', releaseNow: true, theme: null, promptMedia: [],
      prompt: 'In 2015 the city introduced lower fares and dedicated bus lanes. By 2020, bus journeys had risen by 35 percent, while car trips in the centre fell slightly. The council argues the policy has worked and should be extended to the suburbs.',
      questions: SEED_QUESTIONS,
    });
    void created;
  }
}
