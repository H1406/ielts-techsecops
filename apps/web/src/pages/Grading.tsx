import { criteriaOverall, isoDowOf, isValidBand, SPEAKING_CRITERIA, WRITING_CRITERIA } from '@domain/mod.ts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ErrorBox, Loading, Notice } from '../components/States.tsx';
import { StatusChip } from '../components/StatusChip.tsx';
import { getGradingQueue, getGradingSubmission, saveGrade } from '../lib/api.ts';
import { formatDate, formatDateTime } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { GradingItem, GradingSubmission } from '../lib/types.ts';

function filterQueue(items: GradingItem[] | undefined, params: URLSearchParams) {
  const cls = params.get('class') ?? '', skill = params.get('skill') ?? '', day = params.get('day') ?? '';
  return (items ?? []).filter((i) => (!cls || i.classId === cls) && (!skill || i.skill === skill) && (!day || i.taskDate === day));
}

/** FR-F01: W/S grading queue, filtered by class / skill / day; oldest submission first. */
export function GradingQueue() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const { data, loading, error, reload } = useAsync(getGradingQueue);
  if (loading) return <Loading />;
  if (error || !data) return <ErrorBox onRetry={reload} />;
  const items = filterQueue(data, params);
  const classes = [...new Map(data.map((i) => [i.classId, i.className])).entries()];
  const days = [...new Set(data.map((i) => i.taskDate))].sort();
  const set = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });

  return (
    <div className="stack-lg">
      <header>
        <h1>{t('grading.title')}</h1>
        <p className="muted">{t('grading.pending', { count: data.length })}</p>
      </header>
      <div className="toolbar">
        <label className="field field--inline"><span>{t('calendar.class')}</span>
          <select value={params.get('class') ?? ''} onChange={(e) => set('class', e.target.value)}>
            <option value="">{t('grading.all')}</option>
            {classes.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="field field--inline"><span>{t('grading.skill')}</span>
          <select value={params.get('skill') ?? ''} onChange={(e) => set('skill', e.target.value)}>
            <option value="">{t('grading.all')}</option>
            <option value="writing">{t('skill.writing')}</option>
            <option value="speaking">{t('skill.speaking')}</option>
          </select>
        </label>
        <label className="field field--inline"><span>{t('grading.day')}</span>
          <select value={params.get('day') ?? ''} onChange={(e) => set('day', e.target.value)}>
            <option value="">{t('grading.all')}</option>
            {days.map((d) => <option key={d} value={d}>{t(`weekday.${isoDowOf(d)}`)} {formatDate(d)}</option>)}
          </select>
        </label>
      </div>
      {items.length === 0 ? <p className="card muted">{t('grading.empty')}</p> : (
        <ul className="cards">
          {items.map((i) => (
            <li key={i.submissionId}>
              <Link to={`/teacher/grading/${encodeURIComponent(i.submissionId)}?${params.toString()}`} className="card card--link stack">
                <span className="task__head"><span className="badge">{t(`skill.${i.skill}`)}</span><StatusChip status={i.status} /></span>
                <strong>{i.studentName}</strong>
                <span>{i.taskTitle}</span>
                <span className="muted small">{i.className} · {formatDate(i.taskDate)}{i.evidenceAt && ` · ${t('calendar.submittedAt', { time: formatDateTime(i.evidenceAt) })}`}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** FR-F02: 4 IELTS criteria (0–9 step 0.5, overall with IELTS rounding) or comment only; "next" in one tap. */
export function GradeSubmission() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const sub = useAsync(() => getGradingSubmission(id), [id]);
  const queue = useAsync(getGradingQueue, [id]);
  if (sub.loading) return <Loading />;
  if (sub.error) return <ErrorBox onRetry={sub.reload} />;
  if (!sub.data) return <div className="stack"><p>{t('grading.gone')}</p><Link to="/teacher/grading">{t('grading.back')}</Link></div>;
  const rest = filterQueue(queue.data, params).filter((i) => i.submissionId !== id);
  return <GradeForm key={id} s={sub.data} nextId={rest[0]?.submissionId ?? null} query={params.toString()} />;
}

function GradeForm({ s, nextId, query }: { s: GradingSubmission; nextId: string | null; query: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const keys = s.item.skill === 'writing' ? WRITING_CRITERIA : SPEAKING_CRITERIA;
  const [commentOnly, setCommentOnly] = useState(false);
  const [crit, setCrit] = useState<Record<string, string>>({});
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const values = Object.fromEntries(keys.map((k) => [k, crit[k] === undefined || crit[k] === '' ? NaN : Number(crit[k])]));
  const complete = keys.every((k) => isValidBand(values[k]));
  const overall = complete ? criteriaOverall(s.item.skill, values) : null;
  const go = (nid: string | null) => navigate(nid ? `/teacher/grading/${encodeURIComponent(nid)}?${query}` : `/teacher/grading?${query}`);

  const save = async (andNext: boolean) => {
    if (!commentOnly && !complete) { setNotice({ kind: 'error', text: t('grading.needAll') }); return; }
    if (commentOnly && !comment.trim()) { setNotice({ kind: 'error', text: t('grading.needComment') }); return; }
    setBusy(true);
    try {
      await saveGrade(s.item.submissionId, { criteria: commentOnly ? null : values, overall: commentOnly ? null : overall, comment: comment.trim() || null });
      setNotice({ kind: 'ok', text: t('grading.saved') });
      if (andNext) go(nextId);
    } catch { setNotice({ kind: 'error', text: t('app.error') }); } finally { setBusy(false); }
  };

  return (
    <div className="stack-lg">
      <Link to={`/teacher/grading?${query}`} className="back">← {t('grading.back')}</Link>
      <header>
        <h1>{s.item.studentName}</h1>
        <p className="muted">{s.item.taskTitle} · {s.item.className}</p>
        <StatusChip status={s.item.status} />
        {s.versionCount > 1 && <p className="small">{t('grading.versions', { count: s.versionCount })}</p>}
      </header>
      {s.prompt && <details className="card"><summary>{t('task.prompt')}</summary><p className="prewrap">{s.prompt}</p></details>}

      <section className="card stack">
        <h2>{t('grading.work')}</h2>
        {s.bodyText && <><p className="small muted">{t('task.words', { count: s.wordCount ?? 0 })}</p><div className="essay-view prewrap" lang="en">{s.bodyText}</div></>}
        {s.files.map((f) => f.kind === 'audio'
          ? (f.url ? <audio key={f.name} controls src={f.url} className="audio" aria-label={t('task.playback')} /> : <p key={f.name} className="muted">{f.name}</p>)
          : (f.url ? <a key={f.name} href={f.url} target="_blank" rel="noreferrer noopener"><img src={f.url} alt={f.name} className="prompt__img" /></a> : <p key={f.name} className="muted">{f.name}</p>))}
        {s.audioSeconds && <p className="small">{t('task.seconds', { count: s.audioSeconds })}</p>}
      </section>

      <section className="card stack">
        <h2>{t('grading.score')}</h2>
        <label className="check"><input type="checkbox" checked={commentOnly} onChange={(e) => setCommentOnly(e.target.checked)} /> {t('grading.commentOnly')}</label>
        {!commentOnly && (
          <div className="criteria">
            {keys.map((k) => (
              <label key={k} className="field">
                <span>{t(`criteria.${s.item.skill}.${k}`)}</span>
                <select value={crit[k] ?? ''} onChange={(e) => setCrit((c) => ({ ...c, [k]: e.target.value }))}>
                  <option value="">—</option>
                  {Array.from({ length: 19 }, (_, i) => i / 2).reverse().map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </label>
            ))}
            <p className="overall" aria-live="polite">{t('grading.overall')}: <strong>{overall ?? '—'}</strong></p>
          </div>
        )}
        <label htmlFor="comment">{t('grading.comment')}</label>
        <textarea id="comment" rows={4} value={comment} onChange={(e) => setComment(e.target.value)} />
        <div className="row">
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save(true)}>{nextId ? t('grading.saveNext') : t('grading.saveDone')}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void save(false)}>{t('grading.save')}</button>
        </div>
        {notice && <Notice kind={notice.kind} text={notice.text} />}
      </section>
    </div>
  );
}
