import type { ImpactAnalysis, MetricComparison, PaMetric, StudentImpact, WeekPoint } from '@domain/mod.ts';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { ErrorBox, Loading, Notice } from '../components/States.tsx';
import { askPersonalizationAgent, getPersonalizationImpact, listClasses, type AgentAnswer } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { formatDate } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';

const PCT_METRICS: readonly PaMetric[] = ['completionPct', 'onTimePct', 'quizStdPct', 'quizPct'];
const SHOWN: readonly PaMetric[] = ['completionPct', 'onTimePct', 'quizStdPct', 'quizPct', 'wsBand', 'examBand'];
const VERDICT_ICON = { improved: '▲', declined: '▼', no_clear_change: '≈', insufficient_data: '?' } as const;

function fmt(metric: PaMetric, v: number | null): string {
  if (v == null) return '—';
  return PCT_METRICS.includes(metric) ? `${Math.round(v)}%` : v.toFixed(1);
}
function fmtDelta(metric: PaMetric, v: number | null): string {
  if (v == null) return '—';
  const s = PCT_METRICS.includes(metric) ? `${Math.round(v)}` : v.toFixed(1);
  return v > 0 ? `+${s}` : s;
}

/**
 * Teacher tool: did the class do better after work started to come in different levels (personalization)?
 * Each student is compared with their own earlier figures (never with classmates; students are listed by name,
 * not ranked), class verdicts carry n and a 95% CI, and an optional DA agent explains the figures.
 * Teacher only (report.review): it shows every student's figures (BR-06, FR-I05).
 */
export default function PersonalizationImpact() {
  const { t } = useTranslation();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const classes = useAsync(listClasses);
  const classId = params.get('class') ?? classes.data?.[0]?.id ?? '';
  const start = params.get('start');
  const impact = useAsync(() => (classId ? getPersonalizationImpact(classId, start) : Promise.resolve(null)), [classId, start]);

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    if (k === 'class') next.delete('start');
    setParams(next, { replace: true });
  };

  if (!can('report.review')) return <p className="card muted">{t('impact.noPermission')}</p>;
  if (classes.loading) return <Loading />;
  if (classes.error || !classes.data) return <ErrorBox onRetry={classes.reload} />;
  if (classes.data.length === 0) return <p className="muted">{t('classes.empty')}</p>;
  const a = impact.data;

  return (
    <div className="stack-lg">
      <header className="stack">
        <h1>{t('impact.title')}</h1>
        <p className="muted small">{t('impact.intro')}</p>
        <div className="row">
          <label className="field">
            <span>{t('impact.class')}</span>
            <select value={classId} onChange={(e) => setParam('class', e.target.value)}>
              {classes.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>{t('impact.startWeek')}</span>
            <input type="date" value={start ?? a?.startWeek ?? ''} onChange={(e) => setParam('start', e.target.value || null)} />
          </label>
          {start && <button type="button" className="btn btn--ghost" onClick={() => setParam('start', null)}>{t('impact.autoStart')}</button>}
        </div>
        {a && <StartText a={a} />}
      </header>

      {impact.loading ? <Loading /> : impact.error ? <ErrorBox onRetry={impact.reload} /> : !a ? null : (
        <>
          <Caveats a={a} />
          {a.startWeek && <Comparisons a={a} />}
          {a.weekly.length > 0 && <Trend a={a} />}
          {a.startWeek && a.levels.some((l) => l.items > 0) && <Levels a={a} />}
          <Students a={a} />
          <AgentPanel classId={classId} start={start} key={`${classId}:${start ?? ''}`} />
        </>
      )}
    </div>
  );
}

function StartText({ a }: { a: ImpactAnalysis }) {
  const { t } = useTranslation();
  if (!a.startWeek) return <p className="small">{t('impact.noStart')}</p>;
  const p = a.periods;
  return (
    <p className="small">
      {t(a.startSource === 'chosen' ? 'impact.startChosen' : 'impact.startDetected', { date: formatDate(a.startWeek), before: p.before.weeks, after: p.after.weeks })}
    </p>
  );
}

function Caveats({ a }: { a: ImpactAnalysis }) {
  const { t } = useTranslation();
  if (!a.caveats.length) return null;
  return (
    <section className="card card--note stack" aria-labelledby="impact-caveats">
      <h2 id="impact-caveats">{t('impact.caveatsTitle')}</h2>
      <ul>
        {a.caveats.map((c) => <li key={c.code}>{t(`impact.caveat.${c.code}`, { count: c.count ?? 0 })}</li>)}
      </ul>
    </section>
  );
}

function VerdictChip({ c }: { c: MetricComparison }) {
  const { t } = useTranslation();
  const cls = c.verdict === 'improved' ? 'chip chip--submitted' : c.verdict === 'declined' ? 'chip chip--missed' : 'chip';
  return <span className={cls}><span aria-hidden="true">{VERDICT_ICON[c.verdict]}</span>{t(`impact.verdict.${c.verdict}`)}</span>;
}

function Comparisons({ a }: { a: ImpactAnalysis }) {
  const { t } = useTranslation();
  const rows = a.comparisons.filter((c) => SHOWN.includes(c.metric));
  return (
    <section className="stack" aria-labelledby="impact-cmp">
      <h2 id="impact-cmp">{t('impact.compareTitle')}</h2>
      <p className="small muted">{t('impact.compareHelp')}</p>
      <div className="table-scroll">
        <table className="grid">
          <thead>
            <tr>
              <th scope="col">{t('impact.metricCol')}</th><th scope="col">{t('impact.before')}</th><th scope="col">{t('impact.after')}</th>
              <th scope="col">{t('impact.change')}</th><th scope="col">{t('impact.n')}</th><th scope="col">{t('impact.verdictCol')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.metric}>
                <th scope="row">{t(`impact.metric.${c.metric}`)}</th>
                <td>{fmt(c.metric, c.before)}</td>
                <td>{fmt(c.metric, c.after)}</td>
                <td>
                  {fmtDelta(c.metric, c.meanDiff)}
                  {c.ciLow != null && c.ciHigh != null && <span className="small muted" style={{ display: 'block', whiteSpace: 'nowrap' }}>{t('impact.ci', { low: fmtDelta(c.metric, c.ciLow), high: fmtDelta(c.metric, c.ciHigh) })}</span>}
                </td>
                <td>{c.n}</td>
                <td><VerdictChip c={c} /> <span className="small muted" style={{ display: 'block', whiteSpace: 'nowrap' }}>{t('impact.counts', { up: c.improved, same: c.unchanged, down: c.declined })}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ weekly trend (one % axis, two series)

const SERIES = [
  { key: 'completionPct', color: '#257de0' },
  { key: 'quizStdPct', color: '#f47230' },
] as const;

function Trend({ a }: { a: ImpactAnalysis }) {
  const { t } = useTranslation();
  const [table, setTable] = useState(false);
  const W = 640, H = 240, L = 36, R = 120, T = 16, B = 32;
  const n = a.weekly.length;
  const x = (i: number) => L + (n === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1));
  const y = (v: number) => T + ((100 - v) * (H - T - B)) / 100;
  const startIdx = a.weekly.findIndex((w) => w.phase === 'after');
  const label = (k: (typeof SERIES)[number]['key']) => t(`impact.metric.${k}`);

  return (
    <section className="stack" aria-labelledby="impact-trend">
      <div className="row row--between">
        <h2 id="impact-trend">{t('impact.trendTitle')}</h2>
        <button type="button" className="btn btn--sm" aria-pressed={table} onClick={() => setTable(!table)}>{table ? t('impact.showChart') : t('impact.showTable')}</button>
      </div>
      {table ? <TrendTable weekly={a.weekly} /> : (
        <>
          <ul className="chips-row small" aria-label={t('impact.legend')}>
            {SERIES.map((s) => (
              <li key={s.key} className="row" style={{ gap: '.375rem', alignItems: 'center' }}>
                <svg width="20" height="10" aria-hidden="true"><line x1="0" y1="5" x2="20" y2="5" stroke={s.color} strokeWidth="2" /><circle cx="10" cy="5" r="4" fill={s.color} /></svg>
                {label(s.key)}
              </li>
            ))}
          </ul>
          <div className="table-scroll">
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('impact.trendAria')} style={{ width: '100%', minWidth: 560, height: 'auto', display: 'block' }}>
            {[0, 25, 50, 75, 100].map((g) => (
              <g key={g}>
                <line x1={L} x2={W - R} y1={y(g)} y2={y(g)} stroke="#e5e7eb" strokeWidth="1" />
                <text x={L - 6} y={y(g) + 4} textAnchor="end" fontSize="11" fill="#4b5563">{g}%</text>
              </g>
            ))}
            {startIdx > 0 && (
              <g>
                <line x1={(x(startIdx - 1) + x(startIdx)) / 2} x2={(x(startIdx - 1) + x(startIdx)) / 2} y1={T} y2={H - B} stroke="#4b5563" strokeWidth="1" strokeDasharray="4 4" />
                <text x={(x(startIdx - 1) + x(startIdx)) / 2 + 4} y={T + 10} fontSize="11" fill="#4b5563">{t('impact.startMarker')}</text>
              </g>
            )}
            {a.weekly.map((w, i) => (
              <text key={w.weekStart} x={x(i)} y={H - B + 18} textAnchor="middle" fontSize="11" fill="#4b5563">{formatDate(w.weekStart).slice(0, 5)}</text>
            ))}
            {SERIES.map((s) => {
              const pts = a.weekly.map((w, i) => ({ i, v: w[s.key] })).filter((p): p is { i: number; v: number } => p.v != null);
              if (!pts.length) return null;
              const last = pts[pts.length - 1];
              return (
                <g key={s.key}>
                  <polyline fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" points={pts.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} />
                  {pts.map((p) => (
                    <g key={p.i}>
                      <circle cx={x(p.i)} cy={y(p.v)} r="4" fill={s.color} stroke="#fff" strokeWidth="2" />
                      <circle cx={x(p.i)} cy={y(p.v)} r="12" fill="transparent">
                        <title>{`${formatDate(a.weekly[p.i].weekStart)} · ${label(s.key)}: ${p.v}%`}</title>
                      </circle>
                    </g>
                  ))}
                  <text x={x(last.i) + 8} y={y(last.v) + 4} fontSize="11" fill="#111827">{t(`impact.short.${s.key}`, { v: last.v })}</text>
                </g>
              );
            })}
          </svg>
          </div>
        </>
      )}
    </section>
  );
}

function TrendTable({ weekly }: { weekly: WeekPoint[] }) {
  const { t } = useTranslation();
  return (
    <div className="table-scroll">
      <table className="grid">
        <thead>
          <tr>
            <th scope="col">{t('impact.week')}</th><th scope="col">{t('impact.phase')}</th><th scope="col">{t('impact.metric.completionPct')}</th>
            <th scope="col">{t('impact.metric.onTimePct')}</th><th scope="col">{t('impact.metric.quizStdPct')}</th><th scope="col">{t('impact.metric.wsBand')}</th>
            <th scope="col">{t('impact.levelMix')}</th>
          </tr>
        </thead>
        <tbody>
          {weekly.map((w) => (
            <tr key={w.weekStart}>
              <th scope="row">{formatDate(w.weekStart)}</th>
              <td>{t(`impact.${w.phase}`)}</td>
              <td>{fmt('completionPct', w.completionPct)}</td>
              <td>{fmt('onTimePct', w.onTimePct)}</td>
              <td>{fmt('quizStdPct', w.quizStdPct)}</td>
              <td>{fmt('wsBand', w.wsBand)}</td>
              <td>{t('impact.levelCounts', { e: w.levels.easier, s: w.levels.standard, h: w.levels.harder })}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Levels({ a }: { a: ImpactAnalysis }) {
  const { t } = useTranslation();
  return (
    <section className="stack" aria-labelledby="impact-levels">
      <h2 id="impact-levels">{t('impact.levelsTitle')}</h2>
      <p className="small muted">{t('impact.levelsHelp')}</p>
      <div className="table-scroll">
        <table className="grid">
          <thead>
            <tr><th scope="col">{t('impact.levelCol')}</th><th scope="col">{t('impact.items')}</th><th scope="col">{t('impact.studentsCol')}</th>
              <th scope="col">{t('impact.metric.completionPct')}</th><th scope="col">{t('impact.meanScore')}</th></tr>
          </thead>
          <tbody>
            {a.levels.map((l) => (
              <tr key={l.level}>
                <th scope="row">{t(`impact.level.${l.level}`)}</th><td>{l.items}</td><td>{l.students}</td>
                <td>{fmt('completionPct', l.completionPct)}</td><td>{fmt('quizPct', l.meanScorePct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Pair({ m, s }: { m: PaMetric; s: StudentImpact }) {
  const d = s.delta[m];
  return (
    <td>
      {fmt(m, s.before[m])} → {fmt(m, s.after[m])}
      {d != null && <span className="small muted"> ({fmtDelta(m, d)})</span>}
    </td>
  );
}

function Students({ a }: { a: ImpactAnalysis }) {
  const { t } = useTranslation();
  return (
    <section className="stack" aria-labelledby="impact-students">
      <h2 id="impact-students">{t('impact.studentsTitle')}</h2>
      <p className="small muted">{t('impact.studentsHelp')}</p>
      <div className="table-scroll">
        <table className="grid">
          <thead>
            <tr>
              <th scope="col">{t('impact.studentCol')}</th><th scope="col">{t('impact.metric.completionPct')}</th><th scope="col">{t('impact.metric.onTimePct')}</th>
              <th scope="col">{t('impact.metric.quizStdPct')}</th><th scope="col">{t('impact.metric.wsBand')}</th><th scope="col">{t('impact.metric.examBand')}</th>
              <th scope="col">{t('impact.levelMix')}</th>
            </tr>
          </thead>
          <tbody>
            {a.students.map((s) => (
              <tr key={s.studentId}>
                <th scope="row">
                  <Link to={`/teacher/students/${s.studentId}`}>{s.name}</Link>
                  {s.flags.map((f) => <span key={f} className="badge badge--warn small" style={{ marginLeft: '.25rem' }}>{t(`impact.flag.${f}`)}</span>)}
                </th>
                <Pair m="completionPct" s={s} /><Pair m="onTimePct" s={s} /><Pair m="quizStdPct" s={s} /><Pair m="wsBand" s={s} /><Pair m="examBand" s={s} />
                <td>{t('impact.levelCounts', { e: s.levels.easier, s: s.levels.standard, h: s.levels.harder })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ DA agent

const SUGGESTED = ['impact.ask.overall', 'impact.ask.easier', 'impact.ask.attention'] as const;

function AgentPanel({ classId, start }: { classId: string; start: string | null }) {
  const { t } = useTranslation();
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<AgentAnswer | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const ask = async (e?: FormEvent, q = question) => {
    e?.preventDefault();
    setBusy(true); setErr(null);
    try { setAnswer(await askPersonalizationAgent(classId, start, q)); } catch (x) {
      const code = (x as { code?: string }).code ?? 'error';
      setErr(['demo_mode', 'agent_not_configured', 'agent_rate_limited', 'agent_auth_failed'].includes(code) ? t(`impact.agentError.${code}`) : t('impact.agentError.other'));
    } finally { setBusy(false); }
  };

  return (
    <section className="card stack" aria-labelledby="impact-agent">
      <h2 id="impact-agent">{t('impact.agentTitle')}</h2>
      <p className="small muted">{t('impact.agentPrivacy')}</p>
      <div className="chips-row">
        {SUGGESTED.map((k) => (
          <button key={k} type="button" className="btn btn--sm" disabled={busy} onClick={() => { setQuestion(t(k)); void ask(undefined, t(k)); }}>{t(k)}</button>
        ))}
      </div>
      <form className="stack" onSubmit={(e) => void ask(e)}>
        <label className="field">
          <span>{t('impact.agentQuestion')}</span>
          <textarea rows={3} maxLength={500} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={t('impact.agentPlaceholder')} />
        </label>
        <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? t('impact.agentBusy') : t('impact.agentAsk')}</button>
      </form>
      {err && <Notice kind="error" text={err} />}
      {answer && (
        <div className="stack" aria-live="polite">
          <AnswerText text={answer.answer} />
          <p className="small muted">{t('impact.agentMeta', { model: answer.model, steps: answer.steps.length })}</p>
        </div>
      )}
    </section>
  );
}

/** Minimal rendering of the agent's "## heading" / "- bullet" answer; everything else is plain text (no HTML). */
function AnswerText({ text }: { text: string }) {
  const blocks: { kind: 'h' | 'li' | 'p'; text: string }[] = text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const clean = l.replace(/\*\*(.+?)\*\*/g, '$1');
    if (/^#{1,6}\s/.test(clean)) return { kind: 'h' as const, text: clean.replace(/^#{1,6}\s+/, '') };
    if (/^[-*•]\s/.test(clean)) return { kind: 'li' as const, text: clean.replace(/^[-*•]\s+/, '') };
    return { kind: 'p' as const, text: clean };
  });
  const out: ReactNode[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.kind === 'li') {
      const items: string[] = [];
      while (i < blocks.length && blocks[i].kind === 'li') items.push(blocks[i++].text);
      i--;
      out.push(<ul key={i}>{items.map((x, j) => <li key={j}>{x}</li>)}</ul>);
    } else if (b.kind === 'h') out.push(<h3 key={i}>{b.text}</h3>);
    else out.push(<p key={i}>{b.text}</p>);
  }
  return <div className="stack">{out}</div>;
}
