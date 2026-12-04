import { BAND_SKILLS, isValidBand, progressOf, type AssessmentRow } from '@domain/mod.ts';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { ErrorBox, Loading, Notice } from '../components/States.tsx';
import { addAssessment, addGuardian, addNote, createInvite, createZaloLinkCode, deleteStudent, getStudentProfile } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { currentWeek, formatDate, formatDateTime } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { StudentProfile as Profile } from '../lib/types.ts';
import { ZaloCode } from './ClassDetail.tsx';

/** Staff view of one student: activation, assessments + progress (FR-J01/J02, BR-07), private notes (FR-B05), guardians (FR-B03). */
export default function StudentProfile() {
  const { t } = useTranslation();
  const can = useCan();
  const { id = '' } = useParams();
  const { data, loading, error, reload } = useAsync(() => getStudentProfile(id, can('guardian.contact.read')), [id]);
  if (loading) return <Loading />;
  if (error) return <ErrorBox onRetry={reload} />;
  if (!data) return <p>{t('app.notFound')}</p>;
  const { student } = data;

  return (
    <div className="stack-lg">
      <button type="button" className="back btn--ghost linkish" onClick={() => history.back()}>← {t('app.back')}</button>
      <header>
        <h1>{student.fullName}</h1>
        <p className="muted">
          {student.birthYear && <>{t('profile.born', { year: student.birthYear })} · </>}
          {student.activated ? t('profile.activated') : t('profile.notActivated')}
        </p>
      </header>

      {!student.activated && can('student.write') && <InviteLink label={t('profile.inviteStudent')} run={() => createInvite('student', student.id)} />}

      <Assessments p={data} canWrite={can('assessment.write')} onAdded={reload} />

      {can('note.private') && <Notes p={data} onAdded={reload} />}

      {data.guardians && <Guardians p={data} canWrite={can('guardian.write')} onAdded={reload} />}

      {can('student.write') && <ZaloCode label={t('zalo.studentTitle')} hint={t('zalo.studentHint')} run={() => createZaloLinkCode('student', student.id)} />}

      {can('data.delete') && <DeleteStudent id={student.id} name={student.fullName} />}
    </div>
  );
}

function InviteLink({ label, run }: { label: string; run: () => Promise<string> }) {
  const { t } = useTranslation();
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState(false);
  return (
    <section className="card stack">
      <h2>{label}</h2>
      <p className="small muted">{t('profile.inviteHint')}</p>
      <button type="button" className="btn" onClick={() => { setErr(false); run().then(setLink, () => setErr(true)); }}>{link ? t('profile.newInvite') : t('profile.createInvite')}</button>
      {link && (
        <div className="row">
          <input readOnly value={link} aria-label={t('profile.inviteLink')} onFocus={(e) => e.target.select()} />
          <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true))}>{copied ? t('profile.copied') : t('profile.copy')}</button>
        </div>
      )}
      {err && <Notice kind="error" text={t('app.error')} />}
    </section>
  );
}

function Assessments({ p, canWrite, onAdded }: { p: Profile; canWrite: boolean; onAdded: () => void }) {
  const { t } = useTranslation();
  const progress = progressOf(p.assessments);
  const [open, setOpen] = useState(false);
  const fields = ['overall', ...BAND_SKILLS] as const;
  return (
    <section className="card stack" id="assessments">
      <h2>{t('profile.assessments')}</h2>
      {/* BR-07: no baseline → hide progress and prompt */}
      {!progress ? <p className="badge badge--warn">{t('profile.needBaseline')}</p> : (
        <div className="tiles">
          {fields.map((f) => (
            <div key={f} className="tile">
              <span className="tile__value">{progress.delta[f] === null ? '—' : `${progress.delta[f]! > 0 ? '+' : ''}${progress.delta[f]}`}</span>
              <span className="tile__label">{t(`band.${f}`)}</span>
            </div>
          ))}
        </div>
      )}
      {p.assessments.length > 0 && (
        <div className="table-scroll">
          <table className="grid">
            <thead><tr><th scope="col">{t('profile.date')}</th><th scope="col">{t('profile.kind')}</th>{fields.map((f) => <th key={f} scope="col">{t(`band.${f}`)}</th>)}</tr></thead>
            <tbody>
              {p.assessments.map((a) => (
                <tr key={a.id}><th scope="row">{formatDate(a.takenOn)}</th><td>{t(`assessmentKind.${a.kind}`)}</td>{fields.map((f) => <td key={f}>{a[f] ?? '—'}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canWrite && (open ? <AssessmentForm studentId={p.student.id} hasBaseline={!!progress} onDone={() => { setOpen(false); onAdded(); }} onCancel={() => setOpen(false)} />
        : <button type="button" className="btn" onClick={() => setOpen(true)}>+ {t('profile.addAssessment')}</button>)}
    </section>
  );
}

/** FR-J01: overall + 4 skills, each 0–9 in steps of 0.5; anything else is rejected. */
function AssessmentForm({ studentId, hasBaseline, onDone, onCancel }: { studentId: string; hasBaseline: boolean; onDone: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<AssessmentRow['kind']>(hasBaseline ? 'mock' : 'baseline');
  const [date, setDate] = useState(currentWeek().today);
  const [v, setV] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const fields = ['overall', ...BAND_SKILLS] as const;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const vals = Object.fromEntries(fields.map((f) => [f, v[f] ? Number(v[f]) : null])) as Record<(typeof fields)[number], number | null>;
    if (fields.some((f) => vals[f] !== null && !isValidBand(vals[f]))) { setErr(t('profile.bandInvalid')); return; }
    if (vals.overall === null && BAND_SKILLS.every((f) => vals[f] === null)) { setErr(t('profile.bandRequired')); return; }
    try { await addAssessment(studentId, { kind, takenOn: date, ...vals }); onDone(); } catch { setErr(t('app.error')); }
  };
  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <div className="row">
        <label className="field"><span>{t('profile.kind')}</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as AssessmentRow['kind'])}>
            {(['baseline', 'mock', 'real_exam'] as const).map((k) => <option key={k} value={k}>{t(`assessmentKind.${k}`)}</option>)}
          </select>
        </label>
        <label className="field"><span>{t('profile.date')}</span><input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label>
      </div>
      <div className="criteria">
        {fields.map((f) => (
          <label key={f} className="field"><span>{t(`band.${f}`)}</span>
            <input type="number" step={0.5} min={0} max={9} inputMode="decimal" value={v[f] ?? ''} onChange={(e) => setV((x) => ({ ...x, [f]: e.target.value }))} />
          </label>
        ))}
      </div>
      {err && <Notice kind="error" text={err} />}
      <div className="row"><button className="btn btn--primary">{t('app.save')}</button><button type="button" className="btn btn--ghost" onClick={onCancel}>{t('app.cancel')}</button></div>
    </form>
  );
}

function Notes({ p, onAdded }: { p: Profile; onAdded: () => void }) {
  const { t } = useTranslation();
  const [body, setBody] = useState('');
  return (
    <section className="card stack">
      <h2>{t('profile.notes')}</h2>
      <p className="small muted">{t('profile.notesPrivate')}</p>
      {p.notes.map((n) => <blockquote key={n.id} className="note"><p className="prewrap">{n.body}</p><footer className="small muted">{formatDateTime(n.createdAt)}</footer></blockquote>)}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (body.trim()) void addNote(p.student.id, body.trim()).then(() => { setBody(''); onAdded(); }); }}>
        <label htmlFor="note" className="sr-only">{t('profile.addNote')}</label>
        <textarea id="note" rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder={t('profile.addNote')} />
        <button className="btn">{t('profile.addNote')}</button>
      </form>
    </section>
  );
}

function Guardians({ p, canWrite, onAdded }: { p: Profile; canWrite: boolean; onAdded: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [rel, setRel] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const list = p.guardians ?? [];
  const adult = p.student.birthYear !== null && Number(currentWeek().today.slice(0, 4)) - p.student.birthYear >= 18;
  return (
    <section className="card stack">
      <h2>{t('profile.guardians')}</h2>
      <p className="small muted">{adult ? t('profile.adultRule') : t('profile.minorRule')}</p>
      {list.length === 0 && <p className="muted">{t('profile.noGuardians')}</p>}
      {list.map((g) => (
        <div key={g.linkId} className="stack guardian">
          <p><strong>{g.fullName}</strong>{g.relationship && ` · ${g.relationship}`}{g.phone && ` · ${g.phone}`}</p>
          {/* FR-B03 / BR-09: no reports without a consent record */}
          <p className={g.consentAt ? 'small ok' : 'small warn'}>{g.consentAt ? t('profile.consentAt', { time: formatDateTime(g.consentAt) }) : t('profile.noConsent')}</p>
          {canWrite && !g.consentAt && <InviteLink label={t('profile.inviteGuardian')} run={() => createInvite('guardian', g.linkId)} />}
          {canWrite && <ZaloCode label={t('zalo.guardianTitle')} hint={t('zalo.guardianHint')} run={() => createZaloLinkCode('guardian', g.linkId)} />}
        </div>
      ))}
      {canWrite && list.length < 2 && (
        <form className="stack" onSubmit={(e) => {
          e.preventDefault(); setErr(null);
          void addGuardian(p.student.id, { fullName: name.trim(), phone: phone.trim() || null, email: null, relationship: rel.trim() || null })
            .then(() => { setName(''); setPhone(''); setRel(''); onAdded(); }, () => setErr(t('app.error')));
        }}>
          <h3>{t('profile.addGuardian')}</h3>
          <label className="field"><span>{t('profile.guardianName')}</span><input required value={name} onChange={(e) => setName(e.target.value)} /></label>
          <div className="row">
            <label className="field"><span>{t('profile.phone')}</span><input type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
            <label className="field"><span>{t('profile.relationship')}</span><input value={rel} onChange={(e) => setRel(e.target.value)} placeholder={t('profile.relationshipPh')} /></label>
          </div>
          {err && <Notice kind="error" text={err} />}
          <button className="btn">{t('profile.addGuardian')}</button>
        </form>
      )}
    </section>
  );
}

/** FR-K02: permanent deletion on request, confirmed by typing the student's name. */
function DeleteStudent({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const matches = typed.trim().normalize('NFC') === name.trim().normalize('NFC');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!matches) return;
    setBusy(true); setErr(false);
    try {
      const r = await deleteStudent(id);
      navigate('/teacher/classes', { replace: true, state: { notice: t('profile.deleted', { name, date: `${formatDate(r.backupsExpireAt.slice(0, 10))}/${r.backupsExpireAt.slice(0, 4)}` }) } });
    } catch { setErr(true); setBusy(false); }
  };

  return (
    <form className="card stack danger-zone" onSubmit={(e) => void submit(e)}>
      <h2>{t('profile.deleteTitle')}</h2>
      <p className="small">{t('profile.deleteHint')}</p>
      <label className="field"><span>{t('profile.deleteConfirmLabel', { name })}</span>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
      </label>
      <button type="submit" className="btn btn--danger" disabled={!matches || busy}>{t('profile.deleteButton')}</button>
      {err && <Notice kind="error" text={t('app.error')} />}
    </form>
  );
}
