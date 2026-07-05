import { Link } from 'react-router-dom';
import { getStoredUser } from '../lib/auth';
import LogoutButton from '../components/LogoutButton';
import DriverSchedule from '../components/DriverSchedule';
import NotificationBell from '../components/NotificationBell';

/**
 * Placeholder landing page for non-super_admin roles after login. Role-specific
 * dashboards are implemented in features dash-001 and dash-002. Admins get a link
 * into Staff Management (staff-001); drivers see their daily schedule (driver-001).
 */
export default function DashboardPage() {
  const user = getStoredUser();
  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <div className="flex items-start justify-between">
        <h1 className="text-2xl font-bold text-slate-800">Dashboard</h1>
        <div className="flex items-center gap-3">
          <NotificationBell />
          <LogoutButton />
        </div>
      </div>
      <p className="mt-2 text-slate-500">
        Signed in as {user?.name ?? 'unknown'} ({user?.role ?? 'unknown'}).
      </p>

      {(user?.role === 'admin' ||
        user?.role === 'case_manager' ||
        user?.role === 'resident') && (
        <nav className="mt-6 flex gap-3">
          {user?.role === 'admin' && (
            <Link
              to="/admin/staff"
              className="rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700"
            >
              Staff Management
            </Link>
          )}
          <Link
            to="/transports"
            className="rounded-md bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-700"
          >
            {user?.role === 'resident' ? 'My Transports' : 'Transports'}
          </Link>
        </nav>
      )}

      {user?.role === 'driver' && <DriverSchedule />}
    </div>
  );
}
