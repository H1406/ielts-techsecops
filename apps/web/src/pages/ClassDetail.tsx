import { isoDowOf, parseStudentCsv, type ImportError, type StudentImportRow } from '@domain/mod.ts';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { ErrorBox, Loading, Notice, Pct } from '../components/States.tsx';
import { addStudents, archiveClass, createZaloLinkCode, getClassDetail, updateClass } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { currentWeek, formatDate, formatDateTime } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import { ClassForm } from './ClassesList.tsx';

export default function ClassDetail() {
  const { t } = useTranslation();
  const can = useCan();
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const { data, loading, error, reload } = useAsync(() => getClassDetail(id), [id]);
  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  if (loading) return <Loading />;
  if (error) return <ErrorBox onRetry={reload} />;
  if (!data) return <p>{t('app.notFound')}</p>;
  const { summary, roster, challenge } = data;

  return (
    <div className="stack-lg">
      <Link to="/teacher/classes" className="back">← {t('classes.back')}</Link>
      <header className="stack">
        <h1>{summary.name}</h1>
        <p className="muted">
          {summary.bandMin !== null && summary.bandMax !== null && <>{t('classes.band', { min: summary.bandMin, max: summary.bandMax })} · </>}
          {summary.term && <>{summary.term} · </>}
          {t('classes.students', { count: roster.length })}
        </p>
        <div className="row">
          <Link className="btn" to={`/teacher/calendar?class=${id}`}>{t('nav.calendar')}</Link>
          {can('report.review') && <Link className="btn" to={`/teacher/analytics?class=${id}`}>{t('nav.impact')}</Link>}
          {can('challenge.write') && <Link className="btn" to={`/teacher/challenges/new?class=${id}`}>{t('authoring.create')}</Link>}
          {can('class.write') && <button type="button" className="btn btn--ghost" onClick={() => setEditing((x) => !x)}>{t('classes.edit')}</button>}
        </div>
      </header>

      {editing && (
        <ClassForm initial={{ name: summary.name, bandMin: summary.bandMin, bandMax: summary.bandMax, term: summary.term }}
          onCancel={() => setEditing(false)} onSave={async (c) => { await updateClass(id, c); setEditing(false); reload(); }} />
      )}

      <section className="card">
        <h2>{t('classes.roster')}</h2>
        {roster.length === 0 ? <p className="muted">{t('classes.noStudents')}</p> : (
          <div className="table-scroll">
            <table className="grid">
              <thead>
                <tr>
                  <th scope="col">{t('teacher.student')}</th>
                  <th scope="col">{t('teacher.completion')}</th>
                  <th scope="col">{t('classes.baseline')}</th>
                  <th scope="col">{t('classes.progress')}</th>
                </tr>
              </thead>
              <tbody>
                {roster.map((r) => (
                  <tr key={r.studentId}>
                    <th scope="row"><Link to={`/teacher/students/${r.studentId}`}>{r.name}</Link></th>
                    <td><Pct value={r.completionPct} /></td>
                    {/* BR-07: no baseline → hide progress and prompt the teacher */}
                    <td>{r.baselineOverall ?? <Link to={`/teacher/students/${r.studentId}#assessments`} className="badge badge--warn">{t('classes.noBaseline')}</Link>}</td>
                    <td>{r.progressOverall === null ? '—' : `${r.progressOverall > 0 ? '+' : ''}${r.progressOverall}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {can('student.write') && <AddStudents classId={id} onAdded={reload} />}

      <section className="card">
        <h2>{t('classes.thisWeek')}</h2>
        {!challenge ? <p className="muted">{t('classes.noChallenge')}</p> : (
          <>
            <p>{t('classes.theme', { theme: challenge.theme })}</p>
            <ul className="list">
              {challenge.tasks.map((task) => (
                <li key={task.id} className="list__item">
                  <span className="badge">{t(`weekday.${isoDowOf(task.taskDate)}`)} {formatDate(task.taskDate)}</span>
                  <span>{task.title}</span>
                  <span className="muted small">{t(`skill.${task.skill}`)} · {t('today.minutes', { count: task.estMinutes })}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {can('class.write') && <ZaloCode label={t('zalo.groupTitle')} hint={t('zalo.groupHint')} run={() => createZaloLinkCode('class_group', id)} />}

      {can('class.delete') && (
        <section className="card stack">
          <h2>{t('classes.archiveTitle')}</h2>
          <p className="small muted">{t('classes.archiveHint')}</p>
          {!confirmArchive ? <button type="button" className="btn" onClick={() => setConfirmArchive(true)}>{t('classes.archive')}</button> : (
            <div className="row">
              <button type="button" className="btn btn--danger" onClick={() => void archiveClass(id).then(() => navigate('/teacher/classes'))}>{t('classes.archiveConfirm')}</button>
              <button type="button" className="btn btn--ghost" onClick={() => setConfirmArchive(false)}>{t('app.cancel')}</button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/** FR-B02: add one student, or many from CSV; bad rows are listed by line and never block the good ones. */
function AddStudents({ classId, onAdded }: { classId: string; onAdded: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [birthYear, setBirthYear] = useState('');
  const [preview, setPreview] = useState<{ rows: StudentImportRow[]; errors: ImportError[] } | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const year = Number(currentWeek().today.slice(0, 4));

  const addOne = async (e: FormEvent) => {
    e.preventDefault();
    const { rows, errors } = parseStudentCsv(`name,birth_year\n"${name.replace(/"/g, '""')}",${birthYear}`, year);
    if (errors.length) { setNotice({ kind: 'error', text: t(`csv.reason.${errors[0].code}`) }); return; }
    setBusy(true);
    try { await addStudents(classId, rows); setName(''); setBirthYear(''); setNotice({ kind: 'ok', text: t('classes.added', { count: 1 }) }); onAdded(); }
    catch { setNotice({ kind: 'error', text: t('app.error') }); } finally { setBusy(false); }
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setPreview(parseStudentCsv(await f.text(), year));
  };

  const importRows = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const n = await addStudents(classId, preview.rows);
      setNotice({ kind: 'ok', text: t('classes.added', { count: n }) });
      setPreview(null); onAdded();
    } catch { setNotice({ kind: 'error', text: t('app.error') }); } finally { setBusy(false); }
  };

  return (
    <section className="card stack">
      <h2>{t('classes.addStudents')}</h2>
      <form className="row" onSubmit={(e) => void addOne(e)}>
        <label className="field"><span>{t('classes.studentName')}</span><input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field field--narrow"><span>{t('classes.birthYear')}</span><input inputMode="numeric" pattern="[0-9]{4}" value={birthYear} onChange={(e) => setBirthYear(e.target.value)} /></label>
        <button className="btn btn--primary" disabled={busy}>{t('classes.add')}</button>
      </form>
      <p className="small muted">{t('classes.adultHint')}</p>
      <label className="btn btn--ghost">
        {t('classes.importCsv')}
        <input type="file" accept=".csv,text/csv,text/plain" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
      </label>
      <p className="small muted">{t('classes.csvHint')}</p>
      {preview && (
        <div className="stack">
          <p>{t('classes.csvPreview', { ok: preview.rows.length, bad: preview.errors.length })}</p>
          {preview.errors.length > 0 && (
            <ul className="error small" role="alert">
              {preview.errors.map((e) => <li key={e.line}>{t('csv.line', { line: e.line })}: {t(`csv.reason.${e.code}`)}</li>)}
            </ul>
          )}
          <div className="row">
            <button type="button" className="btn btn--primary" disabled={busy || preview.rows.length === 0} onClick={() => void importRows()}>{t('classes.importN', { count: preview.rows.length })}</button>
            <button type="button" className="btn btn--ghost" onClick={() => setPreview(null)}>{t('app.cancel')}</button>
          </div>
        </div>
      )}
      {notice && <Notice kind={notice.kind} text={notice.text} />}
    </section>
  );
}

/** One-time Zalo link code (§8 "Zalo channel"); the API only stores its hash. */
export function ZaloCode({ label, hint, run }: { label: string; hint: string; run: () => Promise<{ code: string; instructions: string; expiresAt: string }> }) {
  const { t } = useTranslation();
  const [res, setRes] = useState<{ code: string; instructions: string; expiresAt: string } | null>(null);
  const [err, setErr] = useState(false);
  return (
    <section className="card stack">
      <h2>{label}</h2>
      <p className="small muted">{hint}</p>
      <button type="button" className="btn" onClick={() => { setErr(false); run().then(setRes, () => setErr(true)); }}>{res ? t('zalo.newCode') : t('zalo.getCode')}</button>
      {res && (
        <div className="stack">
          <p className="code" aria-label={t('zalo.code')}>{res.code}</p>
          <p className="small">{res.instructions}</p>
          <p className="small muted">{t('zalo.expires', { time: formatDateTime(res.expiresAt) })}</p>
        </div>
      )}
      {err && <Notice kind="error" text={t('zalo.error')} />}
    </section>
  );
}
