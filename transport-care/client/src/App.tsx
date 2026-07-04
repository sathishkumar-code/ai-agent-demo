import { Navigate, Route, Routes } from 'react-router-dom';
import LoginPage from './pages/LoginPage';
import FacilitiesPage from './pages/FacilitiesPage';
import DashboardPage from './pages/DashboardPage';
import { getStoredUser, defaultRouteForRole } from './lib/auth';

/**
 * Top-level route table. The index route sends already-authenticated users to
 * their default landing page and everyone else to /login. Full role-based route
 * protection is implemented in feature auth-002.
 */
export default function App() {
  const user = getStoredUser();

  return (
    <Routes>
      <Route
        path="/"
        element={<Navigate to={user ? defaultRouteForRole(user.role) : '/login'} replace />}
      />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/facilities" element={<FacilitiesPage />} />
      <Route path="/dashboard" element={<DashboardPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
