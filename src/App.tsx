import { createBrowserRouter, RouterProvider, Navigate } from 'react-router';
import { lazy, Suspense } from 'react';
import { ToastProvider } from './components/Toast.tsx';
import { Gate } from './features/auth/Gate.tsx';
import { OnlyIn } from './features/shell/me.tsx';
import { ShellLoading } from './features/shell/ShellLoading.tsx';
import { NotFoundPage } from './features/shell/NotFoundPage.tsx';
import { SignInPage } from './features/auth/SignInPage.tsx';
import { CheckEmailPage } from './features/auth/CheckEmailPage.tsx';
import { ForgotPasswordPage, ResetPasswordPage } from './features/auth/PasswordResetPages.tsx';
import { InvitePage } from './features/auth/InvitePage.tsx';
import { OnboardingPage } from './features/auth/OnboardingPage.tsx';
import { PendingPage } from './features/auth/PendingPage.tsx';
import { DevOutboxPage } from './features/auth/DevOutboxPage.tsx';
import type { ComponentType } from 'react';

// The workspace loads separately from the public and account pages.
const page = <K extends string>(load: () => Promise<Record<K, ComponentType<never>>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] as ComponentType })));
const AppShell = lazy(() => import('./features/shell/AppShell.tsx').then((m) => ({ default: m.AppShell })));
const DashboardPage = page(() => import('./features/dashboard/DashboardPage.tsx'), 'DashboardPage');
const CalendarPage = page(() => import('./features/calendar/CalendarPage.tsx'), 'CalendarPage');
const TasksPage = page(() => import('./features/tasks/TasksPage.tsx'), 'TasksPage');
const ProjectsPage = page(() => import('./features/projects/ProjectsPage.tsx'), 'ProjectsPage');
const ProjectPage = page(() => import('./features/projects/ProjectPage.tsx'), 'ProjectPage');
const ClientsPage = page(() => import('./features/clients/ClientsPage.tsx'), 'ClientsPage');
const ClientPage = page(() => import('./features/clients/ClientPage.tsx'), 'ClientPage');
const PipelinePage = page(() => import('./features/crm/PipelinePage.tsx'), 'PipelinePage');
const NotesPage = page(() => import('./features/notes/NotesPage.tsx'), 'NotesPage');
const RoadmapPage = page(() => import('./features/roadmap/RoadmapPage.tsx'), 'RoadmapPage');
const ProgressPage = page(() => import('./features/roadmap/ProgressPage.tsx'), 'ProgressPage');
const FeedbackPage = page(() => import('./features/roadmap/FeedbackPage.tsx'), 'FeedbackPage');
const ProfitPage = page(() => import('./features/profit/ProfitPage.tsx'), 'ProfitPage');
const SettingsPage = page(() => import('./features/settings/SettingsPage.tsx'), 'SettingsPage');

const router = createBrowserRouter([
  { path: '/', element: <Navigate to="/signin" replace /> },
  { path: '/signin', element: <SignInPage /> },
  { path: '/signup', element: <Navigate to="/signin" replace /> },
  { path: '/check-email', element: <CheckEmailPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  { path: '/invite/:token', element: <InvitePage /> },
  { path: '/dev/outbox', element: <DevOutboxPage /> },
  { path: '/onboarding', element: <Gate need="user">{(me) => <OnboardingPage me={me} />}</Gate> },
  { path: '/pending', element: <Gate need="user">{(me) => <PendingPage me={me} />}</Gate> },
  {
    path: '/app',
    element: (
      <Gate need="workspace">
        {(me) => (
          <Suspense fallback={<ShellLoading />}>
            <AppShell key={me.workspace!.id} me={me} />
          </Suspense>
        )}
      </Gate>
    ),
    children: [
      { index: true, element: <DashboardPage /> },
      { path: 'calendar', element: <CalendarPage /> },
      { path: 'tasks', element: <TasksPage /> },
      { path: 'notes', element: <NotesPage /> },
      { path: 'projects', element: <OnlyIn kind="agency"><ProjectsPage /></OnlyIn> },
      { path: 'projects/:id', element: <OnlyIn kind="agency"><ProjectPage /></OnlyIn> },
      { path: 'pipeline', element: <PipelinePage /> },
      { path: 'clients', element: <ClientsPage /> },
      { path: 'clients/:id', element: <ClientPage /> },
      { path: 'profit', element: <OnlyIn kind="agency"><ProfitPage /></OnlyIn> },
      { path: 'roadmap', element: <OnlyIn kind="app"><RoadmapPage /></OnlyIn> },
      { path: 'progress', element: <OnlyIn kind="app"><ProgressPage /></OnlyIn> },
      { path: 'feedback', element: <OnlyIn kind="app"><FeedbackPage /></OnlyIn> },
      { path: 'settings', element: <SettingsPage /> },
      { path: 'settings/:tab', element: <SettingsPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
], { basename: import.meta.env.BASE_URL.replace(/\/$/, '') || '/' });

export function App() {
  return (
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>
  );
}
