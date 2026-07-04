import { getStoredUser } from '../lib/auth';

/**
 * Placeholder landing page for non-super_admin roles after login. Role-specific
 * dashboards are implemented in features dash-001 and dash-002.
 */
export default function DashboardPage() {
  const user = getStoredUser();
  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <h1 className="text-2xl font-bold text-slate-800">Dashboard</h1>
      <p className="mt-2 text-slate-500">
        Signed in as {user?.name ?? 'unknown'} ({user?.role ?? 'unknown'}).
      </p>
    </div>
  );
}
