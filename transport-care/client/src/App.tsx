import { Navigate, Route, Routes } from 'react-router-dom';
import LoginPage from './pages/LoginPage';
import FacilitiesPage from './pages/FacilitiesPage';
import DashboardPage from './pages/DashboardPage';
import AdminResidentsPage from './pages/AdminResidentsPage';
import StaffPage from './pages/StaffPage';
import TransportsPage from './pages/TransportsPage';
import ProtectedRoute from './components/ProtectedRoute';
import { AuthProvider, useAuth } from './context/AuthContext';
import { defaultRouteForRole } from './lib/auth';

/**
 * Index route: sends authenticated users to their role's default page and
 * everyone else to /login. Lives inside the AuthProvider so it reacts to login.
 */
function RootRedirect() {
  const { user } = useAuth();
  return <Navigate to={user ? defaultRouteForRole(user.role) : '/login'} replace />;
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
            <ProtectedRoute roles={['super_admin']}>
              <FacilitiesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute roles={['admin', 'case_manager', 'driver', 'resident']}>
              <DashboardPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/residents"
          element={
            <ProtectedRoute roles={['admin']}>
              <AdminResidentsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/staff"
          element={
            <ProtectedRoute roles={['admin']}>
              <StaffPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/transports"
          element={
            <ProtectedRoute roles={['admin', 'case_manager', 'resident']}>
              <TransportsPage />
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  );
}
