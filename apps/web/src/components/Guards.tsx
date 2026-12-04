import type { ReactNode } from 'react';
import { Navigate } from 'react-router';
import { useAuth, useIsAuthenticated } from '../lib/auth.tsx';
import { pendingInvite } from '../lib/invite.ts';
import { Loading } from './States.tsx';

/** Requires sign-in and, optionally, a home type. Permission checks inside data are enforced by RLS. */
export function RequireAuth({ children, home }: { children: ReactNode; home?: 'teacher' | 'student' }) {
  const auth = useAuth();
  const authed = useIsAuthenticated();
  if (auth.loading) return <Loading />;
  if (!authed) return <Navigate to="/login" replace />;
  if (pendingInvite()) return <Navigate to="/invite" replace />;
  if (auth.home === 'none') return <Navigate to="/onboarding" replace />;
  if (home && auth.home !== home) return <Navigate to={auth.home === 'teacher' ? '/teacher' : '/today'} replace />;
  return <>{children}</>;
}

export function HomeRedirect() {
  const auth = useAuth();
  const authed = useIsAuthenticated();
  if (auth.loading) return <Loading />;
  if (!authed) return <Navigate to="/login" replace />;
  if (pendingInvite()) return <Navigate to="/invite" replace />;
  if (auth.home === 'teacher') return <Navigate to="/teacher" replace />;
  if (auth.home === 'student') return <Navigate to="/today" replace />;
  return <Navigate to="/onboarding" replace />;
}
