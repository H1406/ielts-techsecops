import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { HomeRedirect, RequireAuth } from './components/Guards.tsx';
import { Layout } from './components/Layout.tsx';
import { Loading } from './components/States.tsx';
import { AuthProvider } from './lib/auth.tsx';

// Route-level code splitting keeps the first load small (NFR-P01).
const Login = lazy(() => import('./pages/Login.tsx'));
const AuthCallback = lazy(() => import('./pages/AuthCallback.tsx'));
const AcceptInvite = lazy(() => import('./pages/AcceptInvite.tsx'));
const Onboarding = lazy(() => import('./pages/Onboarding.tsx'));
const TeacherDashboard = lazy(() => import('./pages/TeacherDashboard.tsx'));
const TeacherCalendar = lazy(() => import('./pages/TeacherCalendar.tsx'));
const ClassesList = lazy(() => import('./pages/ClassesList.tsx'));
const ClassDetail = lazy(() => import('./pages/ClassDetail.tsx'));
const StudentProfile = lazy(() => import('./pages/StudentProfile.tsx'));
const GradingQueue = lazy(() => import('./pages/Grading.tsx').then((m) => ({ default: m.GradingQueue })));
const GradeSubmission = lazy(() => import('./pages/Grading.tsx').then((m) => ({ default: m.GradeSubmission })));
const ChallengeEditor = lazy(() => import('./pages/ChallengeEditor.tsx'));
const HomeworkList = lazy(() => import('./pages/HomeworkList.tsx'));
const HomeworkEditor = lazy(() => import('./pages/HomeworkEditor.tsx'));
const HomeworkDetail = lazy(() => import('./pages/HomeworkDetail.tsx'));
const ReportsReview = lazy(() => import('./pages/ReportsReview.tsx'));
const Settings = lazy(() => import('./pages/Settings.tsx'));
const StudentToday = lazy(() => import('./pages/StudentToday.tsx'));
const StudentCalendar = lazy(() => import('./pages/StudentCalendar.tsx'));
const StudentTask = lazy(() => import('./pages/StudentTask.tsx'));
const GuardianReport = lazy(() => import('./pages/GuardianReport.tsx'));
const NotFound = lazy(() => import('./pages/NotFound.tsx'));
const PersonalizationImpact = lazy(() => import('./pages/PersonalizationImpact.tsx'));

const s = (node: ReactNode) => <Suspense fallback={<Loading />}>{node}</Suspense>;
const teacher = (node: ReactNode) => <RequireAuth home="teacher">{s(node)}</RequireAuth>;
const student = (node: ReactNode) => <RequireAuth home="student">{s(node)}</RequireAuth>;

export const routes = [
  { path: '/', element: <HomeRedirect /> },
  { path: '/login', element: s(<Login />) },
  { path: '/auth/callback', element: s(<AuthCallback />) },
  { path: '/invite', element: s(<AcceptInvite />) }, // token in URL fragment
  { path: '/onboarding', element: s(<Onboarding />) },
  { path: '/r', element: s(<GuardianReport />) }, // public, token in URL fragment
  {
    element: <Layout />,
    children: [
      { path: '/teacher', element: teacher(<TeacherDashboard />) },
      { path: '/teacher/calendar', element: teacher(<TeacherCalendar />) },
      { path: '/teacher/classes', element: teacher(<ClassesList />) },
      { path: '/teacher/classes/:id', element: teacher(<ClassDetail />) },
      { path: '/teacher/students/:id', element: teacher(<StudentProfile />) },
      { path: '/teacher/grading', element: teacher(<GradingQueue />) },
      { path: '/teacher/grading/:id', element: teacher(<GradeSubmission />) },
      { path: '/teacher/challenges/new', element: teacher(<ChallengeEditor />) },
      { path: '/teacher/homework', element: teacher(<HomeworkList />) },
      { path: '/teacher/homework/new', element: teacher(<HomeworkEditor />) },
      { path: '/teacher/homework/:id', element: teacher(<HomeworkDetail />) },
      { path: '/teacher/homework/:id/edit', element: teacher(<HomeworkEditor />) },
      { path: '/teacher/reports', element: teacher(<ReportsReview />) },
      { path: '/teacher/analytics', element: teacher(<PersonalizationImpact />) },
      { path: '/teacher/settings', element: teacher(<Settings />) },
      { path: '/today', element: student(<StudentToday />) },
      { path: '/calendar', element: student(<StudentCalendar />) },
      { path: '/task/:id', element: student(<StudentTask />) },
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
