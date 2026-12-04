import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet } from 'react-router';
import { useAuth, useCan } from '../lib/auth.tsx';
import { isDemo } from '../lib/supabase.ts';

export function Layout() {
  const { t } = useTranslation();
  const { home, context, signOut } = useAuth();
  const can = useCan();
  // Navigation follows permissions (FR-A02), e.g. an assistant without report.review sees no Reports tab.
  const links = home === 'teacher'
    ? [
        { to: '/teacher', label: t('nav.dashboard'), end: true, show: true },
        { to: '/teacher/calendar', label: t('nav.calendar'), end: false, show: true },
        { to: '/teacher/homework', label: t('nav.homework'), end: false, show: true },
        { to: '/teacher/grading', label: t('nav.grading'), end: false, show: can('submission.grade') },
        { to: '/teacher/classes', label: t('nav.classes'), end: false, show: true },
        { to: '/teacher/reports', label: t('nav.reports'), end: false, show: can('report.review') },
      ].filter((l) => l.show)
    : home === 'student'
      ? [{ to: '/today', label: t('nav.today'), end: true }, { to: '/calendar', label: t('nav.calendar'), end: false }]
      : [];

  return (
    <div className="shell">
      <a className="skip" href="#main">{t('app.skipToContent')}</a>
      {isDemo && <div className="demo-banner" role="note">{t('app.demoBanner')}</div>}
      <header className="topbar">
        <span className="brand">{t('app.name')}</span>
        <span className="topbar__ctx muted">{context?.tenantName}</span>
        {home === 'teacher' && (can('tenant.manage') || can('data.export')) && (
          <Link className="btn btn--ghost" to="/teacher/settings" aria-label={t('settings.title')}><span aria-hidden="true">⚙</span></Link>
        )}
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
