import { getStoredUser } from '../lib/auth';
import DriverSchedule from '../components/DriverSchedule';
import AdminDashboard from '../components/AdminDashboard';
import ResidentDashboard from '../components/ResidentDashboard';

/**
 * Landing page for non-super_admin roles after login. The shared AppShell
 * (layout-001) now provides the header (identity, role badge, facility,
 * notification bell) and the role-filtered navigation, so this page renders only
 * its dashboard body. Admin and case_manager see the operational dashboard
 * (dash-001); drivers see their daily schedule (driver-001); residents see their
 * own dashboard (dash-002).
 */
export default function DashboardPage() {
  const user = getStoredUser();
  const isStaff = user?.role === 'admin' || user?.role === 'case_manager';
  return (
    <div className="p-8">
      <h1 className="text-2xl font-bold text-slate-800">Dashboard</h1>

      {isStaff && <AdminDashboard />}

      {user?.role === 'resident' && <ResidentDashboard />}

      {user?.role === 'driver' && <DriverSchedule />}
    </div>
  );
}
