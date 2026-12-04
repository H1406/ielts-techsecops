import {
  canSelfMark, checkEvidence, countWords, LATE_REASONS, LIMITS_EVIDENCE,
  type EvidenceCheck, type LateReason, type SubmissionStatus,
} from '@domain/mod.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { QuizForm } from '../components/QuizForm.tsx';
import { ErrorBox, Loading, Notice } from '../components/States.tsx';
import { StatusChip } from '../components/StatusChip.tsx';
import { getTaskDetail, saveDraft, selfMarkTask, setLateReason, submitWork, tenantSettings, uploadEvidence } from '../lib/api.ts';
import { formatClock, formatDate, formatDateTime } from '../lib/dates.ts';
import { AUDIO_ACCEPT, audioDuration, compressImage, pickAudioMime } from '../lib/media.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { TaskDetail } from '../lib/types.ts';

const AUTOSAVE_MS = 10_000; // FR-D02

/** FR-D02/D03/D04/D05/D06: do and submit one task. "Saved" is shown only after the server confirms (NFR-R03). */
export default function StudentTask() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const { data, loading, error, reload } = useAsync(() => getTaskDetail(id), [id]);
  if (loading) return <Loading />;
  if (error) return <ErrorBox onRetry={reload} />;
  if (!data) return <p>{t('app.notFound')}</p>;
  return <TaskView key={data.task.id} d={data} onChanged={reload} />;
}

function TaskView({ d, onChanged }: { d: TaskDetail; onChanged: () => void }) {
  const { t } = useTranslation();
  const { task } = d;
  const [status, setStatus] = useState<SubmissionStatus>(task.status);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const closed = status === 'graded' || status === 'excused';
  const fail = (e: unknown) => setNotice({ kind: 'error', text: errorText((k) => t(k), e) });

  const after = (st: SubmissionStatus) => {
    setStatus(st);
    setNotice({ kind: 'ok', text: st === 'missed' ? t('task.savedAfterCutoff') : t('task.submitted', { status: t(`status.${st}`) }) });
    onChanged();
  };

  return (
    <div className="stack-lg">
      <Link to="/calendar" className="back">← {t('calendar.myTitle')}</Link>
      <header className="stack">
        <div className="task__head"><span className="badge">{t(`skill.${task.skill}`)}</span><StatusChip status={status} /></div>
        <h1>{task.title}</h1>
        <p className="muted small">
          {formatDate(task.taskDate)} · {t('today.dueIn', { time: formatDateTime(task.dueAt) })} · {t('today.minutes', { count: task.estMinutes })}
        </p>
      </header>

      {(task.prompt || task.promptMedia.length > 0) && <section className="card prompt"><h2>{t('task.prompt')}</h2><p className="prewrap" lang="en">{task.prompt}</p>
        {task.promptMedia.map((m, i) => m.type === 'image'
          ? <a key={m.url} href={m.url} target="_blank" rel="noreferrer noopener"><img src={m.url} alt={t('task.promptImageN', { n: i + 1 })} className="prompt__img" loading="lazy" /></a>
          : <p key={m.url}><a href={m.url} target="_blank" rel="noreferrer noopener">{m.url}</a></p>)}
      </section>}

      {d.grade && <GradeCard grade={d.grade} skill={task.skill} />}
      {(status === 'late' || status === 'missed') && <LateReasonPicker taskId={task.id} initial={d.lateReason} />}

      {closed ? <p className="card muted">{status === 'graded' ? t('task.closedGraded') : t('task.closedExcused')}</p> : (
        <section className="card stack">
          <h2>{task.evidenceType === 'auto_graded' ? t('quiz.title') : d.versions.length ? t('task.resubmit') : t('task.yourWork')}</h2>
          <p className="small">{t(`today.evidenceHint.${task.evidenceType}`)}</p>
          {task.evidenceType === 'text_or_photo' && <WritingForm d={d} onDone={after} onError={fail} />}
          {task.evidenceType === 'audio' && <AudioForm d={d} onDone={after} onError={fail} />}
          {canSelfMark(task.evidenceType) && <SelfMarkForm taskId={task.id} done={status === 'self_marked'} onDone={after} onError={fail} />}
          {task.evidenceType === 'auto_graded' && <QuizForm taskId={task.id} onDone={after} onError={fail} />}
        </section>
      )}
      {notice && <Notice kind={notice.kind} text={notice.text} />}

      {d.versions.length > 0 && task.evidenceType !== 'auto_graded' && (
        <section className="card">
          <h2>{t('task.history')}</h2>
          <ol className="list">
            {d.versions.map((v, i) => (
              <li key={v.createdAt} className="list__item">
                <span>{t('task.version', { n: i + 1, time: formatDateTime(v.createdAt) })}</span>
                <span className="muted small">
                  {v.wordCount ? t('task.words', { count: v.wordCount }) : null}
                  {v.files.length ? ` ${t('task.files', { count: v.files.length })}` : null}
                  {v.audioSeconds ? ` ${t('task.seconds', { count: v.audioSeconds })}` : null}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function errorText(t: (k: string) => string, e: unknown): string {
  const reason = (e as { reason?: string })?.reason;
  if (reason) return t(`task.evidenceError.${reason}`);
  return t('app.error');
}

class EvidenceError extends Error { constructor(public reason: string) { super(reason); } }
function assertOk(c: EvidenceCheck) { if (!c.ok) throw new EvidenceError(c.reason); }

// ---------------------------------------------------------------- Writing: text with autosave, or photos

function WritingForm({ d, onDone, onError }: { d: TaskDetail; onDone: (s: SubmissionStatus) => void; onError: (e: unknown) => void }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'text' | 'photo'>('text');
  const [text, setText] = useState(d.draftText);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [photos, setPhotos] = useState<{ blob: Blob; url: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const lastSaved = useRef(d.draftText);
  const words = countWords(text);

  // FR-D02: autosave every 10 s while the text changes.
  const autosave = useCallback(async () => {
    if (text === lastSaved.current) return;
    const v = text;
    try { await saveDraft(d.task.id, v); lastSaved.current = v; setSavedAt(new Date().toISOString()); } catch { /* retried next tick */ }
  }, [text, d.task.id]);
  useEffect(() => {
    const h = window.setInterval(() => void autosave(), AUTOSAVE_MS);
    return () => window.clearInterval(h);
  }, [autosave]);
  useEffect(() => () => photos.forEach((p) => URL.revokeObjectURL(p.url)), [photos]);

  const addPhotos = async (files: FileList | null) => {
    if (!files) return;
    setBusy(true);
    try {
      const room = LIMITS_EVIDENCE.maxPhotos - photos.length;
      if (files.length > room) throw new EvidenceError('too_many_photos');
      const out: { blob: Blob; url: string; name: string }[] = [];
      for (const f of [...files]) {
        const blob = await compressImage(f).catch(() => { throw new EvidenceError('photo_too_large'); });
        out.push({ blob, url: URL.createObjectURL(blob), name: f.name.replace(/\.\w+$/, '.jpg') });
      }
      setPhotos((p) => [...p, ...out]);
    } catch (e) { onError(e); } finally { setBusy(false); }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const usePhotos = mode === 'photo';
      assertOk(checkEvidence({ evidenceType: 'text_or_photo', minWords: d.task.minWords },
        usePhotos ? { photoCount: photos.length } : { text }));
      const paths: string[] = [];
      if (usePhotos) for (const p of photos) paths.push(await uploadEvidence(d.task.id, p.blob, p.name, text));
      const st = await submitWork(d.task.id, { body: usePhotos ? null : text, files: paths, audioSeconds: null });
      lastSaved.current = text;
      onDone(st);
    } catch (e) { onError(e); } finally { setBusy(false); }
  };

  return (
    <div className="stack">
      <div className="segmented" role="group" aria-label={t('task.howToSubmit')}>
        <button type="button" aria-pressed={mode === 'text'} onClick={() => setMode('text')}>{t('task.typeText')}</button>
        <button type="button" aria-pressed={mode === 'photo'} onClick={() => setMode('photo')}>{t('task.uploadPhotos')}</button>
      </div>
      {mode === 'text' ? (
        <>
          <label htmlFor="essay" className="sr-only">{t('task.yourWork')}</label>
          <textarea id="essay" className="essay" lang="en" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => void autosave()} rows={12} spellCheck />
          <p className="small" aria-live="polite">
            {d.task.minWords ? t('task.wordCountMin', { count: words, min: d.task.minWords }) : t('task.words', { count: words })}
            {savedAt && <span className="muted"> · {t('task.draftSaved', { time: formatClock(savedAt) })}</span>}
          </p>
        </>
      ) : (
        <>
          <label className="btn">
            {t('task.addPhotos', { max: LIMITS_EVIDENCE.maxPhotos })}
            <input type="file" accept="image/*" capture="environment" multiple className="sr-only" onChange={(e) => void addPhotos(e.target.files)} disabled={busy || photos.length >= LIMITS_EVIDENCE.maxPhotos} />
          </label>
          {photos.length > 0 && (
            <ul className="thumbs">
              {photos.map((p, i) => (
                <li key={p.url}>
                  <img src={p.url} alt={t('task.photoN', { n: i + 1 })} />
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPhotos((x) => x.filter((y) => y !== p))}>{t('task.remove')}</button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void submit()}>{busy ? t('task.sending') : t('task.submit')}</button>
    </div>
  );
}

// ---------------------------------------------------------------- Speaking: record in browser or upload

function AudioForm({ d, onDone, onError }: { d: TaskDetail; onDone: (s: SubmissionStatus) => void; onError: (e: unknown) => void }) {
  const { t } = useTranslation();
  const minSec = d.task.minAudioSeconds ?? tenantSettings().minAudioSeconds;
  const [clip, setClip] = useState<{ blob: Blob; url: string; seconds: number; name: string } | null>(null);
  const [rec, setRec] = useState<{ r: MediaRecorder; started: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [busy, setBusy] = useState(false);
  const canRecord = typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

  useEffect(() => {
    if (!rec) return;
    const h = window.setInterval(() => {
      const s = Math.floor((Date.now() - rec.started) / 1000);
      setElapsed(s);
      if (s >= LIMITS_EVIDENCE.maxAudioSeconds) rec.r.stop(); // FR-D03: ≤ 5 min
    }, 250);
    return () => window.clearInterval(h);
  }, [rec]);
  useEffect(() => () => { if (clip) URL.revokeObjectURL(clip.url); }, [clip]);

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickAudioMime();
      const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      const started = Date.now();
      r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      r.onstop = () => {
        stream.getTracks().forEach((x) => x.stop());
        const blob = new Blob(chunks, { type: r.mimeType || mime || 'audio/webm' });
        const seconds = Math.round((Date.now() - started) / 1000);
        const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('mpeg') ? 'mp3' : 'webm';
        setClip({ blob, url: URL.createObjectURL(blob), seconds, name: `recording.${ext}` });
        setRec(null);
      };
      r.start(1000);
      setElapsed(0);
      setRec({ r, started });
    } catch { onError(new EvidenceError('mic_denied')); }
  };

  const pick = async (f: File | undefined) => {
    if (!f) return;
    try {
      const seconds = Math.round(await audioDuration(f));
      setClip({ blob: f, url: URL.createObjectURL(f), seconds, name: f.name });
    } catch (e) { onError(e instanceof Error && e.message === 'audio_unreadable' ? new EvidenceError('audio_unreadable') : e); }
  };

  const submit = async () => {
    if (!clip) return;
    setBusy(true);
    try {
      assertOk(checkEvidence({ evidenceType: 'audio', minAudioSeconds: minSec }, { audioSeconds: clip.seconds, audioBytes: clip.blob.size }, minSec));
      const path = await uploadEvidence(d.task.id, clip.blob, clip.name, '');
      onDone(await submitWork(d.task.id, { body: null, files: [path], audioSeconds: clip.seconds }));
    } catch (e) { onError(e); } finally { setBusy(false); }
  };

  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return (
    <div className="stack">
      <p className="small">{t('task.audioRule', { min: minSec, max: LIMITS_EVIDENCE.maxAudioSeconds / 60 })}</p>
      {canRecord && (rec ? (
        <button type="button" className="btn btn--danger btn--block" onClick={() => rec.r.stop()}>
          <span aria-hidden="true">{'■ '}</span>{t('task.stop')} <span className="mono" aria-live="off">{mmss(elapsed)}</span>
        </button>
      ) : (
        <button type="button" className="btn btn--block" onClick={() => void start()}><span aria-hidden="true">{'● '}</span>{clip ? t('task.recordAgain') : t('task.record')}</button>
      ))}
      <label className="btn btn--ghost btn--block">
        {t('task.uploadAudio')}
        <input type="file" accept={AUDIO_ACCEPT} className="sr-only" onChange={(e) => void pick(e.target.files?.[0])} />
      </label>
      {clip && (
        <div className="stack">
          {/* FR-D03: listen back before submitting */}
          <audio controls src={clip.url} className="audio" aria-label={t('task.playback')} />
          <p className="small">{t('task.seconds', { count: clip.seconds })}</p>
          <button type="button" className="btn btn--primary btn--block" disabled={busy || !!rec} onClick={() => void submit()}>{busy ? t('task.sending') : t('task.submit')}</button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Self-mark (BR-04: self-study / vocabulary only)

function SelfMarkForm({ taskId, done, onDone, onError }: { taskId: string; done: boolean; onDone: (s: SubmissionStatus) => void; onError: (e: unknown) => void }) {
  const { t } = useTranslation();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (done) return <p>{t('task.selfMarkedDone')}</p>;
  return (
    <div className="stack">
      <label htmlFor="sm-note">{t('task.noteOptional')}</label>
      <input id="sm-note" value={note} maxLength={280} onChange={(e) => setNote(e.target.value)} />
      <button type="button" className="btn btn--primary btn--block" disabled={busy}
        onClick={() => { setBusy(true); selfMarkTask(taskId, note.trim() || undefined).then(onDone, onError).finally(() => setBusy(false)); }}>
        {t('today.markDone')}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- D06 late reason, F02 grade

function LateReasonPicker({ taskId, initial }: { taskId: string; initial: LateReason | null }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState<LateReason | null>(initial);
  const choose = (r: LateReason) => { setReason(r); void setLateReason(taskId, r).catch(() => setReason(initial)); };
  return (
    <section className="card stack" aria-labelledby="late-h">
      <h2 id="late-h">{t('task.lateReasonTitle')}</h2>
      <p className="muted small">{t('task.lateReasonPrivacy')}</p>
      <div className="chips-row" role="group" aria-labelledby="late-h">
        {LATE_REASONS.map((r) => (
          <button key={r} type="button" className="pill" aria-pressed={reason === r} onClick={() => choose(r)}>{t(`lateReason.${r}`)}</button>
        ))}
      </div>
    </section>
  );
}

function GradeCard({ grade, skill }: { grade: NonNullable<TaskDetail['grade']>; skill: string }) {
  const { t } = useTranslation();
  return (
    <section className="card card--note stack">
      <h2>{t('task.feedback')}</h2>
      {grade.overall !== null && <p><strong>{t('grading.overall')}: {grade.overall}</strong></p>}
      {grade.criteria && (
        <ul className="list">
          {Object.entries(grade.criteria).map(([k, v]) => <li key={k} className="list__item"><span>{t(`criteria.${skill}.${k}`)}</span><strong>{v}</strong></li>)}
        </ul>
      )}
      {grade.comment && <p className="prewrap">{grade.comment}</p>}
    </section>
  );
}
