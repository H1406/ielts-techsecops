import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { useAuth } from '../lib/auth.tsx';
import { isDemo } from '../lib/supabase.ts';

export function Layout() {
  const { t } = useTranslation();
  const { home, context, signOut } = useAuth();
  const links = home === 'teacher'
    ? [{ to: '/teacher', label: t('nav.dashboard'), end: true }, { to: '/teacher/classes', label: t('nav.classes'), end: false }]
    : home === 'student' ? [{ to: '/today', label: t('nav.today'), end: true }] : [];

  return (
    <div className="shell">
      <a className="skip" href="#main">{t('app.skipToContent')}</a>
      {isDemo && <div className="demo-banner" role="note">{t('app.demoBanner')}</div>}
      <header className="topbar">
        <span className="brand">{t('app.name')}</span>
        <span className="topbar__ctx muted">{context?.tenantName}</span>
        <button className="btn btn--ghost" onClick={() => void signOut()}>{t('app.signOut')}</button>
      </header>
      <main id="main" className="content">
        <Outlet />
      </main>
      {links.length > 0 && (
        <nav className="bottomnav" aria-label={t('nav.main')}>
          {links.map((l) => (
            <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => (isActive ? 'active' : undefined)}>
              {l.label}
            </NavLink>
          ))}
        </nav>
      )}
    </div>
  );
}
