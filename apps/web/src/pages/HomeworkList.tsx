import { isoDowOf, parseWeekParam } from '@domain/mod.ts';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ErrorBox, Loading } from '../components/States.tsx';
import { WeekNav } from '../components/WeekNav.tsx';
import { listHomework } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { currentWeek, formatDate, formatDateTime } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { HomeworkListItem } from '../lib/types.ts';

/** FR-HW01/HW05: every homework of the week per day and class, with done/assigned, and a way to assign a new one. */
export default function HomeworkList() {
  const { t } = useTranslation();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const week = parseWeekParam(params.get('week'), currentWeek().weekStart);
  const { data, loading, error, reload } = useAsync(() => listHomework(week), [week]);

  const byDay = new Map<string, HomeworkListItem[]>();
  for (const h of data ?? []) byDay.set(h.taskDate, [...(byDay.get(h.taskDate) ?? []), h]);

  return (
    <div className="stack-lg">
      <header className="toolbar">
        <h1>{t('homework.title')}</h1>
        {can('challenge.write') && <Link className="btn btn--primary" to={`/teacher/homework/new?week=${week}`}>+ {t('homework.new')}</Link>}
      </header>
      <WeekNav weekStart={week} onChange={(w) => setParams({ week: w }, { replace: true })} />
      {loading ? <Loading /> : error ? <ErrorBox onRetry={reload} /> : byDay.size === 0 ? (
        <div className="card stack">
          <p className="muted">{t('homework.empty')}</p>
          {can('challenge.write') && <Link className="btn" to={`/teacher/homework/new?week=${week}`}>{t('homework.new')}</Link>}
        </div>
      ) : (
        [...byDay.entries()].map(([day, items]) => (
          <section key={day} className="stack" aria-labelledby={`d-${day}`}>
            <h2 id={`d-${day}`}>{t(`weekdayLong.${isoDowOf(day)}`)} {formatDate(day)}</h2>
            <ul className="cards">
              {items.map((h) => <HomeworkCard key={h.id} h={h} />)}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function HomeworkCard({ h }: { h: HomeworkListItem }) {
  const { t } = useTranslation();
  const pct = h.assigned ? Math.round((h.completed / h.assigned) * 100) : 0;
  return (
    <li>
      <Link className="card card--link stack hwcard" to={`/teacher/homework/${h.id}`}>
        <div className="row row--between">
          <span className="badge">{t(`skill.${h.skill}`)}</span>
          <span className="muted small">{h.className}</span>
        </div>
        <h3 lang="en">{h.title}</h3>
        <p className="small muted">
          {h.evidenceType === 'auto_graded' ? t('homework.quizCount', { count: h.questionCount }) : t(`evidence.${h.evidenceType}`)}
          {' · '}{t('homework.dueAt', { time: formatDateTime(h.dueAt) })}
        </p>
        {h.released ? (
          <div className="meter">
            <div className="meter__track" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
            <span className="small">{t('homework.doneOf', { done: h.completed, total: h.assigned })}</span>
          </div>
        ) : <span className="badge badge--warn">{t('homework.notReleased')}</span>}
      </Link>
    </li>
  );
}
