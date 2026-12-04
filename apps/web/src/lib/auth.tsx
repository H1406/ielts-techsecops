import { can, homeFor, ROLE_PERMISSIONS, type Permission } from '@domain/mod.ts';
import type { Session } from '@supabase/supabase-js';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { setActiveTenant } from './api.ts';
import { isDemo, supabase } from './supabase.ts';
import type { TenantContext } from './types.ts';

type DemoRole = 'owner' | 'student';

interface AuthState {
  loading: boolean;
  session: Session | null;
  /** The active tenant context (R3 will add switching between several, FR-A04). */
  context: TenantContext | null;
  contexts: TenantContext[];
  home: 'teacher' | 'student' | 'none';
  signInWithGoogle: () => Promise<void>;
  sendEmailOtp: (email: string) => Promise<void>;
  verifyEmailOtp: (email: string, code: string) => Promise<void>;
  signOut: () => Promise<void>;
  reloadContexts: () => Promise<void>;
  enterDemo: (role: DemoRole) => void;
}

const AuthCtx = createContext<AuthState | null>(null);
const DEMO_KEY = 'teachsecops.demoRole';

function demoContext(role: DemoRole): TenantContext {
  return { tenantId: 'demo', tenantName: 'Lớp IELTS cô Linh', roleKey: role, permissions: [...ROLE_PERMISSIONS[role]], settings: {} };
}

export const redirectTo = () => `${window.location.origin}/auth/callback`;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(!isDemo);
  const [session, setSession] = useState<Session | null>(null);
  const [contexts, setContexts] = useState<TenantContext[]>([]);
  const [demoRole, setDemoRole] = useState<DemoRole | null>(() => (isDemo ? (localStorage.getItem(DEMO_KEY) as DemoRole | null) : null));

  const reloadContexts = useCallback(async () => {
    if (!supabase) return;
    const { data, error } = await supabase.rpc('my_contexts');
    if (error) throw new Error(error.message);
    setContexts((data ?? []).map((r: { tenant_id: string; tenant_name: string; role_key: string; permissions: string[]; settings: Record<string, unknown> }) => ({
      tenantId: r.tenant_id, tenantName: r.tenant_name, roleKey: r.role_key, permissions: r.permissions, settings: r.settings,
    })));
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      setSession(data.session);
      if (data.session) await reloadContexts().catch(() => setContexts([]));
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
      if (s) void reloadContexts().catch(() => setContexts([])); else setContexts([]);
    });
    return () => { active = false; sub.subscription.unsubscribe(); };
  }, [reloadContexts]);

  const value = useMemo<AuthState>(() => {
    const ctxs = isDemo ? (demoRole ? [demoContext(demoRole)] : []) : contexts;
    const context = ctxs[0] ?? null;
    // Set synchronously so child pages' first queries already know their tenant.
    if (!isDemo) setActiveTenant(context ? { id: context.tenantId, settings: context.settings } : null);
    return {
      loading,
      session,
      contexts: ctxs,
      context,
      home: context ? homeFor(context.permissions) : 'none',
      async signInWithGoogle() {
        if (!supabase) return;
        const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirectTo() } });
        if (error) throw new Error(error.message);
      },
      async sendEmailOtp(email) {
        if (!supabase) return;
        const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo(), shouldCreateUser: true } });
        if (error) throw new Error(error.message);
      },
      async verifyEmailOtp(email, code) {
        if (!supabase) return;
        const { error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' });
        if (error) throw new Error(error.message);
      },
      async signOut() {
        if (isDemo) { localStorage.removeItem(DEMO_KEY); setDemoRole(null); return; }
        await supabase?.auth.signOut();
      },
      reloadContexts,
      enterDemo(role) { localStorage.setItem(DEMO_KEY, role); setDemoRole(role); },
    };
  }, [loading, session, contexts, demoRole, reloadContexts]);

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(AuthCtx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}

/** True when the user is signed in (or has picked a demo role). */
export function useIsAuthenticated(): boolean {
  const { session, contexts } = useAuth();
  return isDemo ? contexts.length > 0 : !!session;
}

/** FR-A02: UI asks "may I?" by permission, never by role name. RLS enforces the same rule server-side. */
export function useCan(): (p: Permission) => boolean {
  const { context } = useAuth();
  return (p) => can(context?.permissions, p);
}
