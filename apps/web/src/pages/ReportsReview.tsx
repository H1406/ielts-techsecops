import { isoDowOf, parseWeekParam, renderReportVi, shiftWeek } from '@domain/mod.ts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { ErrorBox, Loading, Notice, Pct } from '../components/States.tsx';
import { WeekNav } from '../components/WeekNav.tsx';
import { listDeliveries, listReports, retryDelivery, sendReportNow, tenantSettings, updateReport, type DeliveryView } from '../lib/api.ts';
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
  // Delivery tracking is best effort: the screen still works when the API is unreachable.
  const deliveries = useAsync(() => (can('report.review') ? listDeliveries(week).catch(() => []) : Promise.resolve([])), [week]);
  const reloadAll = () => { reload(); deliveries.reload(); };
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
              {rows.map((r) => (
                <ReportCard key={`${cls}-${r.id}`} r={r} canEdit={can('report.review')} canSend={can('report.send')}
                  deliveries={(deliveries.data ?? []).filter((x) => x.reportId === r.id)} onChanged={reloadAll} />
              ))}
            </section>
          ))}
        </>
      )}
    </div>
  );
}

const DELIVERY_ICON: Record<DeliveryView['status'], string> = { pending: '…', sent: '✓', delivered: '✓', opened: '👁', failed: '⚠' };

function ReportCard({ r, canEdit, canSend, deliveries, onChanged }: {
  r: ReportReviewRow; canEdit: boolean; canSend: boolean; deliveries: DeliveryView[]; onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [note, setNote] = useState(r.teacherNote ?? '');
  const [showText, setShowText] = useState(false);
  const [err, setErr] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);

  const sendNow = async () => {
    if (!window.confirm(t('reports.sendNowConfirm', { name: r.studentName }))) return;
    setErr(false); setSending(true);
    try {
      if (note !== (r.teacherNote ?? '')) await updateReport(r.id, { teacherNote: note.trim() || null });
      const res = await sendReportNow(r.id);
      setSent(res.enqueued > 0 ? t('reports.sentNow', { count: res.enqueued }) : t('reports.sentNowNone'));
      onChanged();
    } catch (e) {
      setSent((e as { code?: string }).code === 'already_sent' ? t('reports.alreadySent') : null);
      if ((e as { code?: string }).code !== 'already_sent') setErr(true);
    } finally { setSending(false); }
  };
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
          {canSend && <button type="button" className="btn" disabled={sending} onClick={() => void sendNow()}>{t('reports.sendNow')}</button>}
        </div>
      )}
      {deliveries.length > 0 && (
        <ul className="list-plain small" aria-label={t('reports.deliveries')}>
          {deliveries.map((x) => (
            <li key={x.id} className="row">
              <span className={`chip chip--delivery-${x.status}`}><span aria-hidden="true">{DELIVERY_ICON[x.status]}</span><span>{t(`reports.delivery.${x.status}`)}</span></span>
              <span>{x.guardianLinkId ? t('reports.deliveryRecipientGuardian') : t('reports.deliveryRecipientStudent')}</span>
              {x.attempts > 1 && <span className="muted">{t('reports.deliveryAttempts', { count: x.attempts })}</span>}
              {x.status === 'failed' && canSend && (
                <button type="button" className="btn btn--sm" onClick={() => { retryDelivery(x.id).then(onChanged, () => setErr(true)); }}>{t('reports.retry')}</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {sent && <Notice kind="ok" text={sent} />}
      {err && <Notice kind="error" text={t('app.error')} />}
    </article>
  );
}
