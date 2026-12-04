import { isoDowOf, parseWeekParam, renderReportVi, shiftWeek } from '@domain/mod.ts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { ErrorBox, Loading, Notice, Pct } from '../components/States.tsx';
import { WeekNav } from '../components/WeekNav.tsx';
import { listReports, tenantSettings, updateReport } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { currentWeek } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { ReportReviewRow } from '../lib/types.ts';

/** Reports are drafted on the cutoff day for the week that is ending; Mon–Sat that is last week's batch. */
function defaultReportWeek(): string {
  const { today, weekStart } = currentWeek();
  return isoDowOf(today) === tenantSettings().cutoff.isoDow ? weekStart : shiftWeek(weekStart, -1);
}

const ICON: Record<ReportReviewRow['status'], string> = { draft: '✎', held: '⏸', approved: '✓', sent: '✉' };

/** FR-H04 / BR-10: review screen by class — edit the one-line note, hold, approve one or all. Sending runs at the configured time. */
export default function ReportsReview() {
  const { t } = useTranslation();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const week = parseWeekParam(params.get('week'), defaultReportWeek());
  const { data, loading, error, reload } = useAsync(() => listReports(week), [week]);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const s = tenantSettings();

  const approveAll = async () => {
    const drafts = (data ?? []).filter((r) => r.status === 'draft');
    try {
      await Promise.all(drafts.map((r) => updateReport(r.id, { status: 'approved' })));
      setNotice({ kind: 'ok', text: t('reports.approvedN', { count: drafts.length }) });
      reload();
    } catch { setNotice({ kind: 'error', text: t('app.error') }); }
  };

  const groups = new Map<string, ReportReviewRow[]>();
  for (const r of data ?? []) for (const c of r.classNames.length ? r.classNames : ['—']) groups.set(c, [...(groups.get(c) ?? []), r]);

  return (
    <div className="stack-lg">
      <header className="stack">
        <h1>{t('reports.title')}</h1>
        <WeekNav weekStart={week} onChange={(w) => setParams({ week: w }, { replace: true })} />
        <p className="small muted">
          {s.report.mode === 'auto_send' ? t('reports.modeAuto', { time: s.report.sendTime }) : t('reports.modeReview', { time: s.report.sendTime })}
        </p>
      </header>
      {loading ? <Loading /> : error || !data ? <ErrorBox onRetry={reload} /> : data.length === 0 ? (
        <p className="card muted">{t('reports.none', { time: s.report.draftTime })}</p>
      ) : (
        <>
          <div className="row">
            <p>{t('reports.counts', {
              draft: data.filter((r) => r.status === 'draft').length, held: data.filter((r) => r.status === 'held').length,
              approved: data.filter((r) => r.status === 'approved').length, sent: data.filter((r) => r.status === 'sent').length,
            })}</p>
            {can('report.review') && data.some((r) => r.status === 'draft') && <button type="button" className="btn btn--primary" onClick={() => void approveAll()}>{t('reports.approveAll')}</button>}
          </div>
          {notice && <Notice kind={notice.kind} text={notice.text} />}
          {[...groups.entries()].map(([cls, rows]) => (
            <section key={cls} className="stack">
              <h2>{cls}</h2>
              {rows.map((r) => <ReportCard key={`${cls}-${r.id}`} r={r} canEdit={can('report.review')} onChanged={reload} />)}
            </section>
          ))}
        </>
      )}
    </div>
  );
}

function ReportCard({ r, canEdit, onChanged }: { r: ReportReviewRow; canEdit: boolean; onChanged: () => void }) {
  const { t } = useTranslation();
  const [note, setNote] = useState(r.teacherNote ?? '');
  const [showText, setShowText] = useState(false);
  const [err, setErr] = useState(false);
  const locked = r.status === 'sent' || !canEdit; // BR-12: sent reports are immutable
  const act = (patch: Parameters<typeof updateReport>[1]) => { setErr(false); updateReport(r.id, patch).then(onChanged, () => setErr(true)); };

  return (
    <article className="card stack">
      <div className="task__head">
        <strong>{r.studentName}</strong>
        <span className={`chip chip--report-${r.status}`}><span aria-hidden="true">{ICON[r.status]}</span><span>{t(`reports.status.${r.status}`)}</span></span>
      </div>
      <p className="small">
        {t('report.completion')}: <strong><Pct value={r.data.completionPct} /></strong> · {t('report.onTime')}: <strong><Pct value={r.data.onTimePct} /></strong>
        {' · '}{t('report.doneOf', { done: r.data.completed, total: r.data.assignable })}
      </p>
      <label className="field"><span>{t('reports.note')}</span>
        <input value={note} maxLength={280} disabled={locked} onChange={(e) => setNote(e.target.value)}
          onBlur={() => { if (!locked && note !== (r.teacherNote ?? '')) act({ teacherNote: note.trim() || null }); }} />
      </label>
      <button type="button" className="btn btn--ghost btn--sm" aria-expanded={showText} onClick={() => setShowText((x) => !x)}>{t('reports.preview')}</button>
      {showText && <pre className="report-text">{renderReportVi({ ...r.data, teacherNote: note })}</pre>}
      {!locked && (
        <div className="row">
          {r.status !== 'approved' && <button type="button" className="btn btn--primary" onClick={() => act({ status: 'approved', teacherNote: note.trim() || null })}>{t('reports.approve')}</button>}
          {r.status !== 'held'
            ? <button type="button" className="btn" onClick={() => act({ status: 'held' })}>{t('reports.hold')}</button>
            : <button type="button" className="btn" onClick={() => act({ status: 'draft' })}>{t('reports.unhold')}</button>}
        </div>
      )}
      {err && <Notice kind="error" text={t('app.error')} />}
    </article>
  );
}
