import { buildWeekCalendar, parseWeekParam, weekFigures } from '@domain/mod.ts';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ErrorBox, Loading, Pct } from '../components/States.tsx';
import { StatusChip } from '../components/StatusChip.tsx';
import { WeekNav } from '../components/WeekNav.tsx';
import { getStudentWeek, tenantSettings } from '../lib/api.ts';
import { currentWeek, formatClock, formatDate } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';

/**
 * The student's own week, Monday → Sunday, with the status of every task (BR-02, with icon + text, NFR-U04).
 * Only the student's own data is ever loaded (BR-06): no classmates, no averages, no ranks.
 */
export default function StudentCalendar() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const { today } = currentWeek();
  const week = parseWeekParam(params.get('week'), today);
  const { data, loading, error, reload } = useAsync(() => getStudentWeek(week), [week]);

  const s = tenantSettings();
  const days = data ? buildWeekCalendar(week, today, data.tasks, s) : [];
  const fig = data ? weekFigures(data.tasks, today) : null;

  return (
    <div className="stack-lg">
      <header className="stack">
        <h1>{t('calendar.myTitle')}</h1>
        <WeekNav weekStart={week} onChange={(w) => setParams({ week: w }, { replace: true })} />
      </header>

      {loading ? <Loading /> : error || !data ? <ErrorBox onRetry={reload} /> : (
        <>
          {fig && fig.assigned > 0 && (
            <section className="tiles" aria-label={t('calendar.summary')}>
              <div className="tile"><span className="tile__value"><Pct value={fig.completionPct} /></span><span className="tile__label">{t('report.completion')}</span>
                <span className="small muted">{t('report.doneOf', { done: fig.completed, total: fig.assigned - fig.excused })}</span></div>
              <div className="tile"><span className="tile__value"><Pct value={fig.onTimePct} /></span><span className="tile__label">{t('report.onTime')}</span></div>
            </section>
          )}
          {data.tasks.length === 0 && <p className="card muted">{t('calendar.noTasksWeek')}</p>}
          <ol className="weekcal">
            {days.map((d) => (
              <li key={d.date} className={`weekcal__day${d.isToday ? ' is-today' : ''}${!d.isTaskDay ? ' is-off' : ''}`} aria-current={d.isToday ? 'date' : undefined}>
                <h2 className="weekcal__head">
                  <span>{t(`weekdayLong.${d.isoDow}`)}</span> <span className="muted small">{formatDate(d.date)}</span>
                  {d.isToday && <span className="badge">{t('calendar.today')}</span>}
                </h2>
                {d.isCutoffDay && <p className="small cutoff-note">{t('calendar.cutoffNote', { time: s.cutoff.time })}</p>}
                {d.items.length === 0 ? (d.isTaskDay && <p className="muted small">{t('calendar.noTasksDay')}</p>) : (
                  <ul className="weekcal__tasks">
                    {d.items.map((task) => (
                      <li key={task.id}>
                        <Link to={`/task/${task.id}`} className="taskline">
                          <span className="taskline__top"><span className="badge">{t(`skill.${task.skill}`)}</span><StatusChip status={task.status} /></span>
                          <span className="taskline__title">{task.title}</span>
                          <span className="muted small">{t('calendar.dueAt', { time: formatClock(task.dueAt) })} · {t('today.minutes', { count: task.estMinutes })}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
