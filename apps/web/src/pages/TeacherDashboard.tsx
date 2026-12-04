import { isoDowOf } from '@domain/mod.ts';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ErrorBox, Loading, Pct } from '../components/States.tsx';
import { StatusChip } from '../components/StatusChip.tsx';
import { getTeacherDashboard } from '../lib/api.ts';
import { currentWeek, formatDate } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { ClassGrid } from '../lib/types.ts';

/** FR-I01: answer "who didn't submit yesterday?" within 30 seconds of opening the app. */
export default function TeacherDashboard() {
  const { t } = useTranslation();
  const { data, loading, error, reload } = useAsync(getTeacherDashboard);
  if (loading) return <Loading />;
  if (error || !data) return <ErrorBox onRetry={reload} />;

  return (
    <div className="stack-lg">
      <header>
        <h1>{t('teacher.title')}</h1>
        <p className="muted">{t('teacher.weekOf', { date: formatDate(data.weekStart) })}</p>
      </header>

      <section className="tiles" aria-label={t('teacher.classCompletion')}>
        {data.classes.map((c) => (
          <Link key={c.id} to={`/teacher/classes/${c.id}`} className="tile">
            <span className="tile__value"><Pct value={c.completionPct} /></span>
            <span className="tile__label">{c.name}</span>
          </Link>
        ))}
        <div className="tile tile--accent">
          <span className="tile__value">{data.pendingGrading}</span>
          <span className="tile__label">{t('teacher.pendingGrading')}</span>
        </div>
      </section>

      <section className="card">
        <h2>{t('teacher.alerts')}</h2>
        {data.alerts.length === 0 ? <p className="muted">{t('teacher.noAlerts')}</p> : (
          <ul className="list">
            {data.alerts.map((a) => (
              <li key={a.id} className="list__item">
                <strong>{a.studentName}</strong>
                <span className="muted small">{a.className}</span>
                <span className="badge badge--warn">{t(`teacher.alertKind.${a.kind}`)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.grids.map((g) => <WeekGrid key={g.classId} grid={g} />)}
    </div>
  );
}

function WeekGrid({ grid }: { grid: ClassGrid }) {
  const { t } = useTranslation();
  const { today } = currentWeek();
  return (
    <section className="card">
      <h2>{grid.className}</h2>
      <div className="table-scroll" tabIndex={0} role="region" aria-label={t('teacher.gridCaption', { name: grid.className })}>
        <table className="grid">
          <caption className="sr-only">{t('teacher.gridCaption', { name: grid.className })}</caption>
          <thead>
            <tr>
              <th scope="col">{t('teacher.student')}</th>
              {grid.days.map((d) => (
                <th scope="col" key={d} className={d === today ? 'is-today' : undefined}>
                  {t(`weekday.${isoDowOf(d)}`)}<br /><span className="muted small">{formatDate(d)}</span>
                </th>
              ))}
              <th scope="col">{t('teacher.completion')}</th>
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((r) => (
              <tr key={r.studentId}>
                <th scope="row">{r.name}</th>
                {r.cells.map((c) => (
                  <td key={c.date} className={c.date === today ? 'is-today' : undefined}>
                    {c.statuses.length === 0
                      ? <span className="muted" aria-label={t('teacher.noTask')}>·</span>
                      : c.statuses.map((s, i) => <StatusChip key={i} status={s} compact />)}
                  </td>
                ))}
                <td><Pct value={r.completionPct} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
