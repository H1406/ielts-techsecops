import { isAnswered, type Answer, type SubmissionStatus } from '@domain/mod.ts';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getStudentQuiz, submitQuiz } from '../lib/api.ts';
import { formatDateTime } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { QuizAttemptResult, StudentQuiz } from '../lib/types.ts';
import { QuizQuestion } from './QuizQuestion.tsx';
import { ErrorBox, Loading } from './States.tsx';

type Answers = Record<string, Answer>;
const draftKey = (taskId: string) => `teachsecops.quiz.${taskId}`;

function loadDraft(taskId: string): Answers {
  try { return JSON.parse(sessionStorage.getItem(draftKey(taskId)) ?? '{}') as Answers; } catch { return {}; }
}

/**
 * FR-HW03/HW04: answer an online quiz (MCQ, True/False/Not given, gap fill) and get the score at once.
 * The key never reaches the browser before the reveal rule allows (FR-E05). Answers are kept in session storage
 * while working, so a reload or a dropped connection does not lose them; "submitted" is shown only after the server
 * has stored the attempt (NFR-R03).
 */
export function QuizForm({ taskId, onDone, onError }: { taskId: string; onDone: (s: SubmissionStatus) => void; onError: (e: unknown) => void }) {
  const { t } = useTranslation();
  const quiz = useAsync(() => getStudentQuiz(taskId), [taskId]);
  if (quiz.loading) return <Loading />;
  if (quiz.error || !quiz.data) return <ErrorBox onRetry={quiz.reload} />;
  if (quiz.data.questions.length === 0) return <p className="muted">{t('quiz.noQuestions')}</p>;
  return <Quiz q={quiz.data} taskId={taskId} onDone={onDone} onError={onError} />;
}

function Quiz({ q, taskId, onDone, onError }: { q: StudentQuiz; taskId: string; onDone: (s: SubmissionStatus) => void; onError: (e: unknown) => void }) {
  const { t } = useTranslation();
  const [answering, setAnswering] = useState(q.attempts.length === 0 && q.canAttempt);
  const [answers, setAnswers] = useState<Answers>(() => loadDraft(taskId));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<QuizAttemptResult | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  useEffect(() => { sessionStorage.setItem(draftKey(taskId), JSON.stringify(answers)); }, [answers, taskId]);
  useEffect(() => { if (result) resultRef.current?.focus(); }, [result]);

  const answered = q.questions.filter((x) => isAnswered(x, answers[x.id])).length;
  const total = q.questions.length;
  const unanswered = total - answered;

  const submit = async () => {
    if (unanswered > 0 && !confirming) { setConfirming(true); return; }
    setBusy(true);
    try {
      const r = await submitQuiz(taskId, answers);
      sessionStorage.removeItem(draftKey(taskId));
      setResult(r);
      setAnswering(false);
      setConfirming(false);
      onDone(r.status);
    } catch (e) {
      const code = (e as { code?: string }).code;
      onError(code === 'attempts_exhausted' || code === 'closed' || code === 'no_questions' ? Object.assign(new Error(code), { reason: `quiz_${code}` }) : e);
    } finally { setBusy(false); }
  };

  const reviewOf = (id: string) => (result?.review ?? q.review)?.find((r) => r.id === id) ?? null;
  const last = result ? { score: result.score, maxScore: result.maxScore, pct: result.pct } : q.attempts.at(-1) ?? null;
  const left = result ? result.attemptsLeft : q.attemptsLeft;
  const canRetry = (result ? left !== 0 : q.canAttempt);
  const review = result?.review ?? q.review;
  const revealHint = q.task.answerReveal === 'never' ? t('quiz.revealNever')
    : q.task.answerReveal === 'after_submit' ? t('quiz.revealAfterSubmit') : t('quiz.revealAfterDue', { time: formatDateTime(q.task.dueAt) });

  if (!answering) {
    return (
      <div className="stack">
        {last && (
          <div ref={resultRef} tabIndex={-1} className="score card--note card" role="status" aria-live="polite">
            <p className="score__big"><strong>{t('quiz.score', { score: last.score, max: last.maxScore })}</strong>{last.pct !== null && <span> · {last.pct}%</span>}</p>
            <p className="small">{result ? t('quiz.answeredOf', { answered: result.answered, total: result.total }) : t('quiz.lastAttempt')}</p>
          </div>
        )}
        {q.attempts.length > 1 && !result && (
          <ol className="list small">
            {q.attempts.map((a) => (
              <li key={a.attemptNo} className="list__item list__item--row">
                <span>{t('quiz.attemptN', { n: a.attemptNo, time: formatDateTime(a.createdAt) })}</span>
                <strong>{t('quiz.score', { score: a.score, max: a.maxScore })}</strong>
              </li>
            ))}
          </ol>
        )}
        {!review && <p className="small muted">{revealHint}</p>}
        <p className="small">{left === null ? t('quiz.unlimited') : t('quiz.attemptsLeft', { count: left })}</p>
        {canRetry && (
          <button type="button" className="btn btn--primary btn--block" onClick={() => { setAnswering(true); setResult(null); if (!Object.keys(answers).length && q.lastAnswers) setAnswers(q.lastAnswers); }}>
            {q.attempts.length || result ? t('quiz.retry') : t('quiz.start')}
          </button>
        )}
        {review && (
          <section className="stack" aria-labelledby="review-h">
            <h3 id="review-h">{t('quiz.reviewTitle')}</h3>
            {q.questions.map((x, i) => (
              <QuizQuestion key={x.id} q={x} n={i + 1} value={(result ? answers : q.lastAnswers ?? {})[x.id]} disabled review={reviewOf(x.id)} />
            ))}
          </section>
        )}
      </div>
    );
  }

  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
      <div className="progress" aria-live="polite">
        <div className="progress__bar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={answered} aria-label={t('quiz.progressLabel')}>
          <span style={{ width: `${total ? (answered / total) * 100 : 0}%` }} />
        </div>
        <span className="small">{t('quiz.answeredOf', { answered, total })}</span>
      </div>
      <p className="small muted">
        {q.task.maxAttempts === null ? t('quiz.unlimited') : t('quiz.attemptsLeft', { count: q.attemptsLeft ?? 0 })} · {revealHint}
      </p>
      {q.questions.map((x, i) => (
        <QuizQuestion key={x.id} q={x} n={i + 1} value={answers[x.id]}
          onChange={(v) => { setConfirming(false); setAnswers((a) => { const n = { ...a }; if (v === undefined) delete n[x.id]; else n[x.id] = v; return n; }); }} />
      ))}
      {confirming && <p className="notice" role="alert">{t('quiz.confirmUnanswered', { count: unanswered })}</p>}
      <div className="sticky-actions">
        <button type="submit" className="btn btn--primary btn--block" disabled={busy}>
          {busy ? t('task.sending') : confirming ? t('quiz.submitAnyway') : t('quiz.submit')}
        </button>
        {q.attempts.length > 0 && <button type="button" className="btn btn--ghost btn--block" onClick={() => setAnswering(false)}>{t('quiz.cancel')}</button>}
      </div>
    </form>
  );
}
