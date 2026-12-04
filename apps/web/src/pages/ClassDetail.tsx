import { isoDowOf } from '@domain/mod.ts';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { ErrorBox, Loading, Pct } from '../components/States.tsx';
import { getClassDetail } from '../lib/api.ts';
import { formatDate } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';

export default function ClassDetail() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const { data, loading, error, reload } = useAsync(() => getClassDetail(id), [id]);
  if (loading) return <Loading />;
  if (error) return <ErrorBox onRetry={reload} />;
  if (!data) return <p>{t('app.notFound')}</p>;
  const { summary, roster, challenge } = data;

  return (
    <div className="stack-lg">
      <Link to="/teacher/classes" className="back">← {t('classes.back')}</Link>
      <header>
        <h1>{summary.name}</h1>
        <p className="muted">
          {summary.bandMin !== null && summary.bandMax !== null && <>{t('classes.band', { min: summary.bandMin, max: summary.bandMax })} · </>}
          {t('classes.students', { count: roster.length })}
        </p>
      </header>

      <section className="card">
        <h2>{t('classes.roster')}</h2>
        <div className="table-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th scope="col">{t('teacher.student')}</th>
                <th scope="col">{t('teacher.completion')}</th>
                <th scope="col">{t('classes.baseline')}</th>
                <th scope="col">{t('classes.progress')}</th>
              </tr>
            </thead>
            <tbody>
              {roster.map((r) => (
                <tr key={r.studentId}>
                  <th scope="row">{r.name}</th>
                  <td><Pct value={r.completionPct} /></td>
                  {/* BR-07: no baseline → hide progress and prompt the teacher */}
                  <td>{r.baselineOverall ?? <span className="badge badge--warn">{t('classes.noBaseline')}</span>}</td>
                  <td>{r.progressOverall === null ? '—' : `${r.progressOverall > 0 ? '+' : ''}${r.progressOverall}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>{t('classes.thisWeek')}</h2>
        {!challenge ? <p className="muted">{t('classes.noChallenge')}</p> : (
          <>
            <p>{t('classes.theme', { theme: challenge.theme })}</p>
            <ul className="list">
              {challenge.tasks.map((task) => (
                <li key={task.id} className="list__item">
                  <span className="badge">{t(`weekday.${isoDowOf(task.taskDate)}`)} {formatDate(task.taskDate)}</span>
                  <span>{task.title}</span>
                  <span className="muted small">{t(`skill.${task.skill}`)} · {t('today.minutes', { count: task.estMinutes })}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
