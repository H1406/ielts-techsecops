import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Loading, Notice } from '../components/States.tsx';
import { acceptInvite } from '../lib/api.ts';
import { useAuth, useIsAuthenticated } from '../lib/auth.tsx';
import { pendingInvite, setPendingInvite } from '../lib/invite.ts';

/**
 * FR-A01 / FR-B03: activate a student (or guardian/assistant) account from an invite link (/invite#<token>).
 * Guardians must give recorded consent before any report is sent (Law 91/2025/QH15).
 */
export default function AcceptInvite() {
  const { t } = useTranslation();
  const auth = useAuth();
  const authed = useIsAuthenticated();
  const navigate = useNavigate();
  const [token] = useState(() => {
    const fromHash = decodeURIComponent(window.location.hash.replace(/^#/, ''));
    if (fromHash) { setPendingInvite(fromHash); history.replaceState(null, '', '/invite'); }
    return fromHash || pendingInvite();
  });
  const [needConsent, setNeedConsent] = useState(false);
  const [consent, setConsent] = useState(false);
  const [state, setState] = useState<'idle' | 'busy' | 'invalid' | 'used' | 'error'>(token ? 'idle' : 'invalid');

  if (auth.loading) return <Loading />;

  const accept = async () => {
    if (!token) return;
    setState('busy');
    try {
      await acceptInvite(token, consent);
      setPendingInvite(null);
      await auth.reloadContexts();
      navigate('/', { replace: true });
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'consent_required') { setNeedConsent(true); setState('idle'); }
      else if (code === 'already_used') { setPendingInvite(null); setState('used'); }
      else if (code === 'invalid') { setPendingInvite(null); setState('invalid'); }
      else setState('error');
    }
  };

  return (
    <main className="auth-page" id="main">
      <div className="card auth-card stack">
        <h1>{t('invite.title')}</h1>
        {state === 'invalid' ? <Notice kind="error" text={t('invite.invalid')} />
          : state === 'used' ? <Notice kind="error" text={t('invite.used')} />
          : !authed ? (
            <>
              <p>{t('invite.signInFirst')}</p>
              <Link className="btn btn--primary btn--block" to="/login">{t('login.title')}</Link>
            </>
          ) : (
            <>
              <p>{t('invite.intro')}</p>
              {needConsent && (
                <div className="stack consent">
                  <p className="small">{t('invite.consentText')}</p>
                  <label className="check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> {t('invite.consentAgree')}</label>
                </div>
              )}
              <button type="button" className="btn btn--primary btn--block" disabled={state === 'busy' || (needConsent && !consent)} onClick={() => void accept()}>
                {t('invite.accept')}
              </button>
              {state === 'error' && <Notice kind="error" text={t('app.error')} />}
              <button type="button" className="btn btn--ghost" onClick={() => { setPendingInvite(null); void auth.signOut(); }}>{t('invite.notMe')}</button>
            </>
          )}
      </div>
    </main>
  );
}
