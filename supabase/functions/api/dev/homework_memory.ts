// In-memory web homework (FR-HW) for tests and the local Swagger demo. Semantics follow
// migrations/20261204001100_web_homework.sql (hw_create_homework, hw_update_homework, hw_student_context,
// hw_record_attempt); supabase/tests/homework.test.sql covers the real SQL.
import { resolveSettings } from '../../_shared/domain/config.ts';
import type { Question } from '../../_shared/domain/quiz.ts';
import { classifySubmission, type SubmissionStatus } from '../../_shared/domain/submission.ts';
import { cutoffInstant, isTaskDay, localToday, weekStartOf, zonedToInstant } from '../../_shared/domain/time.ts';
import type { AdminRepo, HomeworkTask, QuizAttempt, UserRepo } from '../deps.ts';
import { ApiError, forbidden } from '../lib/errors.ts';
import type { MemoryStore } from './memory.ts';

export interface MemHwTask extends HomeworkTask { questions: Question[]; minAudioSeconds: number | null }
export interface MemHwSub { taskId: string; studentId: string; status: SubmissionStatus; evidenceAt: string | null; attempts: QuizAttempt[] }

type HomeworkAdmin = Pick<AdminRepo, 'homeworkForStaff' | 'homeworkResults' | 'rescoreAttempts' | 'studentQuiz' | 'markQuizStarted' | 'recordAttempt'>;
type HomeworkUser = Pick<UserRepo, 'canClass' | 'createHomework' | 'updateHomework'>;

const settingsOf = (s: MemoryStore, tenantId: string) => resolveSettings(s.tenants.find((t) => t.id === tenantId)?.settings as never);

/** Keep ids that already belong to the task; anything else gets a fresh id (as app.hw_replace_questions). */
function replaceQuestions(s: MemoryStore, task: MemHwTask, qs: Question[]) {
  const own = new Set(task.questions.map((q) => q.id));
  task.questions = qs.map((q) => ({ ...q, id: own.has(q.id) ? q.id : s.id('q') }));
}

function ensureSubs(s: MemoryStore, t: MemHwTask) {
  for (const st of s.students.filter((x) => x.classId === t.classId && x.enrolled)) {
    if (!s.hwSubs.some((x) => x.taskId === t.id && x.studentId === st.id)) {
      s.hwSubs.push({ taskId: t.id, studentId: st.id, status: 'not_started', evidenceAt: null, attempts: [] });
    }
  }
}

function studentFor(s: MemoryStore, t: MemHwTask, userId: string) {
  const st = s.students.find((x) => x.classId === t.classId && x.enrolled && s.studentUsers.get(x.id) === userId);
  return st ?? null;
}

export function memoryHomeworkAdmin(s: MemoryStore): HomeworkAdmin {
  const released = (t: MemHwTask) => !!t.releasedAt && new Date(t.releasedAt) <= s.now();
  return {
    async homeworkForStaff(taskId) {
      const t = s.hwTasks.find((x) => x.id === taskId);
      if (!t) return null;
      const { questions, minAudioSeconds: _m, ...task } = t;
      return { task, questions: structuredClone(questions) };
    },
    async homeworkResults(taskId) {
      return s.hwSubs.filter((x) => x.taskId === taskId).map((x) => ({
        studentId: x.studentId, studentName: s.students.find((st) => st.id === x.studentId)?.fullName ?? '', status: x.status,
        evidenceAt: x.evidenceAt, attempts: structuredClone(x.attempts), wordCount: null, fileCount: 0,
      }));
    },
    async rescoreAttempts(updates) {
      let n = 0;
      for (const u of updates) {
        for (const sub of s.hwSubs) {
          const a = sub.attempts.find((x) => x.id === u.attemptId);
          if (a) { a.score = u.score; a.maxScore = u.maxScore; n++; }
        }
      }
      return n;
    },
    async studentQuiz(taskId, userId) {
      const t = s.hwTasks.find((x) => x.id === taskId);
      if (!t || !released(t)) return null;
      const st = studentFor(s, t, userId);
      if (!st) return null;
      ensureSubs(s, t);
      const sub = s.hwSubs.find((x) => x.taskId === t.id && x.studentId === st.id)!;
      const { tenantId, classId: _c, className: _n, promptMedia: _p, minWords: _w, releasedAt: _r, questions, minAudioSeconds: _a, ...task } = t;
      return { tenantId, studentId: st.id, submissionId: `${t.id}:${st.id}`, status: sub.status, task, questions: structuredClone(questions), attempts: structuredClone(sub.attempts) };
    },
    async markQuizStarted(taskId, userId) {
      const t = s.hwTasks.find((x) => x.id === taskId);
      const st = t && studentFor(s, t, userId);
      const sub = st && s.hwSubs.find((x) => x.taskId === taskId && x.studentId === st.id);
      if (sub && sub.status === 'not_started') sub.status = 'in_progress';
    },
    async recordAttempt({ taskId, userId, answers, score, maxScore }) {
      const t = s.hwTasks.find((x) => x.id === taskId);
      if (!t || !released(t) || t.evidenceType !== 'auto_graded') return { ok: false, reason: 'not_available' };
      if (t.questions.length === 0) return { ok: false, reason: 'no_questions' };
      const st = studentFor(s, t, userId);
      const sub = st && s.hwSubs.find((x) => x.taskId === taskId && x.studentId === st.id);
      if (!sub) return { ok: false, reason: 'not_available' };
      if (sub.status === 'graded' || sub.status === 'excused') return { ok: false, reason: 'closed' };
      if (t.maxAttempts !== null && sub.attempts.length >= t.maxAttempts) return { ok: false, reason: 'attempts_exhausted' };
      const now = s.now();
      sub.attempts.push({ id: s.id('attempt'), createdAt: now.toISOString(), answers: structuredClone(answers), score, maxScore });
      const status = classifySubmission({ current: sub.status, evidenceType: 'auto_graded', now, dueAt: new Date(t.dueAt), cutoffAt: new Date(t.cutoffAt) });
      if (!sub.evidenceAt && status !== 'missed') sub.evidenceAt = now.toISOString();
      sub.status = status;
      return { ok: true, status, attemptNo: sub.attempts.length, submittedAt: now.toISOString() };
    },
  };
}

export function memoryHomeworkUser(
  s: MemoryStore, has: (tenantId: string, perm: string) => boolean, inScope: (classId: string | null | undefined) => boolean,
): HomeworkUser {
  const canClass = (classId: string, perm: string) => {
    const c = s.classes.find((x) => x.id === classId);
    return !!c && has(c.tenantId, perm) && inScope(c.id);
  };
  const mediaOk = (tenantId: string, media: { type: string; path?: string }[] | undefined) =>
    (media ?? []).every((m) => m.type !== 'image' || (m.path ?? '').startsWith(`${tenantId}/`));
  return {
    async canClass(classId, perm) { return canClass(classId, perm); },
    async createHomework(input) {
      const out: { classId: string; taskId: string; released: boolean }[] = [];
      for (const classId of input.classIds) {
        const c = s.classes.find((x) => x.id === classId);
        if (!c || !canClass(classId, 'challenge.write') || !mediaOk(c.tenantId, input.promptMedia)) throw forbidden();
        if (!isTaskDay(input.taskDate)) throw new ApiError(422, 'invalid_homework', 'task_date must fall Monday–Saturday (BR-01)');
        const st = settingsOf(s, c.tenantId);
        const weekStart = weekStartOf(input.taskDate);
        const dueAt = zonedToInstant(input.taskDate, input.dueTime, st.timezone);
        const cutoffAt = cutoffInstant(weekStart, st);
        if (dueAt > cutoffAt) throw new ApiError(422, 'invalid_homework', 'due_at cannot be after the weekly cutoff (BR-05)');
        const release = input.releaseNow || input.taskDate <= localToday(s.now(), st);
        const t: MemHwTask = {
          id: s.id('task'), tenantId: c.tenantId, classId, className: c.name, weekStart, taskDate: input.taskDate,
          dueAt: dueAt.toISOString(), cutoffAt: cutoffAt.toISOString(), skill: input.skill, evidenceType: input.evidenceType,
          title: input.title.trim(), prompt: input.prompt, promptMedia: input.promptMedia, estMinutes: input.estMinutes,
          minWords: input.minWords, minAudioSeconds: input.minAudioSeconds, maxAttempts: input.maxAttempts, answerReveal: input.answerReveal,
          releasedAt: release ? s.now().toISOString() : null, questions: [],
        };
        replaceQuestions(s, t, input.questions);
        s.hwTasks.push(t);
        if (release) ensureSubs(s, t);
        out.push({ classId, taskId: t.id, released: release });
      }
      return out;
    },
    async updateHomework(taskId, patch) {
      const t = s.hwTasks.find((x) => x.id === taskId);
      if (!t || !canClass(t.classId, 'challenge.write') || !mediaOk(t.tenantId, patch.promptMedia)) throw forbidden();
      const st = settingsOf(s, t.tenantId);
      if (patch.dueTime) {
        const due = zonedToInstant(t.taskDate, patch.dueTime, st.timezone);
        if (due > new Date(t.cutoffAt)) throw new ApiError(422, 'invalid_homework', 'due_at cannot be after the weekly cutoff (BR-05)');
        t.dueAt = due.toISOString();
      }
      if (patch.title?.trim()) t.title = patch.title.trim();
      if (patch.prompt !== undefined) t.prompt = patch.prompt;
      if (patch.promptMedia) t.promptMedia = patch.promptMedia;
      if (patch.estMinutes) t.estMinutes = patch.estMinutes;
      if ('minWords' in patch) t.minWords = patch.minWords ?? null;
      if ('maxAttempts' in patch) t.maxAttempts = patch.maxAttempts ?? null;
      if (patch.answerReveal) t.answerReveal = patch.answerReveal;
      if (patch.questions) replaceQuestions(s, t, patch.questions);
    },
  };
}
