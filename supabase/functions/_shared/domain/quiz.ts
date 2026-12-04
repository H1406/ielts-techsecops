// Web homework quizzes (FR-E02 subset pulled into R1, FR-E04, FR-E05): question model, validation,
// auto-grading and answer-reveal rules. Pure: used by the `api` Edge Function (the only place an attempt is
// scored), the web app (authoring checks, student UI) and tests. Answer keys never leave the server for a
// student until the reveal rule allows it.

/** Question kinds supported in R1. IELTS matching / table completion stay R2 (FR-E02). */
export const QUESTION_KINDS = ['single', 'multi', 'tfng', 'ynng', 'gap'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

export const TFNG = ['true', 'false', 'not_given'] as const;
export const YNNG = ['yes', 'no', 'not_given'] as const;

/** When students see correct answers and explanations (FR-E05: after due by default). */
export const ANSWER_REVEAL = ['after_due', 'after_submit', 'never'] as const;
export type AnswerReveal = (typeof ANSWER_REVEAL)[number];

export const QUIZ_LIMITS = {
  maxQuestions: 50,
  minOptions: 2,
  maxOptions: 8,
  maxPoints: 10,
  maxAttempts: 10,
  maxGapVariants: 10,
  maxGapWords: 5,
  promptMax: 2000,
  optionMax: 300,
} as const;

/** A question with its key, as the teacher authors it and as `task_questions` stores it. */
export interface Question {
  id: string;
  kind: QuestionKind;
  prompt: string;
  /** single / multi only. */
  options?: string[];
  /** single: option index; multi: option indices; tfng/ynng: the label; gap: accepted variants. */
  answer: number | number[] | string | string[];
  /** gap only: "NO MORE THAN N WORDS". */
  wordLimit?: number | null;
  explanation?: string | null;
  points: number;
}

/** What a student receives before the reveal: no answer, no explanation. */
export type PublicQuestion = Omit<Question, 'answer' | 'explanation'>;

/** Student answers: question id → option index / indices / label / typed text. */
export type Answer = number | number[] | string;
export type Answers = Record<string, Answer | null | undefined>;

export interface QuestionResult { id: string; answered: boolean; correct: boolean; points: number; earned: number }
export interface QuizScore { score: number; maxScore: number; pct: number | null; answered: number; total: number; results: QuestionResult[] }

// ------------------------------------------------------------------ validation (authoring)

export type QuestionErrorCode =
  | 'too_many_questions' | 'duplicate_id' | 'kind' | 'prompt_required' | 'prompt_too_long' | 'options_count'
  | 'option_empty' | 'answer_required' | 'answer_out_of_range' | 'gap_variant_too_long' | 'word_limit' | 'points';

export interface QuestionError { index: number; code: QuestionErrorCode }

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Every problem in a question set, by position. Empty array = valid. A quiz needs at least one question to be submittable. */
export function validateQuestions(qs: readonly Question[]): QuestionError[] {
  const errs: QuestionError[] = [];
  if (qs.length > QUIZ_LIMITS.maxQuestions) errs.push({ index: -1, code: 'too_many_questions' });
  const seen = new Set<string>();
  qs.forEach((q, index) => {
    const add = (code: QuestionErrorCode) => errs.push({ index, code });
    if (seen.has(q.id)) add('duplicate_id');
    seen.add(q.id);
    if (!QUESTION_KINDS.includes(q.kind)) { add('kind'); return; }
    if (!q.prompt?.trim()) add('prompt_required');
    else if (q.prompt.length > QUIZ_LIMITS.promptMax) add('prompt_too_long');
    if (!isInt(q.points) || q.points < 1 || q.points > QUIZ_LIMITS.maxPoints) add('points');

    switch (q.kind) {
      case 'single':
      case 'multi': {
        const opts = q.options ?? [];
        if (opts.length < QUIZ_LIMITS.minOptions || opts.length > QUIZ_LIMITS.maxOptions) add('options_count');
        if (opts.some((o) => !o?.trim() || o.length > QUIZ_LIMITS.optionMax)) add('option_empty');
        const picks = q.kind === 'single' ? [q.answer] : q.answer;
        if (!Array.isArray(picks) || picks.length === 0 || (q.kind === 'single' && !isInt(q.answer))) { add('answer_required'); break; }
        if (picks.some((i) => !isInt(i) || i < 0 || i >= opts.length) || new Set(picks).size !== picks.length) add('answer_out_of_range');
        break;
      }
      case 'tfng':
      case 'ynng': {
        const labels: readonly string[] = q.kind === 'tfng' ? TFNG : YNNG;
        if (typeof q.answer !== 'string' || !labels.includes(q.answer)) add('answer_required');
        break;
      }
      case 'gap': {
        const variants = Array.isArray(q.answer) ? q.answer.filter((v): v is string => typeof v === 'string') : [];
        const clean = variants.map(normalizeGap).filter(Boolean);
        if (clean.length === 0 || clean.length !== (q.answer as unknown[]).length || clean.length > QUIZ_LIMITS.maxGapVariants) add('answer_required');
        if (q.wordLimit != null && (!isInt(q.wordLimit) || q.wordLimit < 1 || q.wordLimit > QUIZ_LIMITS.maxGapWords)) add('word_limit');
        else if (q.wordLimit && clean.some((v) => v.split(' ').length > q.wordLimit!)) add('gap_variant_too_long');
        break;
      }
    }
  });
  return errs;
}

// ------------------------------------------------------------------ grading (FR-E02 / FR-E04)

/** Gap fill: case- and whitespace-insensitive (FR-E02); curly quotes folded, trailing full stop ignored. */
export function normalizeGap(s: string): string {
  return s.normalize('NFC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .trim().replace(/\s+/g, ' ').replace(/[.]+$/, '').toLowerCase();
}

export function isAnswered(q: PublicQuestion, a: Answer | null | undefined): boolean {
  if (a === null || a === undefined) return false;
  if (q.kind === 'multi') return Array.isArray(a) && a.length > 0;
  if (q.kind === 'gap') return typeof a === 'string' && normalizeGap(a) !== '';
  return q.kind === 'single' ? isInt(a) : typeof a === 'string' && a !== '';
}

/** Is this one answer correct? Multi-select is all-or-nothing, as in the IELTS test. */
export function isCorrect(q: Question, a: Answer | null | undefined): boolean {
  if (!isAnswered(q, a)) return false;
  switch (q.kind) {
    case 'single': return a === q.answer;
    case 'multi': {
      const want = [...(q.answer as number[])].sort((x, y) => x - y);
      const got = [...new Set(a as number[])].sort((x, y) => x - y);
      return want.length === got.length && want.every((v, i) => v === got[i]);
    }
    case 'tfng':
    case 'ynng': return a === q.answer;
    case 'gap': {
      const typed = normalizeGap(a as string);
      if (q.wordLimit && typed.split(' ').length > q.wordLimit) return false;
      return (q.answer as string[]).some((v) => normalizeGap(v) === typed);
    }
  }
}

/** Score one attempt. `pct` is rounded to an integer; null when the quiz has no points (cannot happen after validation). */
export function scoreQuiz(qs: readonly Question[], answers: Answers): QuizScore {
  const results = qs.map((q): QuestionResult => {
    const a = answers[q.id];
    const correct = isCorrect(q, a);
    return { id: q.id, answered: isAnswered(q, a), correct, points: q.points, earned: correct ? q.points : 0 };
  });
  const score = results.reduce((s, r) => s + r.earned, 0);
  const maxScore = results.reduce((s, r) => s + r.points, 0);
  return {
    score, maxScore, pct: maxScore > 0 ? Math.round((score / maxScore) * 100) : null,
    answered: results.filter((r) => r.answered).length, total: qs.length, results,
  };
}

/** Keep only answers to known questions and of the right shape (input hygiene before storing). */
export function sanitizeAnswers(qs: readonly PublicQuestion[], answers: Answers): Record<string, Answer> {
  const out: Record<string, Answer> = {};
  for (const q of qs) {
    const a = answers[q.id];
    if (!isAnswered(q, a)) continue;
    if (q.kind === 'multi') out[q.id] = [...new Set(a as number[])].filter((i) => isInt(i) && i >= 0 && i < (q.options?.length ?? 0)).sort((x, y) => x - y);
    else if (q.kind === 'single') { if ((a as number) >= 0 && (a as number) < (q.options?.length ?? 0)) out[q.id] = a as number; }
    else if (q.kind === 'gap') out[q.id] = (a as string).trim().slice(0, 200);
    else if ((q.kind === 'tfng' ? TFNG : YNNG).includes(a as never)) out[q.id] = a as string;
  }
  return out;
}

export const publicQuestion = ({ answer: _a, explanation: _e, ...q }: Question): PublicQuestion => q;

// ------------------------------------------------------------------ attempts and reveal (FR-D05, FR-E05)

export interface RevealInput { reveal: AnswerReveal; now: Date; dueAt: Date; attemptsUsed: number; maxAttempts: number | null }

/** May the student see keys and explanations now? Never before their first attempt. */
export function answersVisible({ reveal, now, dueAt, attemptsUsed, maxAttempts }: RevealInput): boolean {
  if (reveal === 'never' || attemptsUsed === 0) return false;
  if (now.getTime() > dueAt.getTime()) return true;
  // after_submit: once no attempts are left, so a retry can't copy the key.
  return reveal === 'after_submit' && maxAttempts !== null && attemptsUsed >= maxAttempts;
}

export const attemptsLeft = (used: number, max: number | null): number | null => (max === null ? null : Math.max(0, max - used));

// ------------------------------------------------------------------ teacher statistics (FR-E06, teacher only)

export interface QuestionStat { id: string; attempted: number; correct: number; pct: number | null }

/** Per-question correct rate over each student's counted (latest) attempt. Teacher screens only (BR-06). */
export function questionStats(qs: readonly Question[], latestAnswers: readonly Answers[]): QuestionStat[] {
  return qs.map((q) => {
    const attempted = latestAnswers.filter((a) => isAnswered(q, a[q.id])).length;
    const correct = latestAnswers.filter((a) => isCorrect(q, a[q.id])).length;
    return { id: q.id, attempted, correct, pct: latestAnswers.length ? Math.round((correct / latestAnswers.length) * 100) : null };
  });
}
