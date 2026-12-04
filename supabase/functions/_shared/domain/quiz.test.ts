import { describe, expect, it } from 'vitest';
import {
  answersVisible, attemptsLeft, isAnswered, isCorrect, normalizeGap, publicQuestion, questionStats, sanitizeAnswers, scoreQuiz,
  validateQuestions, type Question,
} from './quiz.ts';

const single: Question = { id: 'q1', kind: 'single', prompt: 'Pick B', options: ['A', 'B', 'C'], answer: 1, points: 1 };
const multi: Question = { id: 'q2', kind: 'multi', prompt: 'Pick A and C', options: ['A', 'B', 'C', 'D'], answer: [0, 2], points: 2 };
const tfng: Question = { id: 'q3', kind: 'tfng', prompt: 'The sky is green.', answer: 'false', points: 1, explanation: 'It is blue.' };
const ynng: Question = { id: 'q4', kind: 'ynng', prompt: 'The writer agrees.', answer: 'not_given', points: 1 };
const gap: Question = { id: 'q5', kind: 'gap', prompt: 'The ___ rose.', answer: ['carbon emissions', 'CO2 emissions'], wordLimit: 2, points: 1 };
const ALL = [single, multi, tfng, ynng, gap];

describe('validateQuestions (authoring)', () => {
  it('accepts a well-formed set', () => {
    expect(validateQuestions(ALL)).toEqual([]);
  });
  it('reports each problem with its index', () => {
    const bad: Question[] = [
      { ...single, prompt: ' ' },
      { ...single, id: 'x', options: ['only one'], answer: 0 },
      { ...multi, id: 'y', answer: [] },
      { ...multi, id: 'z', answer: [0, 9] },
      { ...tfng, id: 't', answer: 'yes' },
      { ...gap, id: 'g', answer: [] },
      { ...gap, id: 'g2', wordLimit: 1 },
      { ...gap, id: 'g3', wordLimit: 9 },
      { ...single, id: 'p', points: 0 },
      { ...single, id: 'p' },
      { ...single, id: 'e', options: ['A', ''] },
      { ...single, id: 's', answer: [1] },
      { ...single, id: 'k', kind: 'matching' as never },
      { ...multi, id: 'dup', answer: [1, 1] },
      { ...single, id: 'long', prompt: 'x'.repeat(2001) },
    ];
    expect(validateQuestions(bad)).toEqual([
      { index: 0, code: 'prompt_required' },
      { index: 1, code: 'options_count' },
      { index: 2, code: 'answer_required' },
      { index: 3, code: 'answer_out_of_range' },
      { index: 4, code: 'answer_required' },
      { index: 5, code: 'answer_required' },
      { index: 6, code: 'gap_variant_too_long' },
      { index: 7, code: 'word_limit' },
      { index: 8, code: 'points' },
      { index: 9, code: 'duplicate_id' },
      { index: 10, code: 'option_empty' },
      { index: 11, code: 'answer_required' },
      { index: 12, code: 'kind' },
      { index: 13, code: 'answer_out_of_range' },
      { index: 14, code: 'prompt_too_long' },
    ]);
  });
  it('caps the number of questions', () => {
    const many = Array.from({ length: 51 }, (_, i) => ({ ...single, id: `q${i}` }));
    expect(validateQuestions(many)).toContainEqual({ index: -1, code: 'too_many_questions' });
  });
});

describe('grading (FR-E02, FR-E04)', () => {
  it('normalises gap answers: case, whitespace, curly quotes, trailing full stop', () => {
    expect(normalizeGap('  Carbon   EMISSIONS. ')).toBe('carbon emissions');
    expect(normalizeGap('it’s')).toBe("it's");
  });
  it('marks each kind', () => {
    expect(isCorrect(single, 1)).toBe(true);
    expect(isCorrect(single, 0)).toBe(false);
    expect(isCorrect(multi, [2, 0])).toBe(true);
    expect(isCorrect(multi, [0])).toBe(false);          // all-or-nothing
    expect(isCorrect(multi, [0, 2, 3])).toBe(false);
    expect(isCorrect(tfng, 'false')).toBe(true);
    expect(isCorrect(ynng, 'no')).toBe(false);
    expect(isCorrect(gap, 'co2 Emissions')).toBe(true);
    expect(isCorrect(gap, 'the carbon emissions')).toBe(false); // over the word limit
    expect(isCorrect(gap, 'emissions')).toBe(false);
    expect(isCorrect(single, undefined)).toBe(false);
  });
  it('knows what counts as answered', () => {
    expect(isAnswered(multi, [])).toBe(false);
    expect(isAnswered(gap, '   ')).toBe(false);
    expect(isAnswered(single, '1' as never)).toBe(false);
    expect(isAnswered(tfng, '')).toBe(false);
    expect(isAnswered(tfng, null)).toBe(false);
  });
  it('scores with points and an integer percentage', () => {
    const s = scoreQuiz(ALL, { q1: 1, q2: [0, 2], q3: 'true', q5: 'carbon emissions' });
    expect(s).toMatchObject({ score: 4, maxScore: 6, pct: 67, answered: 4, total: 5 });
    expect(s.results.find((r) => r.id === 'q4')).toEqual({ id: 'q4', answered: false, correct: false, points: 1, earned: 0 });
    expect(scoreQuiz([], {}).pct).toBeNull();
  });
  it('drops unknown questions and malformed answers before storing', () => {
    expect(sanitizeAnswers(ALL, { q1: 7, q2: [2, 0, 2, 9], q3: 'maybe', q4: 'yes', q5: '  CO2 emissions ', zzz: 1 }))
      .toEqual({ q2: [0, 2], q4: 'yes', q5: 'CO2 emissions' });
    expect(sanitizeAnswers([single, tfng], { q1: 2, q3: 'not_given' })).toEqual({ q1: 2, q3: 'not_given' });
  });
  it('strips keys and explanations for students', () => {
    const p = publicQuestion(tfng);
    expect(p).not.toHaveProperty('answer');
    expect(p).not.toHaveProperty('explanation');
    expect(p.prompt).toBe(tfng.prompt);
  });
});

describe('answer reveal (FR-E05) and attempts (FR-D05)', () => {
  const due = new Date('2026-12-07T16:59:00Z');
  const before = new Date('2026-12-07T10:00:00Z');
  const after = new Date('2026-12-07T17:00:00Z');
  it('never shows keys before the first attempt or when set to never', () => {
    expect(answersVisible({ reveal: 'after_submit', now: after, dueAt: due, attemptsUsed: 0, maxAttempts: 1 })).toBe(false);
    expect(answersVisible({ reveal: 'never', now: after, dueAt: due, attemptsUsed: 1, maxAttempts: 1 })).toBe(false);
  });
  it('after_due: only once the due time has passed', () => {
    expect(answersVisible({ reveal: 'after_due', now: before, dueAt: due, attemptsUsed: 1, maxAttempts: 1 })).toBe(false);
    expect(answersVisible({ reveal: 'after_due', now: after, dueAt: due, attemptsUsed: 1, maxAttempts: 1 })).toBe(true);
  });
  it('after_submit: once no attempts are left (or after due)', () => {
    expect(answersVisible({ reveal: 'after_submit', now: before, dueAt: due, attemptsUsed: 1, maxAttempts: 2 })).toBe(false);
    expect(answersVisible({ reveal: 'after_submit', now: before, dueAt: due, attemptsUsed: 2, maxAttempts: 2 })).toBe(true);
    expect(answersVisible({ reveal: 'after_submit', now: before, dueAt: due, attemptsUsed: 5, maxAttempts: null })).toBe(false);
  });
  it('counts attempts left; null = unlimited', () => {
    expect(attemptsLeft(1, 3)).toBe(2);
    expect(attemptsLeft(4, 3)).toBe(0);
    expect(attemptsLeft(4, null)).toBeNull();
  });
});

describe('question statistics (teacher only)', () => {
  it('per-question correct rate over latest attempts', () => {
    const stats = questionStats([single, tfng], [{ q1: 1, q3: 'false' }, { q1: 0 }, {}]);
    expect(stats).toEqual([
      { id: 'q1', attempted: 2, correct: 1, pct: 33 },
      { id: 'q3', attempted: 1, correct: 1, pct: 33 },
    ]);
    expect(questionStats([single], [])[0].pct).toBeNull();
  });
});
