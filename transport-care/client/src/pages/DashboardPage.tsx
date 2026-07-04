import { getStoredUser } from '../lib/auth';
import LogoutButton from '../components/LogoutButton';

/**
 * Placeholder landing page for non-super_admin roles after login. Role-specific
 * dashboards are implemented in features dash-001 and dash-002.
 */
export default function DashboardPage() {
  const user = getStoredUser();
  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <div className="flex items-start justify-between">
        <h1 className="text-2xl font-bold text-slate-800">Dashboard</h1>
        <LogoutButton />
      </div>
      <p className="mt-2 text-slate-500">
        Signed in as {user?.name ?? 'unknown'} ({user?.role ?? 'unknown'}).
      </p>
    </div>
  );
}
