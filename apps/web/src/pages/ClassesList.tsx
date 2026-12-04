import { isValidBand } from '@domain/mod.ts';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { ErrorBox, Loading, Notice, Pct } from '../components/States.tsx';
import { createClass, listClasses } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { useAsync } from '../lib/useAsync.ts';
import type { ClassInput } from '../lib/types.ts';

export default function ClassesList() {
  const { t } = useTranslation();
  const can = useCan();
  const navigate = useNavigate();
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  const { data, loading, error, reload } = useAsync(listClasses);
  const [open, setOpen] = useState(false);
  if (loading) return <Loading />;
  if (error || !data) return <ErrorBox onRetry={reload} />;
  return (
    <div className="stack-lg">
      <header className="row row--between">
        <h1>{t('classes.title')}</h1>
        {can('class.write') && !open && <button type="button" className="btn btn--primary" onClick={() => setOpen(true)}>+ {t('classes.create')}</button>}
      </header>
      {notice && <Notice kind="ok" text={notice} />}
      {open && <ClassForm onCancel={() => setOpen(false)} onSave={async (input) => { const id = await createClass(input); navigate(`/teacher/classes/${id}`); }} />}
      {data.length === 0 && <p className="muted">{t('classes.empty')}</p>}
      <ul className="cards">
        {data.map((c) => (
          <li key={c.id}>
            <Link to={`/teacher/classes/${c.id}`} className="card card--link">
              <h2>{c.name}</h2>
              <p className="muted">
                {c.bandMin !== null && c.bandMax !== null && <>{t('classes.band', { min: c.bandMin, max: c.bandMax })} · </>}
                {t('classes.students', { count: c.studentCount })}
              </p>
              <p><span className="muted">{t('teacher.completion')}: </span><strong><Pct value={c.completionPct} /></strong></p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** FR-B01: create / edit a class (name, target band range, term) — under a minute. */
export function ClassForm({ initial, onSave, onCancel }: { initial?: ClassInput; onSave: (c: ClassInput) => Promise<void>; onCancel: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? '');
  const [bandMin, setBandMin] = useState(initial?.bandMin?.toString() ?? '');
  const [bandMax, setBandMax] = useState(initial?.bandMax?.toString() ?? '');
  const [term, setTerm] = useState(initial?.term ?? '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const min = bandMin === '' ? null : Number(bandMin), max = bandMax === '' ? null : Number(bandMax);
    if ((min !== null && !isValidBand(min)) || (max !== null && !isValidBand(max)) || (min !== null && max !== null && min > max)) {
      setErr(t('classes.bandInvalid')); return;
    }
    setBusy(true); setErr(null);
    try { await onSave({ name: name.trim(), bandMin: min, bandMax: max, term: term.trim() || null }); } catch { setErr(t('app.error')); } finally { setBusy(false); }
  };

  return (
    <form className="card stack" onSubmit={(e) => void submit(e)}>
      <label className="field"><span>{t('classes.name')}</span><input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <div className="row">
        <label className="field"><span>{t('classes.bandFrom')}</span><input type="number" step={0.5} min={0} max={9} inputMode="decimal" value={bandMin} onChange={(e) => setBandMin(e.target.value)} /></label>
        <label className="field"><span>{t('classes.bandTo')}</span><input type="number" step={0.5} min={0} max={9} inputMode="decimal" value={bandMax} onChange={(e) => setBandMax(e.target.value)} /></label>
      </div>
      <label className="field"><span>{t('classes.term')}</span><input value={term} onChange={(e) => setTerm(e.target.value)} /></label>
      {err && <Notice kind="error" text={err} />}
      <div className="row">
        <button className="btn btn--primary" disabled={busy}>{t('app.save')}</button>
        <button type="button" className="btn btn--ghost" onClick={onCancel}>{t('app.cancel')}</button>
      </div>
    </form>
  );
}
