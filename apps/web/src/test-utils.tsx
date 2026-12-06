// Shared render helper for page tests in demo mode.
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { AuthProvider } from './lib/auth.tsx';

export function renderAt(path: string, routes: { pattern: string; el: ReactNode }[], role: 'owner' | 'student' = 'owner') {
  localStorage.setItem('teachsecops.demoRole', role);
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          {routes.map((r) => <Route key={r.pattern} path={r.pattern} element={r.el} />)}
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}
