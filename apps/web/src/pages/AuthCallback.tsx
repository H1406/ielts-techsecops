import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { supabase } from '../lib/supabase.ts';

/** OAuth / magic-link landing page (PKCE). supabase-js exchanges the ?code automatically. */
export default function AuthCallback() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [failed, setFailed] = useState(() => new URLSearchParams(window.location.search).has('error'));

  useEffect(() => {
    if (!supabase) { navigate('/', { replace: true }); return; }
    if (failed) { navigate('/login?error=oauth', { replace: true }); return; }
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (session && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) navigate('/', { replace: true });
    });
    const timer = window.setTimeout(() => setFailed(true), 10000);
    return () => { sub.subscription.unsubscribe(); window.clearTimeout(timer); };
  }, [navigate, failed]);

  return (
    <main className="auth-page" id="main">
      <div className="card auth-card" role="status">
        {failed ? <><p>{t('callback.failed')}</p><Link to="/login">{t('login.title')}</Link></> : <p>{t('callback.working')}</p>}
      </div>
    </main>
  );
}
