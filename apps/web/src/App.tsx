import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { HomeRedirect, RequireAuth } from './components/Guards.tsx';
import { Layout } from './components/Layout.tsx';
import { Loading } from './components/States.tsx';
import { AuthProvider } from './lib/auth.tsx';

// Route-level code splitting keeps the first load small (NFR-P01).
const Login = lazy(() => import('./pages/Login.tsx'));
const AuthCallback = lazy(() => import('./pages/AuthCallback.tsx'));
const Onboarding = lazy(() => import('./pages/Onboarding.tsx'));
const TeacherDashboard = lazy(() => import('./pages/TeacherDashboard.tsx'));
const ClassesList = lazy(() => import('./pages/ClassesList.tsx'));
const ClassDetail = lazy(() => import('./pages/ClassDetail.tsx'));
const StudentToday = lazy(() => import('./pages/StudentToday.tsx'));
const GuardianReport = lazy(() => import('./pages/GuardianReport.tsx'));
const NotFound = lazy(() => import('./pages/NotFound.tsx'));

const s = (node: ReactNode) => <Suspense fallback={<Loading />}>{node}</Suspense>;

export const routes = [
  { path: '/', element: <HomeRedirect /> },
  { path: '/login', element: s(<Login />) },
  { path: '/auth/callback', element: s(<AuthCallback />) },
  { path: '/onboarding', element: s(<Onboarding />) },
  { path: '/r', element: s(<GuardianReport />) }, // public, token in URL fragment
  {
    element: <Layout />,
    children: [
      { path: '/teacher', element: <RequireAuth home="teacher">{s(<TeacherDashboard />)}</RequireAuth> },
      { path: '/teacher/classes', element: <RequireAuth home="teacher">{s(<ClassesList />)}</RequireAuth> },
      { path: '/teacher/classes/:id', element: <RequireAuth home="teacher">{s(<ClassDetail />)}</RequireAuth> },
      { path: '/today', element: <RequireAuth home="student">{s(<StudentToday />)}</RequireAuth> },
    ],
  },
  { path: '*', element: s(<NotFound />) },
];

const router = createBrowserRouter(routes);

export default function App() {
  return (
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
}
