import { TFNG, YNNG, type Answer, type PublicQuestion } from '@domain/mod.ts';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { QuizReviewItem } from '../lib/types.ts';

const LETTERS = 'ABCDEFGH';
export const letter = (i: number) => LETTERS[i] ?? String(i + 1);

/** Human-readable correct answer for the review (option letters, TRUE/FALSE/NOT GIVEN labels, accepted gap variants). */
export function formatKey(q: PublicQuestion, key: QuizReviewItem['key'], label: (k: string) => string): string {
  if (key === null || key === undefined) return '';
  if (q.kind === 'single' && typeof key === 'number') return `${letter(key)}. ${q.options?.[key] ?? ''}`;
  if (q.kind === 'multi' && Array.isArray(key)) return (key as number[]).map((i) => `${letter(i)}. ${q.options?.[i] ?? ''}`).join('; ');
  if ((q.kind === 'tfng' || q.kind === 'ynng') && typeof key === 'string') return label(key);
  if (q.kind === 'gap' && Array.isArray(key)) return (key as string[]).join(' / ');
  return String(key);
}

/**
 * One question as the student sees it (also the teacher's preview). Native radio / checkbox / text inputs inside a
 * fieldset + legend, so screen readers announce the question with each choice (NFR-U04). In review mode the result is
 * shown with an icon AND text, never colour alone.
 */
export function QuizQuestion({ q, n, value, onChange, disabled = false, review }: {
  q: PublicQuestion; n: number; value: Answer | undefined; onChange?: (v: Answer | undefined) => void; disabled?: boolean; review?: QuizReviewItem | null;
}) {
  const { t } = useTranslation();
  const id = useId();
  const label = (k: string) => t(`quiz.label.${k}`);
  const set = (v: Answer | undefined) => onChange?.(v);
  const verdict = review ? (review.correct ? 'correct' : review.answered ? 'wrong' : 'blank') : null;

  return (
    <fieldset className={`card stack quizq${verdict ? ` quizq--${verdict}` : ''}`} aria-describedby={verdict ? `${id}-verdict` : undefined}>
      <legend className="quizq__legend">
        <span>{t('quiz.questionN', { n })}</span>
        <span className="badge">{t(`quiz.kind.${q.kind}`)}</span>
        <span className="muted small">{t('quiz.points', { count: q.points })}</span>
      </legend>
      <p className="prewrap quizq__prompt" lang="en">{q.prompt}</p>

      {(q.kind === 'single' || q.kind === 'multi') && (
        <div className="options" role="presentation">
          {q.kind === 'multi' && <p className="small muted">{t('quiz.chooseAll')}</p>}
          {(q.options ?? []).map((opt, i) => {
            const checked = q.kind === 'single' ? value === i : Array.isArray(value) && value.includes(i);
            const isKey = review && (q.kind === 'single' ? review.key === i : Array.isArray(review.key) && (review.key as number[]).includes(i));
            return (
              <label key={i} className={`option${checked ? ' option--checked' : ''}${isKey ? ' option--key' : ''}`}>
                <input
                  type={q.kind === 'single' ? 'radio' : 'checkbox'} name={id} checked={checked} disabled={disabled}
                  onChange={(e) => {
                    if (q.kind === 'single') set(i);
                    else {
                      const cur = Array.isArray(value) ? value : [];
                      const next = e.target.checked ? [...cur, i] : cur.filter((x) => x !== i);
                      set(next.length ? next.sort((a, b) => a - b) : undefined);
                    }
                  }} />
                <span className="option__letter" aria-hidden="true">{letter(i)}</span>
                <span lang="en">{opt}</span>
                {isKey && <span className="option__tag">{t('quiz.keyTag')}</span>}
              </label>
            );
          })}
        </div>
      )}

      {(q.kind === 'tfng' || q.kind === 'ynng') && (
        <div className="options options--row">
          {(q.kind === 'tfng' ? TFNG : YNNG).map((k) => (
            <label key={k} className={`option${value === k ? ' option--checked' : ''}${review?.key === k ? ' option--key' : ''}`}>
              <input type="radio" name={id} checked={value === k} disabled={disabled} onChange={() => set(k)} />
              <span>{label(k)}</span>
              {review?.key === k && <span className="option__tag">{t('quiz.keyTag')}</span>}
            </label>
          ))}
        </div>
      )}

      {q.kind === 'gap' && (
        <label className="field">
          <span>{q.wordLimit ? t('quiz.gapLimit', { count: q.wordLimit }) : t('quiz.gapAnswer')}</span>
          <input
            type="text" lang="en" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={200} disabled={disabled}
            value={typeof value === 'string' ? value : ''} onChange={(e) => set(e.target.value || undefined)} />
        </label>
      )}

      {review && (
        <div id={`${id}-verdict`} className={`verdict verdict--${verdict}`} role="note">
          <strong><span aria-hidden="true">{verdict === 'correct' ? '✓ ' : verdict === 'wrong' ? '✕ ' : '○ '}</span>{t(`quiz.verdict.${verdict}`)}</strong>
          {review.key !== null && !review.correct && <p className="small">{t('quiz.correctAnswer', { answer: formatKey(q, review.key, label) })}</p>}
          {review.explanation && <p className="small prewrap" lang="en">{review.explanation}</p>}
        </div>
      )}
    </fieldset>
  );
}
