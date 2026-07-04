import { Navigate } from 'react-router-dom';
import { type ReactNode } from 'react';
import { useAuth } from '../context/AuthContext';
import { defaultRouteForRole, type UserRole } from '../lib/auth';

interface ProtectedRouteProps {
  /** Roles permitted to view the wrapped route. */
  roles: UserRole[];
  children: ReactNode;
}

/**
 * Client-side route guard. Unauthenticated users are sent to /login.
 * Authenticated users whose role is not in the whitelist are redirected to
 * their own default route. This mirrors — but never replaces — the server-side
 * role enforcement, which remains the source of truth.
 */
export default function ProtectedRoute({ roles, children }: ProtectedRouteProps) {
  const { user } = useAuth();

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!roles.includes(user.role)) {
    return <Navigate to={defaultRouteForRole(user.role)} replace />;
  }

  return <>{children}</>;
}
