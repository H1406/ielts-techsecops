import { toCsv, validateReminderSettings, type TenantSettings } from '@domain/mod.ts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PushToggle } from '../components/PushToggle.tsx';
import { ErrorBox, Loading, Notice } from '../components/States.tsx';
import { exportTenant, getSettings, saveSettings } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { currentWeek, downloadText } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';

/** NFR-M02: time rules are tenant configuration (no redeploy). FR-K01: full export. */
export default function Settings() {
  const { t } = useTranslation();
  const can = useCan();
  const { data, loading, error, reload } = useAsync(getSettings);
  return (
    <div className="stack-lg">
      <h1>{t('settings.title')}</h1>
      <PushToggle />
      {can('tenant.manage') && (loading ? <Loading /> : error || !data ? <ErrorBox onRetry={reload} /> : <SettingsForm initial={data} />)}
      {can('data.export') && <ExportCard />}
    </div>
  );
}

function SettingsForm({ initial }: { initial: TenantSettings }) {
  const { t } = useTranslation();
  const [s, setS] = useState<TenantSettings>(initial);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const errors = (() => { try { return validateReminderSettings(s); } catch { return ['invalid_time']; } })();
  const loadErr = s.dailyLoadMinutes.min > s.dailyLoadMinutes.max;
  const time = (label: string, value: string, on: (v: string) => void) => (
    <label className="field"><span>{label}</span><input type="time" required value={value} onChange={(e) => on(e.target.value)} /></label>
  );

  const save = async () => {
    if (errors.length || loadErr) { setNotice({ kind: 'error', text: t('settings.fix') }); return; }
    try { await saveSettings(s); setNotice({ kind: 'ok', text: t('settings.saved') }); } catch { setNotice({ kind: 'error', text: t('app.error') }); }
  };

  return (
    <form className="stack-lg" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <fieldset className="card stack">
        <legend>{t('settings.reminders')}</legend>
        <p className="small muted">{t('settings.remindersHint')}</p>
        <div className="row">
          {time(t('settings.morning'), s.reminderTimes.morning, (v) => setS({ ...s, reminderTimes: { ...s.reminderTimes, morning: v } }))}
          {time(t('settings.evening'), s.reminderTimes.evening, (v) => setS({ ...s, reminderTimes: { ...s.reminderTimes, evening: v } }))}
        </div>
        <div className="row">
          {time(t('settings.quietStart'), s.quietHours.start, (v) => setS({ ...s, quietHours: { ...s.quietHours, start: v } }))}
          {time(t('settings.quietEnd'), s.quietHours.end, (v) => setS({ ...s, quietHours: { ...s.quietHours, end: v } }))}
        </div>
        {errors.length > 0 && <ul className="error small" role="alert">{errors.map((e) => <li key={e}>{t(`settings.error.${e}`)}</li>)}</ul>}
      </fieldset>

      <fieldset className="card stack">
        <legend>{t('settings.reports')}</legend>
        <label className="check"><input type="radio" name="mode" checked={s.report.mode === 'auto_send'} onChange={() => setS({ ...s, report: { ...s.report, mode: 'auto_send' } })} /> {t('settings.modeAuto')}</label>
        <label className="check"><input type="radio" name="mode" checked={s.report.mode === 'review_first'} onChange={() => setS({ ...s, report: { ...s.report, mode: 'review_first' } })} /> {t('settings.modeReview')}</label>
        <div className="row">
          {time(t('settings.sendTime'), s.report.sendTime, (v) => setS({ ...s, report: { ...s.report, sendTime: v } }))}
        </div>
      </fieldset>

      <fieldset className="card stack">
        <legend>{t('settings.workload')}</legend>
        <div className="row">
          <label className="field"><span>{t('settings.loadMin')}</span><input type="number" min={0} max={600} value={s.dailyLoadMinutes.min} onChange={(e) => setS({ ...s, dailyLoadMinutes: { ...s.dailyLoadMinutes, min: Number(e.target.value) } })} /></label>
          <label className="field"><span>{t('settings.loadMax')}</span><input type="number" min={0} max={600} value={s.dailyLoadMinutes.max} onChange={(e) => setS({ ...s, dailyLoadMinutes: { ...s.dailyLoadMinutes, max: Number(e.target.value) } })} /></label>
          <label className="field"><span>{t('settings.minAudio')}</span><input type="number" min={5} max={300} value={s.minAudioSeconds} onChange={(e) => setS({ ...s, minAudioSeconds: Number(e.target.value) })} /></label>
        </div>
        {loadErr && <p className="error small" role="alert">{t('settings.loadInvalid')}</p>}
      </fieldset>
      <button className="btn btn--primary">{t('app.save')}</button>
      {notice && <Notice kind={notice.kind} text={notice.text} />}
    </form>
  );
}

/** FR-K01: JSON (everything) or CSV per table, UTF-8 with BOM so Vietnamese opens correctly in Excel. */
function ExportCard() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const stamp = currentWeek().today;
  const run = async (format: 'json' | 'csv') => {
    setBusy(true); setErr(false);
    try {
      const data = await exportTenant();
      if (format === 'json') downloadText(`teachsecops-export-${stamp}.json`, JSON.stringify(data, null, 2), 'application/json');
      else for (const [table, rows] of Object.entries(data)) if (rows.length) downloadText(`teachsecops-${table}-${stamp}.csv`, toCsv(rows), 'text/csv;charset=utf-8');
    } catch { setErr(true); } finally { setBusy(false); }
  };
  return (
    <section className="card stack">
      <h2>{t('settings.export')}</h2>
      <p className="small muted">{t('settings.exportHint')}</p>
      <div className="row">
        <button type="button" className="btn" disabled={busy} onClick={() => void run('json')}>{t('settings.exportJson')}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void run('csv')}>{t('settings.exportCsv')}</button>
      </div>
      {busy && <p role="status" className="muted">{t('app.loading')}</p>}
      {err && <Notice kind="error" text={t('app.error')} />}
    </section>
  );
}
