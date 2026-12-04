import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isDemo } from '../lib/supabase.ts';
import { disablePush, enablePush, pushState, type PushState } from '../lib/push.ts';
import { Notice } from './States.tsx';

/** Opt in to web push on this device (FR-G01). Hidden in demo mode and while the state is unknown. */
export function PushToggle() {
  const { t } = useTranslation();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);

  useEffect(() => {
    if (isDemo) return;
    let live = true;
    pushState().then((s) => { if (live) setState(s); }, () => { if (live) setState('unsupported'); });
    return () => { live = false; };
  }, []);

  if (isDemo || state === null || state === 'not_configured') return null;
  const run = (fn: () => Promise<PushState>) => {
    setBusy(true); setErr(false);
    fn().then(setState, () => setErr(true)).finally(() => setBusy(false));
  };

  return (
    <section className="card stack">
      <h2>{t('push.title')}</h2>
      <p className="small muted">{t('push.hint')}</p>
      {state === 'unsupported' && <p className="small">{t('push.unsupported')}</p>}
      {state === 'denied' && <p className="small">{t('push.denied')}</p>}
      {state === 'on' && <p className="small">{t('push.on')}</p>}
      {state === 'off' && <button type="button" className="btn btn--primary" disabled={busy} onClick={() => run(enablePush)}>{t('push.enable')}</button>}
      {state === 'on' && <button type="button" className="btn" disabled={busy} onClick={() => run(disablePush)}>{t('push.disable')}</button>}
      {err && <Notice kind="error" text={t('push.failed')} />}
    </section>
  );
}
