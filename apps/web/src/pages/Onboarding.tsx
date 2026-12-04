import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate } from 'react-router';
import { useAuth, useIsAuthenticated } from '../lib/auth.tsx';
import { supabase } from '../lib/supabase.ts';

/** First teacher sign-in: create the tenant (public.create_tenant makes the caller its owner). */
export default function Onboarding() {
  const { t } = useTranslation();
  const auth = useAuth();
  const authed = useIsAuthenticated();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!auth.loading && !authed) return <Navigate to="/login" replace />;
  if (auth.home !== 'none') return <Navigate to="/" replace />;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true); setError(false);
    const { error: err } = await supabase.rpc('create_tenant', { p_name: name.trim() });
    setBusy(false);
    if (err) { setError(true); return; }
    await auth.reloadContexts();
    navigate('/teacher', { replace: true });
  };

  return (
    <main className="auth-page" id="main">
      <form className="card auth-card stack" onSubmit={(e) => void onSubmit(e)}>
        <h1>{t('onboarding.title')}</h1>
        <p>{t('onboarding.intro')}</p>
        <label htmlFor="tenant-name">{t('onboarding.nameLabel')}</label>
        <input id="tenant-name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn--primary btn--block" disabled={busy}>{t('onboarding.create')}</button>
        {error && <p className="error" role="alert">{t('app.error')}</p>}
        <p className="muted small">{t('onboarding.studentHint')}</p>
        <button type="button" className="btn btn--ghost" onClick={() => void auth.signOut()}>{t('app.signOut')}</button>
      </form>
    </main>
  );
}
