import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { Notice } from '../components/States.tsx';
import { useAuth, useIsAuthenticated } from '../lib/auth.tsx';
import { pendingInvite } from '../lib/invite.ts';
import { isDemo } from '../lib/supabase.ts';

const RESEND_SECONDS = 60;

/** Google's multi-colour "G" mark, as required next to "Continue with Google" by Google's branding guidelines. */
function GoogleMark() {
  return (
    <svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 48 48">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

/** FR-A01: Google (teachers), email OTP (anyone invited), demo roles when no backend is configured. */
export default function Login() {
  const { t } = useTranslation();
  const auth = useAuth();
  const authed = useIsAuthenticated();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState<'google' | 'otp' | null>(null);
  const [error, setError] = useState<string | null>(params.get('error') ? t('login.oauthFailed') : null);
  const [resendIn, setResendIn] = useState(0);

  useEffect(() => {
    if (resendIn <= 0) return;
    const h = window.setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => window.clearTimeout(h);
  }, [resendIn]);

  if (authed && !auth.loading) return <Navigate to="/" replace />;

  const run = async (kind: 'google' | 'otp', fn: () => Promise<void>, msg = t('app.error')) => {
    setBusy(kind); setError(null);
    try { await fn(); } catch { setError(msg); } finally { setBusy(null); }
  };

  const sendCode = () => run('otp', async () => { await auth.sendEmailOtp(email.trim()); setStep('code'); setResendIn(RESEND_SECONDS); }, t('login.sendFailed'));
  const onSend = (e: FormEvent) => { e.preventDefault(); void sendCode(); };
  const onVerify = (e: FormEvent) => { e.preventDefault(); void run('otp', async () => { await auth.verifyEmailOtp(email.trim(), code.trim()); navigate('/'); }, t('login.codeInvalid')); };

  return (
    <main className="auth-page" id="main">
      <div className="card auth-card stack">
        <div className="auth-brand">
          <img src="/icon.svg" alt="" width="48" height="48" />
          <div>
            <h1>{t('app.name')}</h1>
            <p className="muted small">{t('app.tagline')}</p>
          </div>
        </div>
        {pendingInvite() && <p className="notice" role="status">{t('login.forInvite')}</p>}

        <h2>{t('login.title')}</h2>
        <button type="button" className="btn btn--google btn--block" disabled={isDemo || busy !== null}
          onClick={() => void run('google', auth.signInWithGoogle, t('login.oauthFailed'))} aria-describedby={isDemo ? 'google-demo' : 'google-hint'}>
          <GoogleMark /> <span>{busy === 'google' ? t('login.redirecting') : t('login.google')}</span>
        </button>
        {isDemo
          ? <p id="google-demo" className="small muted">{t('login.googleNeedsSetup')}</p>
          : <p id="google-hint" className="small muted">{t('login.googleHint')}</p>}

        {!isDemo && (
          <>
            <p className="divider"><span>{t('login.or')}</span></p>
            {step === 'email' ? (
              <form onSubmit={onSend} className="stack">
                <label htmlFor="email">{t('login.emailLabel')}</label>
                <input id="email" type="email" required autoComplete="email" inputMode="email"
                  placeholder={t('login.emailPlaceholder')} value={email} onChange={(e) => setEmail(e.target.value)} />
                <button className="btn btn--block" disabled={busy !== null}>{busy === 'otp' ? t('task.sending') : t('login.sendCode')}</button>
              </form>
            ) : (
              <form onSubmit={onVerify} className="stack">
                <p role="status">{t('login.codeSent', { email })}</p>
                <label htmlFor="code">{t('login.codeLabel')}</label>
                <input id="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
                  className="otp" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
                <button className="btn btn--primary btn--block" disabled={busy !== null || code.length !== 6}>{t('login.verify')}</button>
                <div className="row row--between">
                  <button type="button" className="btn btn--ghost" onClick={() => { setStep('email'); setCode(''); }}>{t('login.changeEmail')}</button>
                  <button type="button" className="btn btn--ghost" disabled={resendIn > 0 || busy !== null} onClick={() => void sendCode()}>
                    {resendIn > 0 ? t('login.resendIn', { s: resendIn }) : t('login.resend')}
                  </button>
                </div>
              </form>
            )}
            <p className="muted small">{t('login.invited')}</p>
          </>
        )}
        {error && <Notice kind="error" text={error} />}

        {isDemo && (
          <div className="stack">
            <p className="divider"><span>{t('login.demoTitle')}</span></p>
            <button className="btn btn--primary btn--block" onClick={() => { auth.enterDemo('owner'); navigate('/teacher'); }}>{t('login.demoTeacher')}</button>
            <button className="btn btn--block" onClick={() => { auth.enterDemo('student'); navigate('/today'); }}>{t('login.demoStudent')}</button>
            <Link className="btn btn--ghost btn--block" to="/r#demo">{t('login.demoGuardian')}</Link>
          </div>
        )}
        <p className="small muted">{t('login.privacy')}</p>
      </div>
    </main>
  );
}
