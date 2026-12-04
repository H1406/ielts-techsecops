import {
  buildWeekCalendar, doneOf, isCompleted, isoDowOf, parseWeekParam, weekFigures, type CalendarDay, type SubmissionStatus,
} from '@domain/mod.ts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { Sheet } from '../components/Sheet.tsx';
import { ErrorBox, Loading, Pct } from '../components/States.tsx';
import { StatusChip, StatusLegend } from '../components/StatusChip.tsx';
import { WeekNav } from '../components/WeekNav.tsx';
import { getClassCalendar, listClasses, tenantSettings } from '../lib/api.ts';
import { currentWeek, formatDate, formatDateTime } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { CalendarTask, ClassCalendar } from '../lib/types.ts';

const wide = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 760px)').matches;

/**
 * Class calendar (FR-I01): every student × day of a week with each task's BR-02 status, as a grid on wide
 * screens and a day-by-day list on phones (NFR-U01). Staff only; students see their own calendar.
 */
export default function TeacherCalendar() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const { today } = currentWeek();
  const week = parseWeekParam(params.get('week'), today);
  const classes = useAsync(listClasses);
  const classId = params.get('class') ?? classes.data?.[0]?.id ?? '';
  const cal = useAsync(() => (classId ? getClassCalendar(classId, week) : Promise.resolve(null)), [classId, week]);
  const [view, setView] = useState<'grid' | 'day'>(() => (wide() ? 'grid' : 'day'));

  const set = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); n.set(k, v); return n; }, { replace: true });

  if (classes.loading) return <Loading />;
  if (classes.error || !classes.data) return <ErrorBox onRetry={classes.reload} />;
  if (classes.data.length === 0) return <p className="muted">{t('classes.empty')}</p>;

  return (
    <div className="stack-lg">
      <header className="stack">
        <h1>{t('calendar.classTitle')}</h1>
        <div className="toolbar">
          <label className="field field--inline">
            <span>{t('calendar.class')}</span>
            <select value={classId} onChange={(e) => set('class', e.target.value)}>
              {classes.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <div className="segmented" role="group" aria-label={t('calendar.viewAs')}>
            <button type="button" aria-pressed={view === 'grid'} onClick={() => setView('grid')}>{t('calendar.viewWeek')}</button>
            <button type="button" aria-pressed={view === 'day'} onClick={() => setView('day')}>{t('calendar.viewDay')}</button>
          </div>
        </div>
        <WeekNav weekStart={week} onChange={(w) => set('week', w)} />
      </header>

      {cal.loading ? <Loading /> : cal.error ? <ErrorBox onRetry={cal.reload} /> : !cal.data ? <p>{t('app.notFound')}</p> : (
        <CalendarBody cal={cal.data} view={view} />
      )}
    </div>
  );
}

interface Selected { studentName: string; task: CalendarTask; status: SubmissionStatus; evidenceAt: string | null }

function CalendarBody({ cal, view }: { cal: ClassCalendar; view: 'grid' | 'day' }) {
  const { t } = useTranslation();
  const { today } = currentWeek();
  const [selected, setSelected] = useState<Selected | null>(null);
  const days = buildWeekCalendar(cal.weekStart, today, cal.tasks, tenantSettings());

  const figures = cal.rows.map((r) => weekFigures(cal.tasks.flatMap((task) => {
    const c = r.byTask[task.id];
    return c ? [{ taskDate: task.taskDate, dueAt: task.dueAt, status: c.status, evidenceAt: c.evidenceAt }] : [];
  }), today));
  const avg = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x !== null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };

  if (cal.tasks.length === 0) {
    return (
      <div className="card stack">
        <p className="muted">{t('calendar.noChallenge')}</p>
        <Link className="btn btn--primary" to={`/teacher/challenges/new?class=${cal.classId}&week=${cal.weekStart}`}>{t('authoring.create')}</Link>
      </div>
    );
  }

  return (
    <>
      <section className="tiles tiles--3" aria-label={t('calendar.summary')}>
        <div className="tile"><span className="tile__value"><Pct value={avg(figures.map((f) => f.completionPct))} /></span><span className="tile__label">{t('report.completion')}</span></div>
        <div className="tile"><span className="tile__value"><Pct value={avg(figures.map((f) => f.onTimePct))} /></span><span className="tile__label">{t('report.onTime')}</span></div>
        <div className="tile"><span className="tile__value">{cal.rows.length}</span><span className="tile__label">{t('teacher.student')}</span></div>
      </section>
      {cal.theme && <p>{t('classes.theme', { theme: cal.theme })} · <Link to={`/teacher/challenges/new?class=${cal.classId}&week=${cal.weekStart}`}>{t('authoring.edit')}</Link></p>}
      <StatusLegend />

      {view === 'grid' ? (
        <div className="table-scroll" tabIndex={0} role="region" aria-label={t('teacher.gridCaption', { name: cal.className })}>
          <table className="grid calendar-grid">
            <caption className="sr-only">{t('teacher.gridCaption', { name: cal.className })}</caption>
            <thead>
              <tr>
                <th scope="col">{t('teacher.student')}</th>
                {days.map((d) => (
                  <th scope="col" key={d.date} className={d.isToday ? 'is-today' : undefined}>
                    {t(`weekday.${d.isoDow}`)}<br /><span className="muted small">{formatDate(d.date)}</span>
                    {d.isCutoffDay && <><br /><span className="badge badge--cutoff">{t('calendar.cutoffShort')}</span></>}
                  </th>
                ))}
                <th scope="col">{t('teacher.completion')}</th>
              </tr>
            </thead>
            <tbody>
              {cal.rows.map((r, i) => (
                <tr key={r.studentId}>
                  <th scope="row"><Link to={`/teacher/students/${r.studentId}`}>{r.name}</Link></th>
                  {days.map((d) => (
                    <td key={d.date} className={d.isToday ? 'is-today' : !d.isTaskDay ? 'is-off' : undefined}>
                      {d.items.length === 0 ? <span className="muted" aria-label={t('teacher.noTask')}>·</span> : (
                        <span className="cell-chips">
                          {d.items.map((task) => {
                            const c = r.byTask[task.id];
                            if (!c) return <span key={task.id} className="muted small" title={task.title}>{t('calendar.notReleased')}</span>;
                            return (
                              <button key={task.id} type="button" className="chip-btn"
                                onClick={() => setSelected({ studentName: r.name, task, status: c.status, evidenceAt: c.evidenceAt })}>
                                <StatusChip status={c.status} compact label={`${r.name}, ${task.title}`} />
                              </button>
                            );
                          })}
                        </span>
                      )}
                    </td>
                  ))}
                  <td><Pct value={figures[i].completionPct} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">{t('calendar.doneOfDay')}</th>
                {days.map((d) => {
                  const st = d.items.flatMap((task) => cal.rows.flatMap((r) => (r.byTask[task.id] ? [r.byTask[task.id].status] : [])));
                  const x = doneOf(st);
                  return <td key={d.date} className="small">{x.total ? `${x.done}/${x.total}` : '—'}</td>;
                })}
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      ) : <DayView cal={cal} days={days} onSelect={setSelected} />}

      {selected && (
        <Sheet title={selected.studentName} onClose={() => setSelected(null)}>
          <p><strong>{selected.task.title}</strong></p>
          <p className="muted small">{t(`skill.${selected.task.skill}`)} · {t(`weekday.${isoDowOf(selected.task.taskDate)}`)} {formatDate(selected.task.taskDate)} · {t('today.dueIn', { time: formatDateTime(selected.task.dueAt) })}</p>
          <p><StatusChip status={selected.status} /></p>
          {selected.evidenceAt && <p className="small">{t('calendar.submittedAt', { time: formatDateTime(selected.evidenceAt) })}</p>}
          {(selected.status === 'submitted' || selected.status === 'late') && (selected.task.skill === 'writing' || selected.task.skill === 'speaking') && (
            <Link className="btn btn--primary" to="/teacher/grading">{t('grading.open')}</Link>
          )}
        </Sheet>
      )}
    </>
  );
}

function DayView({ cal, days, onSelect }: { cal: ClassCalendar; days: CalendarDay<CalendarTask>[]; onSelect: (s: Selected) => void }) {
  const { t } = useTranslation();
  const initial = days.find((d) => d.isToday && d.isTaskDay) ?? days.find((d) => d.items.length > 0) ?? days[0];
  const [date, setDate] = useState(initial.date);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const day = days.find((d) => d.date === date) ?? days[0];

  return (
    <section className="stack">
      <div className="daytabs" role="group" aria-label={t('calendar.pickDay')}>
        {days.map((d) => (
          <button key={d.date} type="button" aria-pressed={d.date === date} className={d.isToday ? 'is-today' : undefined} onClick={() => setDate(d.date)}>
            <span>{t(`weekday.${d.isoDow}`)}</span><span className="small">{formatDate(d.date)}</span>
          </button>
        ))}
      </div>
      {!day.isTaskDay ? (
        <p className="card muted">{t('calendar.cutoffDay', { time: tenantSettings().cutoff.time })}</p>
      ) : day.items.length === 0 ? <p className="card muted">{t('calendar.noTasksDay')}</p> : (
        <>
          <label className="check"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> {t('calendar.onlyOpen')}</label>
          {day.items.map((task) => {
            const rows = cal.rows.filter((r) => r.byTask[task.id] && (!onlyOpen || (!isCompleted(r.byTask[task.id].status) && r.byTask[task.id].status !== 'excused')));
            const x = doneOf(cal.rows.flatMap((r) => (r.byTask[task.id] ? [r.byTask[task.id].status] : [])));
            return (
              <article key={task.id} className="card stack">
                <div className="task__head">
                  <span className="badge">{t(`skill.${task.skill}`)}</span>
                  <span className="small">{t('calendar.doneCount', { done: x.done, total: x.total })}</span>
                </div>
                <h3>{task.title}</h3>
                {rows.length === 0 ? <p className="muted small">{onlyOpen ? t('calendar.allDone') : t('calendar.notReleased')}</p> : (
                  <ul className="list">
                    {rows.map((r) => {
                      const c = r.byTask[task.id];
                      return (
                        <li key={r.studentId} className="list__item list__item--row">
                          <span>{r.name}</span>
                          <button type="button" className="chip-btn" onClick={() => onSelect({ studentName: r.name, task, status: c.status, evidenceAt: c.evidenceAt })}>
                            <StatusChip status={c.status} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </article>
            );
          })}
        </>
      )}
    </section>
  );
}
