import { addDays, isoDowOf, notSubmittedOn } from '@domain/mod.ts';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ErrorBox, Loading, Pct } from '../components/States.tsx';
import { StatusChip } from '../components/StatusChip.tsx';
import { getTeacherDashboard, tenantSettings } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { currentWeek, formatDate } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { AlertView, ClassGrid } from '../lib/types.ts';

/** FR-I01: answer "who didn't submit yesterday?" within 30 seconds of opening the app. */
export default function TeacherDashboard() {
  const { t } = useTranslation();
  const can = useCan();
  const { data, loading, error, reload } = useAsync(getTeacherDashboard);
  if (loading) return <Loading />;
  if (error || !data) return <ErrorBox onRetry={reload} />;

  return (
    <div className="stack-lg">
      <header>
        <h1>{t('teacher.title')}</h1>
        <p className="muted">{t('teacher.weekOf', { date: formatDate(data.weekStart) })}</p>
        {can('report.review') && <Link to="/teacher/analytics" className="small">{t('impact.open')} →</Link>}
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

      <Yesterday grids={data.grids} />

      {can('alert.read') && <Alerts alerts={data.alerts} />}

      {data.grids.map((g) => <WeekGrid key={g.classId} grid={g} />)}
    </div>
  );
}

/** FR-G04 "+ dashboard": this week's BR-11 alerts with the facts behind them; thresholds come from tenant settings. */
function Alerts({ alerts }: { alerts: AlertView[] }) {
  const { t } = useTranslation();
  const s = tenantSettings();
  const label = (a: AlertView) => a.kind === 'consecutive_missed'
    ? t('teacher.alertKind.consecutive_missed', { count: s.alerts.consecutiveMissedDays })
    : t('teacher.alertKind.low_completion', { pct: s.alerts.lowCompletion.thresholdPct, day: t(`weekdayLong.${s.alerts.lowCompletion.isoDow}`) });
  const facts = (a: AlertView) => {
    if (a.detail.days?.length) return t('teacher.alertDays', { days: a.detail.days.map((d) => `${t(`weekday.${isoDowOf(d)}`)} ${formatDate(d)}`).join(', ') });
    if (a.detail.assignable !== undefined) return t('teacher.alertDone', { done: a.detail.completed ?? 0, total: a.detail.assignable });
    return null;
  };
  return (
    <section className="card stack">
      <h2>{t('teacher.alerts')}</h2>
      <p className="small muted">{t('teacher.alertsHint', { time: s.alerts.digestTime })}</p>
      {alerts.length === 0 ? <p className="muted">{t('teacher.noAlerts')}</p> : (
        <ul className="list">
          {alerts.map((a) => (
            <li key={a.id} className="list__item">
              <Link to={`/teacher/students/${a.studentId}`}><strong>{a.studentName}</strong></Link>
              <span className="muted small">{a.className}</span>
              <span className="badge badge--warn"><span aria-hidden="true">⚠ </span>{label(a)}</span>
              {!a.digested && <span className="badge">{t('teacher.alertNew')}</span>}
              {facts(a) && <span className="small">{facts(a)}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function WeekGrid({ grid }: { grid: ClassGrid }) {
  const { t } = useTranslation();
  const { today } = currentWeek();
  return (
    <section className="card">
      <div className="row row--between">
        <h2>{grid.className}</h2>
        <Link to={`/teacher/calendar?class=${grid.classId}`}>{t('teacher.openCalendar')}</Link>
      </div>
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

/** FR-I01: "who didn't submit yesterday?" answered at a glance (last task day before today). */
function Yesterday({ grids }: { grids: ClassGrid[] }) {
  const { t } = useTranslation();
  const { today } = currentWeek();
  let day = addDays(today, -1);
  if (isoDowOf(day) === 7) day = addDays(day, -1); // Sunday has no tasks (BR-01)
  const missing = grids.flatMap((g) => notSubmittedOn(g.rows, day).map((r) => ({ ...r, className: g.className })));
  const hadTasks = grids.some((g) => g.rows.some((r) => r.cells.some((c) => c.date === day && c.statuses.length > 0)));
  if (!hadTasks) return null;
  return (
    <section className="card">
      <h2>{t('teacher.notSubmitted', { day: `${t(`weekday.${isoDowOf(day)}`)} ${formatDate(day)}` })}</h2>
      {missing.length === 0 ? <p className="muted">{t('teacher.allSubmitted')}</p> : (
        <ul className="list">
          {missing.map((r) => (
            <li key={`${r.className}-${r.studentId}`} className="list__item">
              <Link to={`/teacher/students/${r.studentId}`}><strong>{r.name}</strong></Link>
              <span className="muted small">{r.className}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
