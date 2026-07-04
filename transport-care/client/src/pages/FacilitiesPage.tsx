import { getStoredUser } from '../lib/auth';
import LogoutButton from '../components/LogoutButton';

/**
 * Placeholder landing page for super_admin after login. The full searchable
 * facility list is implemented in feature facility-002.
 */
export default function FacilitiesPage() {
  const user = getStoredUser();
  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <div className="flex items-start justify-between">
        <h1 className="text-2xl font-bold text-slate-800">Facilities</h1>
        <LogoutButton />
      </div>
      <p className="mt-2 text-slate-500">
        Signed in as {user?.name ?? 'unknown'} ({user?.role ?? 'unknown'}).
      </p>
    </div>
  );
}
