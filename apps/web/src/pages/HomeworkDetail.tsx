import { isoDowOf } from '@domain/mod.ts';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router';
import { formatKey, letter } from '../components/QuizQuestion.tsx';
import { ErrorBox, Loading, Notice, Pct } from '../components/States.tsx';
import { StatusChip } from '../components/StatusChip.tsx';
import { getHomework, getHomeworkResults, signTaskMedia } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { formatDate, formatDateTime } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';

/**
 * FR-HW05: one homework for the teacher: who has done it (BR-02 status chips with text), scores of the counted
 * (latest) attempt, and the correct rate per question so the next lesson can target the hardest items.
 * Teacher only: students never see classmates' results (BR-06).
 */
export default function HomeworkDetail() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const can = useCan();
  const location = useLocation();
  const flash = location.state as { created?: number; held?: number; releaseNow?: boolean; saved?: boolean } | null;
  const hw = useAsync(() => getHomework(id), [id]);
  const res = useAsync(() => getHomeworkResults(id), [id]);
  const media = useAsync(() => (hw.data?.task.promptMedia.length ? signTaskMedia(hw.data.task.promptMedia) : Promise.resolve([])), [hw.data?.task.id]);

  if (hw.loading || res.loading) return <Loading />;
  if (hw.error || res.error) return <ErrorBox onRetry={() => { hw.reload(); res.reload(); }} />;
  if (!hw.data || !res.data) return <p>{t('app.notFound')}</p>;
  const { task, questions } = hw.data;
  const r = res.data;
  const isQuiz = task.evidenceType === 'auto_graded';
  const label = (k: string) => t(`quiz.label.${k}`);

  return (
    <div className="stack-lg">
      <Link to={`/teacher/homework?week=${task.weekStart}`} className="back">← {t('homework.title')}</Link>
      {flash?.created && (
        <Notice kind="ok" text={flash.held ? t('homework.createdHeld', { count: flash.created }) : flash.releaseNow ? t('homework.createdOpen', { count: flash.created }) : t('homework.createdScheduled', { count: flash.created })} />
      )}
      {flash?.saved && <Notice kind="ok" text={t('homework.saved')} />}

      <header className="stack">
        <div className="row row--between">
          <span className="badge">{t(`skill.${task.skill}`)}</span>
          {can('challenge.write') && <Link className="btn btn--sm" to={`/teacher/homework/${task.id}/edit`}>{t('homework.edit')}</Link>}
        </div>
        <h1 lang="en">{task.title}</h1>
        <p className="muted small">
          {task.className} · {t(`weekdayLong.${isoDowOf(task.taskDate)}`)} {formatDate(task.taskDate)} · {t('homework.dueAt', { time: formatDateTime(task.dueAt) })}
          {' · '}{isQuiz ? t('homework.quizCount', { count: questions.length }) : t(`evidence.${task.evidenceType}`)}
        </p>
        {!task.releasedAt && <span className="badge badge--warn">{t('homework.notReleased')}</span>}
      </header>

      <div className={`tiles${isQuiz ? ' tiles--3' : ''}`}>
        <div className="tile tile--accent">
          <span className="tile__value"><Pct value={r.summary.completionPct} /></span>
          <span className="tile__label">{t('homework.completion', { done: r.summary.completed, total: r.summary.assigned })}</span>
        </div>
        <div className="tile">
          <span className="tile__value"><Pct value={r.summary.onTimePct} /></span>
          <span className="tile__label">{t('homework.onTime')}</span>
        </div>
        {isQuiz && (
          <div className="tile">
            <span className="tile__value"><Pct value={r.summary.avgScorePct} /></span>
            <span className="tile__label">{t('homework.avgScore')}</span>
          </div>
        )}
      </div>

      {(task.prompt || (media.data?.length ?? 0) > 0) && (
        <details className="card">
          <summary>{t('homework.showPrompt')}</summary>
          <p className="prewrap" lang="en">{task.prompt}</p>
          {media.data?.map((m, i) => (m.type === 'image'
            ? <img key={m.url} src={m.url} alt={t('task.promptImageN', { n: i + 1 })} className="prompt__img" loading="lazy" />
            : <p key={m.url}><a href={m.url} target="_blank" rel="noreferrer noopener">{m.url}</a></p>))}
        </details>
      )}

      <section className="card stack" aria-labelledby="hw-students">
        <h2 id="hw-students">{t('homework.students')}</h2>
        {r.students.length === 0 ? <p className="muted">{t('homework.noStudents')}</p> : (
          <div className="table-scroll">
            <table className="results">
              <thead>
                <tr>
                  <th scope="col">{t('homework.colStudent')}</th>
                  <th scope="col">{t('homework.colStatus')}</th>
                  <th scope="col">{isQuiz ? t('homework.colScore') : t('homework.colWork')}</th>
                  {isQuiz && <th scope="col">{t('homework.colAttempts')}</th>}
                  <th scope="col">{t('homework.colWhen')}</th>
                </tr>
              </thead>
              <tbody>
                {r.students.map((s) => (
                  <tr key={s.studentId}>
                    <th scope="row"><Link to={`/teacher/students/${s.studentId}`}>{s.name}</Link></th>
                    <td><StatusChip status={s.status} /></td>
                    <td>{isQuiz
                      ? (s.score !== null ? <span>{t('quiz.score', { score: s.score, max: s.maxScore })} <span className="muted">({s.pct}%)</span></span> : '—')
                      : s.fileCount ? t('task.files', { count: s.fileCount }) : s.wordCount ? t('task.words', { count: s.wordCount }) : '—'}</td>
                    {isQuiz && <td>{s.attempts || '—'}</td>}
                    <td className="small">{s.evidenceAt ? formatDateTime(s.evidenceAt) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(task.skill === 'writing' || task.skill === 'speaking') && can('submission.grade') && (
          <Link className="btn" to="/teacher/grading">{t('homework.goGrade')}</Link>
        )}
      </section>

      {isQuiz && questions.length > 0 && (
        <section className="card stack" aria-labelledby="hw-qstats">
          <h2 id="hw-qstats">{t('homework.questionStats')}</h2>
          <p className="small muted">{t('homework.questionStatsHelp')}</p>
          <ol className="list qstats">
            {questions.map((q, i) => {
              const st = r.questions.find((x) => x.id === q.id);
              const pct = st?.pct ?? null;
              return (
                <li key={q.id} className="list__item qstats__item">
                  <div className="qstats__head">
                    <strong>{t('quiz.questionN', { n: i + 1 })}</strong>
                    <span className="badge">{t(`quiz.kind.${q.kind}`)}</span>
                    {pct !== null && pct < 50 && <span className="badge badge--warn">{t('homework.hard')}</span>}
                  </div>
                  <p className="small" lang="en">{q.prompt}</p>
                  <p className="small">{t('homework.key')}: <strong lang="en">{formatKey(q, q.answer, label)}</strong></p>
                  {q.options && (
                    <p className="small muted" lang="en">{q.options.map((o, k) => `${letter(k)}. ${o}`).join(' · ')}</p>
                  )}
                  <div className="meter">
                    <div className="meter__track" aria-hidden="true"><span style={{ width: `${pct ?? 0}%` }} /></div>
                    <span className="small">{st ? t('homework.correctOf', { correct: st.correct, total: r.students.filter((s) => s.attempts > 0).length, pct: pct ?? 0 }) : '—'}</span>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}
