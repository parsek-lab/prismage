import type { RouteObject } from 'react-router';
import { AppLayout } from './components/app-layout';
import { LoginPage } from './features/auth/login-page';
import { ProtectedRoute } from './features/auth/protected-route';
import { DashboardPage } from './features/dashboard/dashboard-page';
import { ProjectDetailPage } from './features/projects/project-detail-page';
import { ProjectsPage } from './features/projects/projects-page';
import { AdminProjectsPage } from './features/projects/admin-projects-page';
import { TeamsPage } from './features/teams/teams-page';
import { TasksPage } from './features/tasks/tasks-page';
import { TokensPage } from './features/cli/tokens-page';
import { ActivatePage } from './features/cli/activate-page';
import { CliInstallPage } from './features/cli/install-page';
import { CliGuideRoute } from './features/cli/guide-route';
import { UsersPage } from './features/users/users-page';
import { SettingsPage } from './features/settings/settings-page';
import { ProfilePage } from './features/users/profile-page';
import { PushSettingsPage } from './features/push/push-settings-page';
import { AuditPage } from './features/audit/audit-page';
import { NotFoundPage } from './features/not-found/not-found-page';
import { ChangelogPage } from './features/changelog/changelog-page';

/** App route tree, shared by the browser router and the tests. */
export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  {
    path: '/cli',
    element: <CliGuideRoute />,
    children: [{ index: true, element: <CliInstallPage /> }],
  },
  {
    element: <ProtectedRoute />,
    children: [
      {
        path: '/',
        element: <AppLayout />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: 'projects', element: <ProjectsPage /> },
          { path: 'projects/:id', element: <ProjectDetailPage /> },
          { path: 'tasks', element: <TasksPage /> },
          { path: 'settings/profile', element: <ProfilePage /> },
          { path: 'settings/tokens', element: <TokensPage /> },
          { path: 'settings/notifications', element: <PushSettingsPage /> },
          { path: 'cli/activate', element: <ActivatePage /> },
          { path: 'changelog', element: <ChangelogPage /> },
          {
            element: <ProtectedRoute admin />,
            children: [
              { path: 'admin/users', element: <UsersPage /> },
              { path: 'admin/teams', element: <TeamsPage /> },
              { path: 'admin/projects', element: <AdminProjectsPage /> },
              { path: 'admin/settings', element: <SettingsPage /> },
              { path: 'admin/audit', element: <AuditPage /> },
            ],
          },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
