// Web homework (FR-HW01..HW06): teachers assign homework with an auto-graded question set and/or image/text
// evidence; students answer in the browser. Answer keys stay on the server: students get questions through
// GET /quiz and are scored here (domain/quiz.ts) on POST /attempts. Staff routes check class scope (TA).
import { createRoute, z } from '@hono/zod-openapi';
import {
  ANSWER_REVEAL, answersVisible, attemptsLeft, publicQuestion, QUESTION_KINDS, questionStats, sanitizeAnswers, scoreQuiz,
  validateQuestions, type Answers, type Question,
} from '../../_shared/domain/quiz.ts';
import { allowedEvidence, EVIDENCE_TYPES, isCompleted, SKILLS } from '../../_shared/domain/submission.ts';
import { completionStats } from '../../_shared/domain/completion.ts';
import { isTaskDay } from '../../_shared/domain/time.ts';
import type { Deps, HomeworkPatch, QuizAttempt, StudentQuizContext } from '../deps.ts';
import type { RouteModule } from '../lib/app_types.ts';
import { ApiError, forbidden } from '../lib/errors.ts';
import { requireUser } from '../lib/guards.ts';
import { errorResponse, LocalDate, security, Uuid } from '../lib/schemas.ts';

// ------------------------------------------------------------------ schemas

const AnswerValue = z.union([z.number().int(), z.array(z.number().int()).max(8), z.string().max(200)]);

const QuestionSchema = z.object({
  id: z.string().min(1).max(64).openapi({ description: 'Stable id; keep it when editing so stored answers can be re-scored. New questions: any unique string.' }),
  kind: z.enum(QUESTION_KINDS).openapi({ description: 'single / multi = multiple choice; tfng = True/False/Not given; ynng = Yes/No/Not given; gap = gap fill' }),
  prompt: z.string().max(2000),
  options: z.array(z.string().max(300)).max(8).optional(),
  answer: z.union([z.number().int(), z.array(z.number().int()).max(8), z.string().max(20), z.array(z.string().max(100)).max(10)])
    .openapi({ description: 'single: option index; multi: indices; tfng/ynng: label; gap: accepted variants (case/space-insensitive)' }),
  wordLimit: z.number().int().nullable().optional(),
  explanation: z.string().max(2000).nullable().optional(),
  points: z.number().int().min(1).max(10).default(1),
}).openapi('Question', { example: { id: 'q1', kind: 'single', prompt: 'What is the main idea of paragraph B?', options: ['Cost', 'Safety', 'Speed'], answer: 1, points: 1 } });

const PublicQuestionSchema = QuestionSchema.omit({ answer: true, explanation: true }).openapi('PublicQuestion');

const PromptMediaSchema = z.union([
  z.object({ type: z.literal('image'), path: z.string().regex(/^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,120}$/).openapi({ description: 'task-media bucket path: <tenant_id>/<file>' }) }),
  z.object({ type: z.literal('link'), url: z.string().url().max(500) }),
]);

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).openapi({ example: '23:59' });

const HomeworkCreate = z.object({
  classIds: z.array(Uuid).min(1).max(10),
  taskDate: LocalDate.openapi({ description: 'Monday–Saturday (BR-01)' }),
  dueTime: HHMM,
  skill: z.enum(SKILLS),
  evidenceType: z.enum(EVIDENCE_TYPES),
  title: z.string().trim().min(1).max(200),
  prompt: z.string().max(5000).default(''),
  promptMedia: z.array(PromptMediaSchema).max(5).default([]),
  estMinutes: z.number().int().min(1).max(240),
  minWords: z.number().int().min(1).max(2000).nullable().default(null),
  minAudioSeconds: z.number().int().min(1).max(300).nullable().default(null),
  maxAttempts: z.number().int().min(1).max(10).nullable().default(1).openapi({ description: 'null = unlimited practice' }),
  answerReveal: z.enum(ANSWER_REVEAL).default('after_due').openapi({ description: 'FR-E05: when students see keys and explanations' }),
  releaseNow: z.boolean().default(false).openapi({ description: 'Open now instead of at 00:00 on the task day (FR-C04)' }),
  theme: z.string().max(200).nullable().default(null).openapi({ description: 'Theme for a new weekly challenge if the class has none that week' }),
  questions: z.array(QuestionSchema).max(50).default([]),
}).openapi('HomeworkCreate');

const HomeworkUpdate = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  prompt: z.string().max(5000).optional(),
  promptMedia: z.array(PromptMediaSchema).max(5).optional(),
  estMinutes: z.number().int().min(1).max(240).optional(),
  dueTime: HHMM.optional(),
  minWords: z.number().int().min(1).max(2000).nullable().optional(),
  maxAttempts: z.number().int().min(1).max(10).nullable().optional(),
  answerReveal: z.enum(ANSWER_REVEAL).optional(),
  questions: z.array(QuestionSchema).max(50).optional(),
  confirmRescore: z.boolean().default(false).openapi({ description: 'Required when changed questions would re-score existing attempts' }),
}).openapi('HomeworkUpdate');

const TaskSchema = z.object({
  id: z.string(), classId: z.string(), className: z.string(), weekStart: z.string(), taskDate: z.string(), dueAt: z.string(),
  cutoffAt: z.string(), skill: z.enum(SKILLS), evidenceType: z.enum(EVIDENCE_TYPES), title: z.string(), prompt: z.string(),
  promptMedia: z.array(PromptMediaSchema), estMinutes: z.number(), minWords: z.number().nullable(), maxAttempts: z.number().nullable(),
  answerReveal: z.enum(ANSWER_REVEAL), releasedAt: z.string().nullable(),
}).openapi('HomeworkTask');

const ReviewItem = z.object({
  id: z.string(), answered: z.boolean(), correct: z.boolean(), points: z.number(), earned: z.number(),
  key: AnswerValue.or(z.array(z.string())).nullable().openapi({ description: 'Correct answer (null unless the reveal rule allows)' }),
  explanation: z.string().nullable(),
}).openapi('QuizReviewItem');

const AttemptSummary = z.object({ attemptNo: z.number(), createdAt: z.string(), score: z.number(), maxScore: z.number(), pct: z.number().nullable() });

const StudentQuiz = z.object({
  task: z.object({
    id: z.string(), title: z.string(), prompt: z.string(), skill: z.enum(SKILLS), taskDate: z.string(), dueAt: z.string(),
    estMinutes: z.number(), maxAttempts: z.number().nullable(), answerReveal: z.enum(ANSWER_REVEAL),
  }),
  status: z.string(),
  questions: z.array(PublicQuestionSchema),
  attempts: z.array(AttemptSummary),
  attemptsLeft: z.number().nullable(),
  canAttempt: z.boolean(),
  lastAnswers: z.record(z.string(), AnswerValue).nullable(),
  review: z.array(ReviewItem).nullable().openapi({ description: 'Per-question review of the last attempt, only once answers are visible (FR-E05)' }),
}).openapi('StudentQuiz');

const AttemptResult = z.object({
  status: z.string(), attemptNo: z.number(), score: z.number(), maxScore: z.number(), pct: z.number().nullable(),
  answered: z.number(), total: z.number(), attemptsLeft: z.number().nullable(), review: z.array(ReviewItem).nullable(),
}).openapi('QuizAttemptResult');

const Params = z.object({ id: Uuid });

// ------------------------------------------------------------------ routes

const create = createRoute({
  method: 'post', path: '/api/homework', tags: ['Homework'], security: security.bearer,
  summary: 'Assign homework to one or more classes (FR-HW01, FR-HW02)',
  description:
    'Needs challenge.write on every class (TA: only classes in scope). Creates one task per class inside that week\'s challenge ' +
    '(created if missing), so BR-01..BR-05 and the BR-03 completion formula apply. `auto_graded` homework needs 1–50 questions ' +
    '(MCQ single/multi, True/False/Not given, Yes/No/Not given, gap fill). Released now when `releaseNow` or the day has arrived; ' +
    'if the week\'s challenge is still a draft the homework opens when the challenge is published.',
  request: { body: { content: { 'application/json': { schema: HomeworkCreate } }, required: true } },
  responses: {
    201: { description: 'Created', content: { 'application/json': { schema: z.object({
      items: z.array(z.object({ classId: z.string(), taskId: z.string(), released: z.boolean() })),
    }).openapi('HomeworkCreated') } } },
    401: errorResponse('Not signed in'), 403: errorResponse('Needs challenge.write on each class'),
    422: errorResponse('Invalid homework (BR-01 Sunday, BR-04 evidence for skill, BR-05 due after cutoff, question errors)'),
  },
});

const staffGet = createRoute({
  method: 'get', path: '/api/homework/{id}', tags: ['Homework'], security: security.bearer,
  summary: 'Homework with its answer key, for staff (FR-HW02)',
  request: { params: Params },
  responses: {
    200: { description: 'Homework', content: { 'application/json': { schema: z.object({ task: TaskSchema, questions: z.array(QuestionSchema) }).openapi('StaffHomework') } } },
    401: errorResponse('Not signed in'), 404: errorResponse('No such homework in a class you can read'),
  },
});

const update = createRoute({
  method: 'put', path: '/api/homework/{id}', tags: ['Homework'], security: security.bearer,
  summary: 'Edit homework content, due time, quiz settings or questions (FR-HW02, FR-C07)',
  description:
    'Needs challenge.write on the class. Editing a released task is logged and students are notified (FR-C07). When questions change ' +
    'and attempts exist, every stored attempt is re-scored with the new key; pass `confirmRescore: true` to allow that (409 otherwise).',
  request: { params: Params, body: { content: { 'application/json': { schema: HomeworkUpdate } }, required: true } },
  responses: {
    200: { description: 'Saved', content: { 'application/json': { schema: z.object({ rescored: z.number() }) } } },
    401: errorResponse('Not signed in'), 403: errorResponse('Needs challenge.write'), 404: errorResponse('Not found'),
    409: errorResponse('Attempts exist; confirmRescore required'), 422: errorResponse('Invalid input'),
  },
});

const results = createRoute({
  method: 'get', path: '/api/homework/{id}/results', tags: ['Homework'], security: security.bearer,
  summary: 'Per-student status and scores plus per-question correct rate (FR-HW05; teacher only, BR-06)',
  request: { params: Params },
  responses: {
    200: { description: 'Results', content: { 'application/json': { schema: z.object({
      summary: z.object({ assigned: z.number(), completed: z.number(), completionPct: z.number().nullable(), onTimePct: z.number().nullable(), avgScorePct: z.number().nullable() }),
      students: z.array(z.object({
        studentId: z.string(), name: z.string(), status: z.string(), evidenceAt: z.string().nullable(), attempts: z.number(),
        score: z.number().nullable(), maxScore: z.number().nullable(), pct: z.number().nullable(), wordCount: z.number().nullable(), fileCount: z.number(),
      })),
      questions: z.array(z.object({ id: z.string(), attempted: z.number(), correct: z.number(), pct: z.number().nullable() })),
    }).openapi('HomeworkResults') } } },
    401: errorResponse('Not signed in'), 404: errorResponse('Not found'),
  },
});

const studentGet = createRoute({
  method: 'get', path: '/api/homework/{id}/quiz', tags: ['Homework'], security: security.bearer,
  summary: 'The quiz for the signed-in student, without answer keys (FR-HW03)',
  description:
    'Only for a released task of a class the caller is enrolled in. Opening it moves the submission to in_progress (BR-02). ' +
    'Keys and explanations appear in `review` only once the reveal rule allows (FR-E05). Never includes other students\' data (BR-06).',
  request: { params: Params },
  responses: {
    200: { description: 'Quiz', content: { 'application/json': { schema: StudentQuiz } } },
    401: errorResponse('Not signed in'), 404: errorResponse('Not your homework, or not released yet'),
  },
});

const attempt = createRoute({
  method: 'post', path: '/api/homework/{id}/attempts', tags: ['Homework'], security: security.bearer,
  summary: 'Submit answers; scored at once (FR-HW04, FR-E04)',
  description:
    'Scores with the server-side key, stores the attempt as a submission version and classifies the submission like any other ' +
    'evidence: before due → submitted, after due → late, after the Sunday cutoff → missed (practice, frozen figures unchanged) (BR-05). ' +
    'Later attempts keep the first status (FR-D05); the last attempt is the one that counts.',
  request: { params: Params, body: { content: { 'application/json': { schema: z.object({ answers: z.record(z.string(), AnswerValue) }).openapi('QuizAnswers') } }, required: true } },
  responses: {
    200: { description: 'Scored', content: { 'application/json': { schema: AttemptResult } } },
    401: errorResponse('Not signed in'), 404: errorResponse('Not your homework'),
    409: errorResponse('No attempts left, no questions yet, or the task is closed (graded/excused)'),
  },
});

// ------------------------------------------------------------------ helpers

function checkHomework(input: { skill?: string; evidenceType?: string; taskDate?: string; questions?: Question[] }) {
  if (input.taskDate && !isTaskDay(input.taskDate)) throw new ApiError(422, 'invalid_homework', 'taskDate must be Monday–Saturday (BR-01)');
  if (input.skill && input.evidenceType && !allowedEvidence(input.skill as never).includes(input.evidenceType as never)) {
    throw new ApiError(422, 'invalid_homework', `evidenceType ${input.evidenceType} is not allowed for ${input.skill} (BR-04)`);
  }
  if (input.questions) {
    if (input.evidenceType && input.evidenceType !== 'auto_graded' && input.questions.length) {
      throw new ApiError(422, 'invalid_homework', 'questions are only for auto_graded homework');
    }
    if (input.evidenceType === 'auto_graded' && input.questions.length === 0) {
      throw new ApiError(422, 'invalid_homework', 'auto_graded homework needs at least one question');
    }
    const errs = validateQuestions(input.questions);
    if (errs.length) throw new ApiError(422, 'invalid_questions', errs.map((e) => `${e.index < 0 ? 'set' : `#${e.index + 1}`}: ${e.code}`).join('; '));
  }
}

async function staffHomework(deps: Deps, c: Parameters<typeof requireUser>[0], id: string, perm: 'class.read' | 'challenge.write') {
  const { repo, userId } = await requireUser(c, deps);
  const hw = await deps.admin.homeworkForStaff(id);
  // Same 404 for "missing" and "other tenant / out of scope" so ids can't be probed.
  if (!hw || !(await repo.canClass(hw.task.classId, 'class.read'))) throw new ApiError(404, 'not_found', 'Homework not found');
  if (perm !== 'class.read' && !(await repo.canClass(hw.task.classId, perm))) throw forbidden();
  return { repo, userId, hw };
}

function review(ctx: Pick<StudentQuizContext, 'questions'>, answers: Answers, visible: boolean) {
  if (!visible) return null;
  const s = scoreQuiz(ctx.questions, answers);
  return s.results.map((r) => {
    const q = ctx.questions.find((x) => x.id === r.id)!;
    return { ...r, key: q.answer as number | number[] | string | string[], explanation: q.explanation ?? null };
  });
}

const pctOf = (a: QuizAttempt) => (a.maxScore > 0 ? Math.round((a.score / a.maxScore) * 100) : null);

// ------------------------------------------------------------------ handlers

export const homeworkRoutes: RouteModule = (app, deps) => {
  app.openapi(create, async (c) => {
    const { repo } = await requireUser(c, deps);
    const body = c.req.valid('json');
    checkHomework(body);
    for (const classId of body.classIds) if (!(await repo.canClass(classId, 'challenge.write'))) throw forbidden();
    const items = await repo.createHomework({ ...body, questions: body.evidenceType === 'auto_graded' ? body.questions as Question[] : [] });
    deps.log('info', 'homework created', { request_id: c.get('requestId'), tasks: items.length, questions: body.questions.length });
    return c.json({ items }, 201);
  });

  app.openapi(staffGet, async (c) => {
    const { hw } = await staffHomework(deps, c, c.req.valid('param').id, 'class.read');
    const { tenantId: _t, ...task } = hw.task;
    return c.json({ task, questions: hw.questions }, 200);
  });

  app.openapi(update, async (c) => {
    const id = c.req.valid('param').id;
    const { repo, hw } = await staffHomework(deps, c, id, 'challenge.write');
    const { confirmRescore, ...patch } = c.req.valid('json');
    if (patch.questions) checkHomework({ evidenceType: hw.task.evidenceType, questions: patch.questions as Question[] });

    const before = patch.questions ? await deps.admin.homeworkResults(id) : [];
    const attemptCount = before.reduce((n, r) => n + r.attempts.length, 0);
    const keyChanged = patch.questions && JSON.stringify(patch.questions.map((q) => [q.id, q.kind, q.answer, q.points, q.wordLimit ?? null, q.options ?? null]))
      !== JSON.stringify(hw.questions.map((q) => [q.id, q.kind, q.answer, q.points, q.wordLimit ?? null, q.options ?? null]));
    if (keyChanged && attemptCount > 0 && !confirmRescore) {
      throw new ApiError(409, 'rescore_required', `${attemptCount} attempts will be re-scored with the new key; resend with confirmRescore: true`);
    }
    await repo.updateHomework(id, patch as HomeworkPatch);

    let rescored = 0;
    if (keyChanged && attemptCount > 0) {
      const after = await deps.admin.homeworkForStaff(id);
      const updates = before.flatMap((r) => r.attempts).map((a) => {
        const s = scoreQuiz(after?.questions ?? [], a.answers);
        return { attemptId: a.id, score: s.score, maxScore: s.maxScore, changed: s.score !== a.score || s.maxScore !== a.maxScore };
      }).filter((u) => u.changed);
      rescored = await deps.admin.rescoreAttempts(updates);
    }
    deps.log('info', 'homework updated', { tenant_id: hw.task.tenantId, request_id: c.get('requestId'), rescored });
    return c.json({ rescored }, 200);
  });

  app.openapi(results, async (c) => {
    const id = c.req.valid('param').id;
    const { hw } = await staffHomework(deps, c, id, 'class.read');
    const rows = await deps.admin.homeworkResults(id);
    const dueAt = new Date(hw.task.dueAt);
    const stats = completionStats(rows.map((r) => ({ status: r.status, evidenceAt: r.evidenceAt ? new Date(r.evidenceAt) : null, dueAt })));
    const latest = rows.map((r) => r.attempts[r.attempts.length - 1] ?? null);
    const pcts = latest.filter((a): a is QuizAttempt => !!a).map(pctOf).filter((p): p is number => p !== null);
    return c.json({
      summary: {
        assigned: stats.assigned - stats.excused, completed: rows.filter((r) => isCompleted(r.status)).length,
        completionPct: stats.completionPct, onTimePct: stats.onTimePct,
        avgScorePct: pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null,
      },
      students: rows.map((r, i) => ({
        studentId: r.studentId, name: r.studentName, status: r.status, evidenceAt: r.evidenceAt, attempts: r.attempts.length,
        score: latest[i]?.score ?? null, maxScore: latest[i]?.maxScore ?? null, pct: latest[i] ? pctOf(latest[i]!) : null,
        wordCount: r.wordCount, fileCount: r.fileCount,
      })),
      questions: questionStats(hw.questions, latest.filter((a): a is QuizAttempt => !!a).map((a) => a.answers)),
    }, 200);
  });

  app.openapi(studentGet, async (c) => {
    const { userId } = await requireUser(c, deps);
    const id = c.req.valid('param').id;
    let ctx = await deps.admin.studentQuiz(id, userId);
    if (!ctx || ctx.task.evidenceType !== 'auto_graded') throw new ApiError(404, 'not_found', 'Homework not found');
    if (ctx.status === 'not_started') {
      await deps.admin.markQuizStarted(id, userId);
      ctx = { ...ctx, status: 'in_progress' };
    }
    const used = ctx.attempts.length;
    const left = attemptsLeft(used, ctx.task.maxAttempts);
    const last = ctx.attempts[used - 1];
    const visible = answersVisible({ reveal: ctx.task.answerReveal, now: deps.now(), dueAt: new Date(ctx.task.dueAt), attemptsUsed: used, maxAttempts: ctx.task.maxAttempts });
    const t = ctx.task;
    return c.json({
      task: { id: t.id, title: t.title, prompt: t.prompt, skill: t.skill, taskDate: t.taskDate, dueAt: t.dueAt, estMinutes: t.estMinutes, maxAttempts: t.maxAttempts, answerReveal: t.answerReveal },
      status: ctx.status,
      questions: ctx.questions.map(publicQuestion),
      attempts: ctx.attempts.map((a, i) => ({ attemptNo: i + 1, createdAt: a.createdAt, score: a.score, maxScore: a.maxScore, pct: pctOf(a) })),
      attemptsLeft: left,
      canAttempt: ctx.questions.length > 0 && left !== 0 && ctx.status !== 'graded' && ctx.status !== 'excused',
      lastAnswers: (last?.answers ?? null) as Record<string, number | number[] | string> | null,
      review: last ? review(ctx, last.answers, visible) : null,
    }, 200);
  });

  app.openapi(attempt, async (c) => {
    const { userId } = await requireUser(c, deps);
    const id = c.req.valid('param').id;
    const ctx = await deps.admin.studentQuiz(id, userId);
    if (!ctx || ctx.task.evidenceType !== 'auto_graded') throw new ApiError(404, 'not_found', 'Homework not found');
    const answers = sanitizeAnswers(ctx.questions, c.req.valid('json').answers);
    const s = scoreQuiz(ctx.questions, answers);
    const r = await deps.admin.recordAttempt({ taskId: id, userId, answers, score: s.score, maxScore: s.maxScore });
    if (!r.ok) {
      if (r.reason === 'not_available') throw new ApiError(404, 'not_found', 'Homework not found');
      throw new ApiError(409, r.reason, r.reason === 'attempts_exhausted' ? 'No attempts left' : r.reason === 'no_questions' ? 'This homework has no questions yet' : 'This task is closed');
    }
    const visible = answersVisible({ reveal: ctx.task.answerReveal, now: deps.now(), dueAt: new Date(ctx.task.dueAt), attemptsUsed: r.attemptNo, maxAttempts: ctx.task.maxAttempts });
    deps.log('info', 'quiz attempt', { tenant_id: ctx.tenantId, request_id: c.get('requestId'), attempt: r.attemptNo, status: r.status });
    return c.json({
      status: r.status, attemptNo: r.attemptNo, score: s.score, maxScore: s.maxScore, pct: s.pct, answered: s.answered, total: s.total,
      attemptsLeft: attemptsLeft(r.attemptNo, ctx.task.maxAttempts), review: review(ctx, answers, visible),
    }, 200);
  });
};
