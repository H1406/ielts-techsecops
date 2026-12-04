import type { Skill } from '@domain/mod.ts';
import { useTranslation } from 'react-i18next';
import { ErrorBox, Loading, Pct } from '../components/States.tsx';
import { getGuardianReport } from '../lib/api.ts';
import { formatDate } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { GuardianReport as Report } from '../lib/types.ts';

/**
 * FR-A03 / FR-H02 / FR-I03: guardian report opened from a link (no account, works in the Zalo in-app browser).
 * The token is read from the URL fragment (/r#<token>) so it never reaches server or proxy logs.
 */
export default function GuardianReport() {
  const { t } = useTranslation();
  const token = decodeURIComponent(window.location.hash.replace(/^#/, ''));
  const { data, loading, error, reload } = useAsync(() => (token ? getGuardianReport(token) : Promise.resolve(null)), [token]);

  return (
    <main className="report-page" id="main">
      {loading ? <Loading /> : error ? <ErrorBox onRetry={reload} /> : !data
        ? <div className="card" role="alert"><p>{t('report.invalid')}</p></div>
        : <ReportView r={data} />}
    </main>
  );
}

function ReportView({ r }: { r: Report }) {
  const { t } = useTranslation();
  return (
    <article className="stack-lg report">
      <header>
        <p className="brand">{t('app.name')}</p>
        <h1>{t('report.title')}</h1>
        <p>{t('report.for', { name: r.studentName })}</p>
        <p className="muted">{t('report.week', { date: formatDate(r.weekStart) })}</p>
      </header>

      <section className="tiles">
        <div className="tile">
          <span className="tile__value"><Pct value={r.completionPct} /></span>
          <span className="tile__label">{t('report.completion')}</span>
          <span className="small muted">{t('report.doneOf', { done: r.completed, total: r.assignable })}</span>
        </div>
        <div className="tile">
          <span className="tile__value"><Pct value={r.onTimePct} /></span>
          <span className="tile__label">{t('report.onTime')}</span>
        </div>
      </section>

      <section className="card">
        <h2>{t('report.bySkill')}</h2>
        <ul className="list">
          {Object.entries(r.bySkill).map(([skill, v]) => v && (
            <li key={skill} className="list__item">
              <span>{t(`skill.${skill as Skill}`)}</span>
              <strong>{v.done}/{v.assigned}</strong>
            </li>
          ))}
        </ul>
      </section>

      {/* FR-H02: exactly one chart — 4-week completion trend, with values printed (not colour-only). */}
      <section className="card">
        <h2>{t('report.trend')}</h2>
        <figure className="bars" aria-label={t('report.trendCaption')}>
          {r.trend.map((w) => (
            <div key={w.weekStart} className="bars__col">
              <span className="bars__value"><Pct value={w.completionPct} /></span>
              <div className="bars__bar" style={{ height: `${w.completionPct ?? 0}%` }} />
              <span className="bars__label small muted">{formatDate(w.weekStart)}</span>
            </div>
          ))}
          <figcaption className="sr-only">{t('report.trendCaption')}</figcaption>
        </figure>
      </section>

      {r.gradedThisWeek.length > 0 && (
        <section className="card">
          <h2>{t('report.graded')}</h2>
          <ul className="list">
            {r.gradedThisWeek.map((g) => (
              <li key={g.title} className="list__item"><span>{g.title}</span>{g.overall !== null && <strong>{g.overall}</strong>}</li>
            ))}
          </ul>
        </section>
      )}

      {r.missedTitles.length > 0 && (
        <section className="card">
          <h2>{t('report.missed')}</h2>
          <ul className="list">{r.missedTitles.map((m) => <li key={m} className="list__item">{m}</li>)}</ul>
        </section>
      )}

      {r.teacherNote && (
        <section className="card card--note">
          <h2>{t('report.teacherNote')}</h2>
          <p>{r.teacherNote}</p>
        </section>
      )}

      <p className="muted small">{t('report.privacy')}</p>
    </article>
  );
}
