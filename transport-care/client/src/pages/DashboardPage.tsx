import { Link } from 'react-router-dom';
import { getStoredUser } from '../lib/auth';
import LogoutButton from '../components/LogoutButton';
import DriverSchedule from '../components/DriverSchedule';
import NotificationBell from '../components/NotificationBell';
import AdminDashboard from '../components/AdminDashboard';
import ResidentDashboard from '../components/ResidentDashboard';

/**
 * Landing page for non-super_admin roles after login. Admin and case_manager see
 * the operational dashboard (dash-001: pending approvals, today's schedule, this
 * week's upcoming, and monthly stats); admins also get a link into Staff
 * Management (staff-001). Drivers see their daily schedule (driver-001). Residents
 * see their own dashboard (dash-002: upcoming trips, recent requests, and a
 * prominent New Transport Request button).
 */
export default function DashboardPage() {
  const user = getStoredUser();
  const isStaff = user?.role === 'admin' || user?.role === 'case_manager';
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

      {isStaff && <AdminDashboard />}

      {user?.role === 'resident' && <ResidentDashboard />}

      {user?.role === 'driver' && <DriverSchedule />}
    </div>
  );
}
