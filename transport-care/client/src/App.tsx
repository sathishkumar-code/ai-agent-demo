import { Navigate, Route, Routes } from 'react-router-dom';
import { type ReactNode } from 'react';
import LoginPage from './pages/LoginPage';
import FacilitiesPage from './pages/FacilitiesPage';
import DashboardPage from './pages/DashboardPage';
import AdminResidentsPage from './pages/AdminResidentsPage';
import StaffPage from './pages/StaffPage';
import TransportsPage from './pages/TransportsPage';
import SettingsPage from './pages/SettingsPage';
import ProtectedRoute from './components/ProtectedRoute';
import AppShell from './components/AppShell';
import { AuthProvider, useAuth } from './context/AuthContext';
import { defaultRouteForRole, type UserRole } from './lib/auth';

/**
 * Index route: sends authenticated users to their role's default page and
 * everyone else to /login. Lives inside the AuthProvider so it reacts to login.
 */
function RootRedirect() {
  const { user } = useAuth();
  return <Navigate to={user ? defaultRouteForRole(user.role) : '/login'} replace />;
}

/**
 * Wraps a page in the role guard and the shared responsive app shell
 * (layout-001), so every authenticated route gets the same sidebar / bottom-nav
 * and header chrome. Login stays outside the shell.
 */
function Protected({ roles, children }: { roles: UserRole[]; children: ReactNode }) {
  return (
    <ProtectedRoute roles={roles}>
      <AppShell>{children}</AppShell>
    </ProtectedRoute>
  );
}

/**
 * Top-level route table. Protected routes are wrapped in ProtectedRoute with a
 * role whitelist; the server enforces the same rules on every API call.
 */
export default function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/" element={<RootRedirect />} />
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/facilities"
          element={
            <Protected roles={['super_admin']}>
              <FacilitiesPage />
            </Protected>
          }
        />
        <Route
          path="/dashboard"
          element={
            <Protected roles={['admin', 'case_manager', 'driver', 'resident']}>
              <DashboardPage />
            </Protected>
          }
        />
        <Route
          path="/admin/residents"
          element={
            <Protected roles={['admin']}>
              <AdminResidentsPage />
            </Protected>
          }
        />
        <Route
          path="/admin/staff"
          element={
            <Protected roles={['admin']}>
              <StaffPage />
            </Protected>
          }
        />
        <Route
          path="/admin/settings"
          element={
            <Protected roles={['admin']}>
              <SettingsPage />
            </Protected>
          }
        />
        <Route
          path="/transports"
          element={
            <Protected roles={['admin', 'case_manager', 'resident']}>
              <TransportsPage />
            </Protected>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  );
}
