import {
  addDays, allowedEvidence, dailyLoadWarnings, isoDowOf, parseWeekParam, shiftWeek, SKILLS, validateTask, zonedToInstant,
  type Skill, type TaskError,
} from '@domain/mod.ts';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ErrorBox, Loading, Notice } from '../components/States.tsx';
import { WeekNav } from '../components/WeekNav.tsx';
import { getChallenge, listClasses, listTemplates, saveChallenge, saveTemplate, tenantSettings } from '../lib/api.ts';
import { currentWeek, formatDate } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { ChallengePayload, TaskDraftInput, VocabInput } from '../lib/types.ts';

let keySeq = 0;
const key = () => `k${++keySeq}`;

function blankTask(dayOffset = 0, skill: Skill = 'writing'): TaskDraftInput {
  return { key: key(), dayOffset, skill, evidenceType: allowedEvidence(skill)[0], title: '', prompt: '', estMinutes: 30,
           dueTime: tenantSettings().defaultDueTime, minWords: null, minAudioSeconds: null };
}
const fromPayload = (p: ChallengePayload, keepIds: boolean): TaskDraftInput[] =>
  p.tasks.map((t) => ({ ...t, id: keepIds ? t.id : undefined, key: key() }));

/** Default authoring week: this week Mon–Fri, next week on Saturday/Sunday (Sunday is authoring day, BR-01). */
function defaultWeek(): string {
  const { today, weekStart } = currentWeek();
  return isoDowOf(today) >= 6 ? shiftWeek(weekStart, 1) : weekStart;
}

/** FR-C01/C02/C03/C05: build a weekly challenge for one or more classes, from a template, last week or blank. */
export default function ChallengeEditor() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const week = parseWeekParam(params.get('week'), defaultWeek());
  const classes = useAsync(listClasses);
  const templates = useAsync(listTemplates);
  const primary = params.get('class') ?? classes.data?.[0]?.id ?? '';
  const existing = useAsync(() => (primary ? getChallenge(primary, week) : Promise.resolve(null)), [primary, week]);

  if (classes.loading || existing.loading) return <Loading />;
  if (classes.error || !classes.data) return <ErrorBox onRetry={classes.reload} />;
  if (existing.error) return <ErrorBox onRetry={existing.reload} />;
  if (classes.data.length === 0) return <p className="muted">{t('classes.empty')}</p>;

  return (
    <Editor key={`${primary}|${week}|${existing.data ? 'e' : 'n'}`}
      week={week} primary={primary} classes={classes.data.map((c) => ({ id: c.id, name: c.name }))}
      existing={existing.data ?? null} templates={templates.data ?? []} onTemplatesChanged={templates.reload}
      setParam={(k, v) => setParams((p) => { const n = new URLSearchParams(p); n.set(k, v); return n; }, { replace: true })} />
  );
}

function Editor({ week, primary, classes, existing, templates, onTemplatesChanged, setParam }: {
  week: string; primary: string; classes: { id: string; name: string }[];
  existing: (ChallengePayload & { released: boolean }) | null;
  templates: { id: string; name: string; payload: ChallengePayload }[];
  onTemplatesChanged: () => void;
  setParam: (k: string, v: string) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const s = tenantSettings();
  const [targets, setTargets] = useState<string[]>([primary]);
  const [theme, setTheme] = useState(existing?.theme ?? '');
  const [vocab, setVocab] = useState<VocabInput[]>(existing?.vocab ?? []);
  const [tasks, setTasks] = useState<TaskDraftInput[]>(existing ? fromPayload(existing, true) : []);
  const [releaseMode, setReleaseMode] = useState<'daily' | 'all_at_publish'>('daily');
  const [tplName, setTplName] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [tried, setTried] = useState(false);

  const errors = useMemo(() => new Map(tasks.map((task) => [task.key, validateTask({
    title: task.title, skill: task.skill, evidenceType: task.evidenceType, estMinutes: task.estMinutes,
    taskDate: addDays(week, task.dayOffset),
    dueAt: /^\d{2}:\d{2}$/.test(task.dueTime) ? zonedToInstant(addDays(week, task.dayOffset), task.dueTime, s.timezone) : undefined,
  }, week, s)])), [tasks, week, s]);
  const warnings = dailyLoadWarnings(tasks.map((x) => ({ taskDate: addDays(week, x.dayOffset), estMinutes: x.estMinutes })), s);
  const invalid = [...errors.values()].some((e) => e.length > 0) || !theme.trim() || tasks.length === 0;

  const payload = (): ChallengePayload => ({
    theme, vocab: vocab.filter((v) => v.term.trim()),
    tasks: tasks.map((x) => { const rest: Partial<TaskDraftInput> = { ...x }; delete rest.key; return rest as Omit<TaskDraftInput, 'key'>; }),
  });
  const patch = (k: string, p: Partial<TaskDraftInput>) => setTasks((ts) => ts.map((x) => (x.key === k ? { ...x, ...p } : x)));

  const loadFrom = async (src: 'last' | string) => {
    if (src === 'last') {
      const last = await getChallenge(primary, shiftWeek(week, -1));
      if (!last) { setNotice({ kind: 'error', text: t('authoring.noLastWeek') }); return; }
      setTheme(last.theme); setVocab(last.vocab); setTasks(fromPayload(last, false));
    } else {
      const tpl = templates.find((x) => x.id === src);
      if (!tpl) return;
      setTheme(tpl.payload.theme); setVocab(tpl.payload.vocab); setTasks(fromPayload(tpl.payload, false)); // FR-C03: dates shift to this week
    }
    setNotice({ kind: 'ok', text: t('authoring.loaded') });
  };

  const save = async (publish: boolean) => {
    setTried(true);
    if (invalid) { setNotice({ kind: 'error', text: t('authoring.fixErrors') }); return; }
    setBusy(true);
    try {
      // Copies to other classes are new tasks (ids belong to the primary class only).
      await saveChallenge([primary], week, payload(), { publish, releaseMode });
      const others = targets.filter((c) => c !== primary);
      if (others.length) await saveChallenge(others, week, { ...payload(), tasks: payload().tasks.map((x) => ({ ...x, id: undefined })) }, { publish, releaseMode });
      setNotice({ kind: 'ok', text: publish ? t('authoring.published') : t('authoring.savedDraft') });
      if (publish) navigate(`/teacher/calendar?class=${primary}&week=${week}`);
    } catch (e) {
      setNotice({ kind: 'error', text: (e as { code?: string }).code === 'released_delete' ? t('authoring.releasedDelete') : t('app.error') });
    } finally { setBusy(false); }
  };

  const errText = (e: TaskError) => t(`authoring.error.${e}`, { time: `${t(`weekdayLong.${s.cutoff.isoDow}`)} ${s.cutoff.time}` });

  return (
    <div className="stack-lg">
      <Link to="/teacher/calendar" className="back">← {t('nav.calendar')}</Link>
      <header className="stack">
        <h1>{existing ? t('authoring.editTitle') : t('authoring.title')}</h1>
        <WeekNav weekStart={week} onChange={(w) => setParam('week', w)} />
        {existing?.released && <p className="notice">{t('authoring.releasedNote')}</p>}
      </header>

      <section className="card stack">
        <h2>{t('authoring.classes')}</h2>
        <label className="field"><span>{t('authoring.primaryClass')}</span>
          <select value={primary} onChange={(e) => setParam('class', e.target.value)}>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        {classes.length > 1 && (
          <fieldset className="fieldset">
            <legend>{t('authoring.alsoFor')}</legend>
            {classes.filter((c) => c.id !== primary).map((c) => (
              <label key={c.id} className="check">
                <input type="checkbox" checked={targets.includes(c.id)}
                  onChange={(e) => setTargets((x) => (e.target.checked ? [...x, c.id] : x.filter((y) => y !== c.id)))} /> {c.name}
              </label>
            ))}
          </fieldset>
        )}
        {!existing && (
          <div className="row">
            <button type="button" className="btn" onClick={() => void loadFrom('last')}>{t('authoring.fromLastWeek')}</button>
            {templates.length > 0 && (
              <label className="field field--inline"><span>{t('authoring.fromTemplate')}</span>
                <select defaultValue="" onChange={(e) => e.target.value && void loadFrom(e.target.value)}>
                  <option value="">—</option>
                  {templates.map((tp) => <option key={tp.id} value={tp.id}>{tp.name}</option>)}
                </select>
              </label>
            )}
          </div>
        )}
      </section>

      <section className="card stack">
        <label className="field"><span>{t('authoring.theme')}</span>
          <input value={theme} onChange={(e) => setTheme(e.target.value)} aria-invalid={tried && !theme.trim()} lang="en" />
        </label>
        {tried && !theme.trim() && <p className="error small">{t('authoring.themeRequired')}</p>}
        <h2>{t('authoring.vocab')}</h2>
        {vocab.map((v, i) => (
          <div key={i} className="vocab-row">
            <input aria-label={t('authoring.term')} placeholder={t('authoring.term')} value={v.term} lang="en" onChange={(e) => setVocab((x) => x.map((y, j) => (j === i ? { ...y, term: e.target.value } : y)))} />
            <input aria-label={t('authoring.meaning')} placeholder={t('authoring.meaning')} value={v.meaning} onChange={(e) => setVocab((x) => x.map((y, j) => (j === i ? { ...y, meaning: e.target.value } : y)))} />
            <input aria-label={t('authoring.example')} placeholder={t('authoring.example')} value={v.example} lang="en" onChange={(e) => setVocab((x) => x.map((y, j) => (j === i ? { ...y, example: e.target.value } : y)))} />
            <button type="button" className="btn btn--ghost" aria-label={t('task.remove')} onClick={() => setVocab((x) => x.filter((_, j) => j !== i))}>{'✕'}</button>
          </div>
        ))}
        <button type="button" className="btn btn--ghost" onClick={() => setVocab((x) => [...x, { term: '', meaning: '', example: '' }])}>+ {t('authoring.addWord')}</button>
      </section>

      <section className="stack">
        <h2>{t('authoring.tasks')}</h2>
        {warnings.map((w) => (
          <p key={w.date} className="notice" role="status">
            {t(w.kind === 'over' ? 'authoring.loadOver' : 'authoring.loadUnder', { day: `${t(`weekday.${isoDowOf(w.date)}`)} ${formatDate(w.date)}`, minutes: w.minutes, min: s.dailyLoadMinutes.min, max: s.dailyLoadMinutes.max })}
          </p>
        ))}
        {tasks.length === 0 && <p className="card muted">{t('authoring.noTasks')}</p>}
        {tasks.map((task, i) => {
          const errs = errors.get(task.key) ?? [];
          const showErr = tried || !!task.title;
          const ev = allowedEvidence(task.skill);
          return (
            <fieldset key={task.key} className="card stack task-editor">
              <legend className="sr-only">{t('authoring.taskN', { n: i + 1 })}</legend>
              <div className="task-editor__grid">
                <label className="field"><span>{t('authoring.day')}</span>
                  <select value={task.dayOffset} onChange={(e) => patch(task.key, { dayOffset: Number(e.target.value) })}>
                    {[0, 1, 2, 3, 4, 5].map((o) => <option key={o} value={o}>{t(`weekdayLong.${o + 1}`)} {formatDate(addDays(week, o))}</option>)}
                  </select>
                </label>
                <label className="field"><span>{t('grading.skill')}</span>
                  <select value={task.skill} onChange={(e) => { const sk = e.target.value as Skill; patch(task.key, { skill: sk, evidenceType: allowedEvidence(sk)[0] }); }}>
                    {SKILLS.map((sk) => <option key={sk} value={sk}>{t(`skill.${sk}`)}</option>)}
                  </select>
                </label>
                {ev.length > 1 && (
                  <label className="field"><span>{t('authoring.evidence')}</span>
                    <select value={task.evidenceType} onChange={(e) => patch(task.key, { evidenceType: e.target.value as TaskDraftInput['evidenceType'] })}>
                      {ev.map((x) => <option key={x} value={x}>{t(`evidence.${x}`)}</option>)}
                    </select>
                  </label>
                )}
                <label className="field"><span>{t('authoring.minutes')}</span>
                  <input type="number" inputMode="numeric" min={1} max={240} value={task.estMinutes} onChange={(e) => patch(task.key, { estMinutes: Number(e.target.value) })} />
                </label>
                <label className="field"><span>{t('authoring.due')}</span>
                  <input type="time" value={task.dueTime} onChange={(e) => patch(task.key, { dueTime: e.target.value })} />
                </label>
                {task.skill === 'writing' && (
                  <label className="field"><span>{t('authoring.minWords')}</span>
                    <input type="number" inputMode="numeric" min={1} value={task.minWords ?? ''} onChange={(e) => patch(task.key, { minWords: e.target.value ? Number(e.target.value) : null })} />
                  </label>
                )}
                {task.skill === 'speaking' && (
                  <label className="field"><span>{t('authoring.minAudio', { def: s.minAudioSeconds })}</span>
                    <input type="number" inputMode="numeric" min={1} max={300} value={task.minAudioSeconds ?? ''} onChange={(e) => patch(task.key, { minAudioSeconds: e.target.value ? Number(e.target.value) : null })} />
                  </label>
                )}
              </div>
              <label className="field"><span>{t('authoring.taskTitle')}</span>
                <input value={task.title} lang="en" onChange={(e) => patch(task.key, { title: e.target.value })} aria-invalid={showErr && errs.includes('missing_title')} />
              </label>
              <label className="field"><span>{t('task.prompt')}</span>
                <textarea rows={3} value={task.prompt} lang="en" onChange={(e) => patch(task.key, { prompt: e.target.value })} />
              </label>
              {showErr && errs.length > 0 && (
                <ul className="error small" role="alert">{errs.map((e) => <li key={e}>{errText(e)}</li>)}</ul>
              )}
              <div className="row">
                <button type="button" className="btn btn--ghost" onClick={() => setTasks((ts) => [...ts.slice(0, i + 1), { ...task, id: undefined, key: key() }, ...ts.slice(i + 1)])}>{t('authoring.duplicate')}</button>
                <button type="button" className="btn btn--ghost" onClick={() => setTasks((ts) => ts.filter((x) => x.key !== task.key))}>{t('task.remove')}</button>
              </div>
            </fieldset>
          );
        })}
        <button type="button" className="btn" onClick={() => setTasks((ts) => [...ts, blankTask(Math.min(5, (ts.at(-1)?.dayOffset ?? -1) + 1))])}>+ {t('authoring.addTask')}</button>
      </section>

      <section className="card stack">
        <fieldset className="fieldset">
          <legend>{t('authoring.release')}</legend>
          <label className="check"><input type="radio" name="rm" checked={releaseMode === 'daily'} onChange={() => setReleaseMode('daily')} /> {t('authoring.releaseDaily')}</label>
          <label className="check"><input type="radio" name="rm" checked={releaseMode === 'all_at_publish'} onChange={() => setReleaseMode('all_at_publish')} /> {t('authoring.releaseAll')}</label>
        </fieldset>
        <div className="row">
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save(true)}>{t('authoring.publish')}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void save(false)}>{t('authoring.saveDraft')}</button>
        </div>
        <div className="row">
          <input aria-label={t('authoring.templateName')} placeholder={t('authoring.templateName')} value={tplName} onChange={(e) => setTplName(e.target.value)} />
          <button type="button" className="btn btn--ghost" disabled={busy || !tplName.trim() || tasks.length === 0}
            onClick={() => { setBusy(true); saveTemplate(tplName.trim(), payload()).then(() => { setTplName(''); onTemplatesChanged(); setNotice({ kind: 'ok', text: t('authoring.templateSaved') }); }, () => setNotice({ kind: 'error', text: t('app.error') })).finally(() => setBusy(false)); }}>
            {t('authoring.saveTemplate')}
          </button>
        </div>
        {notice && <Notice kind={notice.kind} text={notice.text} />}
      </section>
    </div>
  );
}
