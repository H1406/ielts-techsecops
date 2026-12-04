import {
  addDays, allowedEvidence, ANSWER_REVEAL, isoDowOf, LIMITS_EVIDENCE, parseWeekParam, QUESTION_KINDS, QUIZ_LIMITS, SKILLS, TFNG, validateQuestions,
  validateTask, YNNG, zonedToInstant,
  type AnswerReveal, type EvidenceType, type Question, type QuestionErrorCode, type QuestionKind, type Skill,
} from '@domain/mod.ts';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { letter, QuizQuestion } from '../components/QuizQuestion.tsx';
import { ErrorBox, Loading, Notice } from '../components/States.tsx';
import { WeekNav } from '../components/WeekNav.tsx';
import { createHomework, getHomework, listClasses, signTaskMedia, tenantSettings, updateHomework, uploadTaskImage } from '../lib/api.ts';
import { currentWeek, formatDate } from '../lib/dates.ts';
import { compressImage } from '../lib/media.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { StaffHomework, StoredMedia } from '../lib/types.ts';

let seq = 0;
const newQid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `q-${Date.now()}-${++seq}`);

function blankQuestion(kind: QuestionKind): Question {
  const base = { id: newQid(), kind, prompt: '', points: 1, explanation: '' };
  switch (kind) {
    case 'single': return { ...base, options: ['', '', '', ''], answer: 0 };
    case 'multi': return { ...base, options: ['', '', '', ''], answer: [] };
    case 'tfng': return { ...base, answer: 'true' };
    case 'ynng': return { ...base, answer: 'yes' };
    case 'gap': return { ...base, answer: [''], wordLimit: 2 };
  }
}

/** Default day: today (Mon–Sat) when it is in the chosen week, else Monday. */
function defaultDay(week: string): number {
  const { today } = currentWeek();
  const dow = isoDowOf(today);
  return today >= week && today <= addDays(week, 5) && dow <= 6 ? dow - 1 : 0;
}

/** FR-HW01/HW02: assign homework (new) or edit it (existing). */
export default function HomeworkEditor() {
  const { id } = useParams();
  const classes = useAsync(listClasses);
  const existing = useAsync(() => (id ? getHomework(id) : Promise.resolve(null)), [id]);
  const { t } = useTranslation();
  if (classes.loading || existing.loading) return <Loading />;
  if (classes.error || !classes.data) return <ErrorBox onRetry={classes.reload} />;
  if (existing.error) return <ErrorBox onRetry={existing.reload} />;
  if (id && !existing.data) return <p>{t('app.notFound')}</p>;
  if (classes.data.length === 0) return <p className="muted">{t('classes.empty')}</p>;
  return <Editor key={id ?? 'new'} classes={classes.data.map((c) => ({ id: c.id, name: c.name }))} existing={existing.data ?? null} />;
}

interface ImageItem { media: StoredMedia; preview: string }

function Editor({ classes, existing }: { classes: { id: string; name: string }[]; existing: StaffHomework | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const s = tenantSettings();
  const ex = existing?.task;
  const week = ex ? ex.weekStart : parseWeekParam(params.get('week'), currentWeek().weekStart);

  const [classIds, setClassIds] = useState<string[]>(ex ? [ex.classId] : [params.get('class') ?? classes[0].id]);
  const [dayOffset, setDayOffset] = useState(ex ? Math.round((Date.parse(`${ex.taskDate}T00:00:00Z`) - Date.parse(`${week}T00:00:00Z`)) / 864e5) : defaultDay(week));
  const [dueTime, setDueTime] = useState(ex ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: s.timezone }).format(new Date(ex.dueAt)) : s.defaultDueTime);
  const [skill, setSkill] = useState<Skill>(ex?.skill ?? 'reading');
  const [evidenceType, setEvidenceType] = useState<EvidenceType>(ex?.evidenceType ?? 'auto_graded');
  const [title, setTitle] = useState(ex?.title ?? '');
  const [prompt, setPrompt] = useState(ex?.prompt ?? '');
  const [estMinutes, setEstMinutes] = useState(ex?.estMinutes ?? 20);
  const [minWords, setMinWords] = useState<number | null>(ex?.minWords ?? null);
  const [maxAttempts, setMaxAttempts] = useState<number | null>(ex ? ex.maxAttempts : 1);
  const [answerReveal, setAnswerReveal] = useState<AnswerReveal>(ex?.answerReveal ?? 'after_due');
  const [releaseNow, setReleaseNow] = useState(true);
  const [questions, setQuestions] = useState<Question[]>(existing?.questions ?? []);
  const [images, setImages] = useState<ImageItem[]>([]);
  const [preview, setPreview] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needRescore, setNeedRescore] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  // Existing prompt images: show signed URLs.
  useEffect(() => {
    if (!ex?.promptMedia.length) return;
    let live = true;
    void signTaskMedia(ex.promptMedia).then((signed) => {
      if (!live) return;
      setImages(ex.promptMedia.map((m) => ({ media: m, preview: m.type === 'image' ? signed.find((x) => x.path === m.path)?.url ?? '' : m.url })));
    });
    return () => { live = false; };
  }, [ex]);

  const taskDate = addDays(week, dayOffset);
  const isQuiz = evidenceType === 'auto_graded';
  const taskErrors = validateTask({
    title, skill, evidenceType, estMinutes, taskDate,
    dueAt: /^\d{2}:\d{2}$/.test(dueTime) ? zonedToInstant(taskDate, dueTime, s.timezone) : undefined,
  }, week, s);
  const qErrors = useMemo(() => (isQuiz ? validateQuestions(questions) : []), [isQuiz, questions]);
  const errorsFor = (i: number) => qErrors.filter((e) => e.index === i).map((e) => e.code);
  const noQuestions = isQuiz && questions.length === 0;
  const invalid = taskErrors.length > 0 || qErrors.length > 0 || noQuestions || classIds.length === 0;
  const totalPoints = questions.reduce((a, q) => a + (q.points || 0), 0);

  const patchQ = (i: number, p: Partial<Question>) => setQuestions((qs) => qs.map((q, j) => (j === i ? { ...q, ...p } : q)));
  const move = (i: number, d: -1 | 1) => setQuestions((qs) => {
    const j = i + d;
    if (j < 0 || j >= qs.length) return qs;
    const n = [...qs]; [n[i], n[j]] = [n[j], n[i]]; return n;
  });

  const addImages = async (files: FileList | null) => {
    if (!files) return;
    if (images.length + files.length > LIMITS_EVIDENCE.maxPhotos) { setNotice({ kind: 'error', text: t('homework.tooManyImages', { max: LIMITS_EVIDENCE.maxPhotos }) }); return; }
    setBusy(true);
    try {
      for (const f of [...files]) {
        const blob = await compressImage(f);
        const path = await uploadTaskImage(blob);
        setImages((x) => [...x, { media: { type: 'image', path }, preview: URL.createObjectURL(blob) }]);
      }
    } catch { setNotice({ kind: 'error', text: t('homework.imageError') }); } finally { setBusy(false); }
  };

  const save = async (confirmRescore = false) => {
    setTried(true);
    if (invalid) { setNotice({ kind: 'error', text: t('authoring.fixErrors') }); return; }
    setBusy(true);
    setNotice(null);
    const cleanQs = isQuiz ? questions.map((q) => ({
      ...q, prompt: q.prompt.trim(), explanation: q.explanation?.trim() || null,
      ...(q.kind === 'gap' ? { answer: (q.answer as string[]).map((v) => v.trim()).filter(Boolean) } : {}),
      ...(q.options ? { options: q.options.map((o) => o.trim()) } : {}),
    })) : [];
    const promptMedia = images.map((x) => x.media);
    try {
      if (existing) {
        const r = await updateHomework(existing.task.id, {
          title, prompt, promptMedia, estMinutes, dueTime, minWords: skill === 'writing' ? minWords : null,
          ...(isQuiz ? { questions: cleanQs, maxAttempts, answerReveal } : {}), confirmRescore,
        });
        setNeedRescore(false);
        setNotice({ kind: 'ok', text: r.rescored ? t('homework.savedRescored', { count: r.rescored }) : t('homework.saved') });
        navigate(`/teacher/homework/${existing.task.id}`, { state: { saved: true } });
      } else {
        const items = await createHomework({
          classIds, taskDate, dueTime, skill, evidenceType, title: title.trim(), prompt, promptMedia, estMinutes,
          minWords: skill === 'writing' ? minWords : null, minAudioSeconds: null, maxAttempts: isQuiz ? maxAttempts : null, answerReveal,
          releaseNow, theme: null, questions: cleanQs,
        });
        const held = items.filter((x) => !x.released).length;
        navigate(`/teacher/homework/${items[0].taskId}`, { state: { created: items.length, held, releaseNow } });
      }
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'rescore_required') { setNeedRescore(true); return; }
      setNotice({ kind: 'error', text: code === 'forbidden' ? t('homework.forbidden') : code === 'invalid_homework' || code === 'invalid_questions' ? t('authoring.fixErrors') : t('app.error') });
    } finally { setBusy(false); }
  };

  const taskErr = (e: string) => t(`authoring.error.${e}`, { time: `${t(`weekdayLong.${s.cutoff.isoDow}`)} ${s.cutoff.time}` });
  const qErr = (c: QuestionErrorCode) => t(`homework.qError.${c}`, { max: QUIZ_LIMITS.maxOptions, min: QUIZ_LIMITS.minOptions });

  return (
    <div className="stack-lg hw-editor">
      <Link to={existing ? `/teacher/homework/${existing.task.id}` : `/teacher/homework?week=${week}`} className="back">← {existing ? t('homework.backToResults') : t('homework.title')}</Link>
      <header className="stack">
        <h1>{existing ? t('homework.editTitle') : t('homework.newTitle')}</h1>
        {!existing && <WeekNav weekStart={week} onChange={(w) => setParams((p) => { const n = new URLSearchParams(p); n.set('week', w); return n; }, { replace: true })} />}
        {ex?.releasedAt && <p className="notice">{t('homework.releasedNote')}</p>}
      </header>

      {/* 1. Who and when */}
      <section className="card stack" aria-labelledby="hw-who">
        <h2 id="hw-who">{t('homework.whoWhen')}</h2>
        {existing ? <p><strong>{ex!.className}</strong> · {t(`weekdayLong.${isoDowOf(taskDate)}`)} {formatDate(taskDate)}</p> : (
          <>
            <fieldset className="fieldset">
              <legend>{t('homework.classes')}</legend>
              <div className="chips-row">
                {classes.map((c) => (
                  <button key={c.id} type="button" className="pill" aria-pressed={classIds.includes(c.id)}
                    onClick={() => setClassIds((x) => (x.includes(c.id) ? x.filter((y) => y !== c.id) : [...x, c.id]))}>{c.name}</button>
                ))}
              </div>
              {tried && classIds.length === 0 && <p className="error small" role="alert">{t('homework.pickClass')}</p>}
            </fieldset>
            <fieldset className="fieldset">
              <legend>{t('authoring.day')}</legend>
              <div className="chips-row">
                {[0, 1, 2, 3, 4, 5].map((o) => (
                  <button key={o} type="button" className="pill" aria-pressed={dayOffset === o} onClick={() => setDayOffset(o)}>
                    {t(`weekday.${o + 1}`)} {formatDate(addDays(week, o))}
                  </button>
                ))}
              </div>
            </fieldset>
          </>
        )}
        <div className="row">
          <label className="field field--narrow"><span>{t('authoring.due')}</span>
            <input type="time" value={dueTime} onChange={(e) => setDueTime(e.target.value)} />
          </label>
          <label className="field field--narrow"><span>{t('authoring.minutes')}</span>
            <input type="number" inputMode="numeric" min={1} max={240} value={estMinutes} onChange={(e) => setEstMinutes(Number(e.target.value))} />
          </label>
        </div>
      </section>

      {/* 2. What */}
      <section className="card stack" aria-labelledby="hw-what">
        <h2 id="hw-what">{t('homework.content')}</h2>
        {!existing && (
          <div className="row">
            <label className="field"><span>{t('grading.skill')}</span>
              <select value={skill} onChange={(e) => { const sk = e.target.value as Skill; setSkill(sk); setEvidenceType(allowedEvidence(sk).includes('auto_graded') ? 'auto_graded' : allowedEvidence(sk)[0]); }}>
                {SKILLS.map((sk) => <option key={sk} value={sk}>{t(`skill.${sk}`)}</option>)}
              </select>
            </label>
            <label className="field"><span>{t('homework.howSubmit')}</span>
              <select value={evidenceType} onChange={(e) => setEvidenceType(e.target.value as EvidenceType)} disabled={allowedEvidence(skill).length === 1}>
                {allowedEvidence(skill).map((x) => <option key={x} value={x}>{t(`homework.evidence.${x}`)}</option>)}
              </select>
            </label>
          </div>
        )}
        <p className="small muted">{t(`homework.evidenceHelp.${evidenceType}`)}</p>
        <label className="field"><span>{t('authoring.taskTitle')}</span>
          <input value={title} lang="en" maxLength={200} onChange={(e) => setTitle(e.target.value)} aria-invalid={tried && !title.trim()} placeholder={t('homework.titlePlaceholder')} />
        </label>
        <label className="field"><span>{t('homework.instructions')}</span>
          <textarea rows={5} value={prompt} lang="en" maxLength={5000} onChange={(e) => setPrompt(e.target.value)} placeholder={t('homework.instructionsPlaceholder')} />
        </label>
        <div className="stack">
          <span className="small"><strong>{t('homework.images')}</strong> · {t('homework.imagesHelp', { max: LIMITS_EVIDENCE.maxPhotos })}</span>
          {images.length > 0 && (
            <ul className="thumbs">
              {images.map((im, i) => (
                <li key={i}>
                  <img src={im.preview} alt={t('task.promptImageN', { n: i + 1 })} />
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setImages((x) => x.filter((_, j) => j !== i))}>{t('task.remove')}</button>
                </li>
              ))}
            </ul>
          )}
          <label className="btn">
            + {t('homework.addImages')}
            <input type="file" accept="image/*" multiple className="sr-only" disabled={busy || images.length >= LIMITS_EVIDENCE.maxPhotos} onChange={(e) => { void addImages(e.target.files); e.target.value = ''; }} />
          </label>
        </div>
        {skill === 'writing' && (
          <label className="field field--narrow"><span>{t('authoring.minWords')}</span>
            <input type="number" inputMode="numeric" min={1} value={minWords ?? ''} onChange={(e) => setMinWords(e.target.value ? Number(e.target.value) : null)} />
          </label>
        )}
        {tried && taskErrors.length > 0 && <ul className="error small" role="alert">{taskErrors.map((e) => <li key={e}>{taskErr(e)}</li>)}</ul>}
      </section>

      {/* 3. Questions */}
      {isQuiz && (
        <section className="stack" aria-labelledby="hw-q">
          <div className="toolbar">
            <h2 id="hw-q">{t('homework.questions')} <span className="muted small">{t('homework.questionSummary', { count: questions.length, points: totalPoints })}</span></h2>
            {questions.length > 0 && (
              <div className="segmented" role="group" aria-label={t('homework.mode')}>
                <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>{t('homework.edit')}</button>
                <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>{t('homework.preview')}</button>
              </div>
            )}
          </div>
          {preview ? (
            <div className="stack preview-frame">
              <p className="small muted">{t('homework.previewHelp')}</p>
              {questions.map((q, i) => <QuizQuestion key={q.id} q={q} n={i + 1} value={undefined} onChange={() => undefined} />)}
            </div>
          ) : (
            <>
              {questions.length === 0 && <p className="card muted">{t('homework.noQuestions')}</p>}
              {questions.map((q, i) => (
                <QuestionEditor key={q.id} q={q} i={i} count={questions.length} errors={tried || q.prompt ? errorsFor(i) : []} errText={qErr}
                  onChange={(p) => patchQ(i, p)} onMove={(d) => move(i, d)}
                  onDuplicate={() => setQuestions((qs) => [...qs.slice(0, i + 1), { ...structuredClone(q), id: newQid() }, ...qs.slice(i + 1)])}
                  onRemove={() => setQuestions((qs) => qs.filter((_, j) => j !== i))} />
              ))}
              {tried && noQuestions && <p className="error small" role="alert">{t('homework.needQuestion')}</p>}
              <div className="card stack">
                <span className="small"><strong>{t('homework.addQuestion')}</strong></span>
                <div className="chips-row">
                  {QUESTION_KINDS.map((k) => (
                    <button key={k} type="button" className="btn btn--sm" disabled={questions.length >= QUIZ_LIMITS.maxQuestions}
                      onClick={() => setQuestions((qs) => [...qs, blankQuestion(k)])}>+ {t(`quiz.kind.${k}`)}</button>
                  ))}
                </div>
              </div>
            </>
          )}

          <div className="card stack">
            <h3>{t('homework.quizSettings')}</h3>
            <label className="field field--inline"><span>{t('homework.maxAttempts')}</span>
              <select value={maxAttempts ?? 'unlimited'} onChange={(e) => setMaxAttempts(e.target.value === 'unlimited' ? null : Number(e.target.value))}>
                {[1, 2, 3, 5].map((n) => <option key={n} value={n}>{t('homework.attemptsN', { count: n })}</option>)}
                <option value="unlimited">{t('homework.attemptsUnlimited')}</option>
              </select>
            </label>
            <fieldset className="fieldset">
              <legend>{t('homework.reveal')}</legend>
              {ANSWER_REVEAL.map((r) => (
                <label key={r} className="check"><input type="radio" name="reveal" checked={answerReveal === r} onChange={() => setAnswerReveal(r)} /> {t(`homework.revealOpt.${r}`)}</label>
              ))}
            </fieldset>
          </div>
        </section>
      )}

      {/* 4. Assign */}
      <section className="card stack">
        {!existing && (
          <fieldset className="fieldset">
            <legend>{t('authoring.release')}</legend>
            <label className="check"><input type="radio" name="rel" checked={releaseNow} onChange={() => setReleaseNow(true)} /> {t('homework.releaseNow')}</label>
            <label className="check"><input type="radio" name="rel" checked={!releaseNow} onChange={() => setReleaseNow(false)} /> {t('homework.releaseOnDay', { day: `${t(`weekdayLong.${isoDowOf(taskDate)}`)} ${formatDate(taskDate)}` })}</label>
          </fieldset>
        )}
        {needRescore && (
          <div className="notice stack" role="alert">
            <p>{t('homework.rescoreConfirm')}</p>
            <div className="row">
              <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save(true)}>{t('homework.rescoreYes')}</button>
              <button type="button" className="btn" onClick={() => setNeedRescore(false)}>{t('homework.rescoreNo')}</button>
            </div>
          </div>
        )}
        <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void save()}>
          {busy ? t('task.sending') : existing ? t('homework.save') : t('homework.assign', { count: classIds.length })}
        </button>
        {notice && <Notice kind={notice.kind} text={notice.text} />}
      </section>
    </div>
  );
}

function QuestionEditor({ q, i, count, errors, errText, onChange, onMove, onDuplicate, onRemove }: {
  q: Question; i: number; count: number; errors: QuestionErrorCode[]; errText: (c: QuestionErrorCode) => string;
  onChange: (p: Partial<Question>) => void; onMove: (d: -1 | 1) => void; onDuplicate: () => void; onRemove: () => void;
}) {
  const { t } = useTranslation();
  const n = i + 1;
  const options = q.options ?? [];
  const isChoice = q.kind === 'single' || q.kind === 'multi';
  const picked = (k: number) => (q.kind === 'single' ? q.answer === k : Array.isArray(q.answer) && (q.answer as number[]).includes(k));

  const setKind = (kind: QuestionKind) => {
    const b = blankQuestion(kind);
    onChange({ kind, options: b.options && (isChoice ? options : b.options), answer: b.answer, wordLimit: b.wordLimit ?? null });
  };
  const removeOption = (k: number) => {
    const next = options.filter((_, j) => j !== k);
    const fix = (x: number) => (x > k ? x - 1 : x);
    onChange({
      options: next,
      answer: q.kind === 'single' ? (q.answer === k ? 0 : fix(q.answer as number)) : (q.answer as number[]).filter((x) => x !== k).map(fix),
    });
  };

  return (
    <fieldset className="card stack qedit" aria-invalid={errors.length > 0}>
      <legend className="qedit__legend">{t('quiz.questionN', { n })}</legend>
      <div className="row">
        <label className="field"><span>{t('homework.kind')}</span>
          <select value={q.kind} onChange={(e) => setKind(e.target.value as QuestionKind)}>
            {QUESTION_KINDS.map((k) => <option key={k} value={k}>{t(`quiz.kind.${k}`)}</option>)}
          </select>
        </label>
        <label className="field field--narrow"><span>{t('homework.pointsLabel')}</span>
          <input type="number" inputMode="numeric" min={1} max={QUIZ_LIMITS.maxPoints} value={q.points} onChange={(e) => onChange({ points: Number(e.target.value) })} />
        </label>
      </div>
      <label className="field"><span>{q.kind === 'gap' ? t('homework.gapPrompt') : t('homework.questionText')}</span>
        <textarea rows={2} lang="en" value={q.prompt} maxLength={QUIZ_LIMITS.promptMax} onChange={(e) => onChange({ prompt: e.target.value })} />
      </label>

      {isChoice && (
        <fieldset className="fieldset">
          <legend className="small">{q.kind === 'single' ? t('homework.markOne') : t('homework.markAll')}</legend>
          <ul className="list-plain">
            {options.map((o, k) => (
              <li key={k} className="optedit">
                <label className="optedit__key">
                  <input type={q.kind === 'single' ? 'radio' : 'checkbox'} name={`key-${q.id}`} checked={picked(k)}
                    onChange={(e) => onChange({ answer: q.kind === 'single' ? k : e.target.checked ? [...(q.answer as number[]), k].sort((a, b) => a - b) : (q.answer as number[]).filter((x) => x !== k) })} />
                  <span className="sr-only">{t('homework.correctOption', { letter: letter(k) })}</span>
                  <span aria-hidden="true">{letter(k)}</span>
                </label>
                <input aria-label={t('homework.optionN', { letter: letter(k) })} lang="en" value={o} maxLength={QUIZ_LIMITS.optionMax}
                  onChange={(e) => onChange({ options: options.map((x, j) => (j === k ? e.target.value : x)) })} />
                <button type="button" className="btn btn--ghost btn--sm" aria-label={t('homework.removeOption', { letter: letter(k) })}
                  disabled={options.length <= QUIZ_LIMITS.minOptions} onClick={() => removeOption(k)}>{'✕'}</button>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn--ghost btn--sm" disabled={options.length >= QUIZ_LIMITS.maxOptions} onClick={() => onChange({ options: [...options, ''] })}>+ {t('homework.addOption')}</button>
        </fieldset>
      )}

      {(q.kind === 'tfng' || q.kind === 'ynng') && (
        <fieldset className="fieldset">
          <legend className="small">{t('homework.correctLabel')}</legend>
          <div className="chips-row">
            {(q.kind === 'tfng' ? TFNG : YNNG).map((k) => (
              <button key={k} type="button" className="pill" aria-pressed={q.answer === k} onClick={() => onChange({ answer: k })}>{t(`quiz.label.${k}`)}</button>
            ))}
          </div>
        </fieldset>
      )}

      {q.kind === 'gap' && (
        <div className="row">
          <label className="field"><span>{t('homework.gapAnswers')}</span>
            <textarea rows={2} lang="en" value={(q.answer as string[]).join('\n')} onChange={(e) => onChange({ answer: e.target.value.split('\n') })} />
          </label>
          <label className="field field--narrow"><span>{t('homework.wordLimit')}</span>
            <select value={q.wordLimit ?? ''} onChange={(e) => onChange({ wordLimit: e.target.value ? Number(e.target.value) : null })}>
              <option value="">{t('homework.noLimit')}</option>
              {[1, 2, 3, 4, 5].map((w) => <option key={w} value={w}>{w}</option>)}
            </select>
          </label>
        </div>
      )}

      <label className="field"><span>{t('homework.explanation')}</span>
        <input lang="en" value={q.explanation ?? ''} maxLength={2000} onChange={(e) => onChange({ explanation: e.target.value })} />
      </label>

      {errors.length > 0 && <ul className="error small" role="alert">{errors.map((c) => <li key={c}>{errText(c)}</li>)}</ul>}

      <div className="row">
        <button type="button" className="btn btn--ghost btn--sm" disabled={i === 0} onClick={() => onMove(-1)} aria-label={t('homework.moveUp', { n })}>{'↑'}</button>
        <button type="button" className="btn btn--ghost btn--sm" disabled={i === count - 1} onClick={() => onMove(1)} aria-label={t('homework.moveDown', { n })}>{'↓'}</button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onDuplicate}>{t('authoring.duplicate')}</button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onRemove}>{t('task.remove')}</button>
      </div>
    </fieldset>
  );
}
