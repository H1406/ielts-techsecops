import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate } from 'react-router';
import { useAuth, useIsAuthenticated } from '../lib/auth.tsx';
import { isDemo } from '../lib/supabase.ts';

export default function Login() {
  const { t } = useTranslation();
  const auth = useAuth();
  const authed = useIsAuthenticated();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  if (authed && !auth.loading) return <Navigate to="/" replace />;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(false);
    try { await fn(); } catch { setError(true); } finally { setBusy(false); }
  };

  const onSend = (e: FormEvent) => { e.preventDefault(); void run(async () => { await auth.sendEmailOtp(email); setStep('code'); }); };
  const onVerify = (e: FormEvent) => { e.preventDefault(); void run(async () => { await auth.verifyEmailOtp(email, code); navigate('/'); }); };

  return (
    <main className="auth-page" id="main">
      <div className="card auth-card">
        <h1>{t('app.name')}</h1>
        <p className="muted">{t('app.tagline')}</p>

        {!isDemo && (
          <>
            <h2>{t('login.title')}</h2>
            <button className="btn btn--primary btn--block" disabled={busy} onClick={() => void run(auth.signInWithGoogle)}>
              {t('login.google')}
            </button>
            <p className="divider">{t('login.or')}</p>
            {step === 'email' ? (
              <form onSubmit={onSend} className="stack">
                <label htmlFor="email">{t('login.emailLabel')}</label>
                <input id="email" type="email" required autoComplete="email" inputMode="email"
                  placeholder={t('login.emailPlaceholder')} value={email} onChange={(e) => setEmail(e.target.value)} />
                <button className="btn btn--block" disabled={busy}>{t('login.sendCode')}</button>
              </form>
            ) : (
              <form onSubmit={onVerify} className="stack">
                <p role="status">{t('login.codeSent', { email })}</p>
                <label htmlFor="code">{t('login.codeLabel')}</label>
                <input id="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
                  value={code} onChange={(e) => setCode(e.target.value)} />
                <button className="btn btn--primary btn--block" disabled={busy}>{t('login.verify')}</button>
                <button type="button" className="btn btn--ghost" onClick={() => setStep('email')}>{t('login.changeEmail')}</button>
              </form>
            )}
            {error && <p className="error" role="alert">{t('app.error')}</p>}
            <p className="muted small">{t('login.invited')}</p>
          </>
        )}

        {isDemo && (
          <div className="stack">
            <h2>{t('login.demoTitle')}</h2>
            <button className="btn btn--primary btn--block" onClick={() => { auth.enterDemo('owner'); navigate('/teacher'); }}>{t('login.demoTeacher')}</button>
            <button className="btn btn--block" onClick={() => { auth.enterDemo('student'); navigate('/today'); }}>{t('login.demoStudent')}</button>
            <Link className="btn btn--ghost btn--block" to="/r#demo">{t('login.demoGuardian')}</Link>
          </div>
        )}
      </div>
    </main>
  );
}
